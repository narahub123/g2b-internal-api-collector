import { normalizeBusinessNumber } from "@/entities/business/model/business-number";
import { randomUUID } from "node:crypto";
import type { BusinessApi, BusinessItem } from "@/entities/business/model/business-apis";
import { collectionAsyncStep, collectionError, describeCollectionError } from "@/shared/api/g2b/collection-diagnostic";
import { lookUpBusinessGroupNumber } from "@/shared/api/g2b/g2b-business-lookup";
import type { G2bDatabase } from "@/server/g2b/repository/database";
import { openBusinessInformation } from "@/server/g2b/repository/business-information";
import { getG2bDatabase } from "@/server/g2b/repository";
import { BUSINESS_API_TIMEOUT_MS, collectBusinessApi } from "./collect-business-api";

/** 사업자 번호와 한국 기준일을 받아 업무 유형의 전체 페이지를 수집하는 서버 함수다. */
type CollectBusinessApi = (kind: BusinessApi, number: string, referenceDate: string) => Promise<BusinessItem[]>;

/** 네트워크 수집이 끝난 뒤 DB에 반영할 시간을 확보하는 실행권 유효 기간. */
const LEASE_MS = 3 * BUSINESS_API_TIMEOUT_MS;
/** 수집 시작 시각을 한국 기준일로 변환하는 공용 포매터. */
const koreanDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });

/** 재시도 요청에 등록 관계가 없을 때 서비스와 화면이 공유하는 오류다. */
export class BusinessNotRegisteredError extends Error {
  /** 사업자 존재 여부와 관계없이 일관된 접근 오류를 생성한다. */
  constructor() {
    // 등록 관계가 없는 요청에는 사업자 존재 여부를 공개하지 않는다.
    super("등록된 사업자 정보를 찾을 수 없습니다.");
  }
}

/**
 * 설정한 자격 증명의 원문과 자주 사용되는 URL 인코딩 표기를 진단 원문에서 제거한다.
 * @param value 길이를 자르기 전 오류 메시지 또는 중첩 진단 필드.
 * @returns 서비스 키, DB 연결 문자열 및 비밀번호가 마스킹된 문자열.
 */
function redactCredentials(value: string) {
  // 외부 서비스 키를 마스킹 대상으로 모은다.
  const keys = [process.env.PPS_USER_INFO_SERVICE_KEY, process.env.SMPP_CERT_INFO_SERVICE_KEY];
  // 새 DB의 풀링·직접 연결 문자열과 분리되어 표시될 수 있는 비밀번호를 추가한다.
  for (const configuredUrl of [process.env.DATABASE_URL, process.env.DATABASE_URL_UNPOOLED]) {
    // 비어 있는 환경 변수는 파싱할 필요가 없다.
    const connectionString = configuredUrl?.trim();
    if (!connectionString) continue;
    // 파싱 여부와 관계없이 설정 원문을 숨긴다.
    keys.push(connectionString);
    try {
      // URL에 포함된 비밀번호는 아래 인코딩 변형 검사에서도 숨긴다.
      keys.push(new URL(connectionString).password);
    } catch {
      // 잘못된 URL의 경우 앞에서 추가한 설정 원문을 숨긴다.
    }
  }
  // 진단 입력 전체를 대상으로 각 자격 증명을 제거한다.
  let redacted = value;
  for (const configured of keys) {
    // 비어 있는 값은 일반 오류 내용과 일치하지 않게 건너뛴다.
    const key = configured?.trim();
    if (!key) continue;
    let decoded = key;
    try {
      // 포털에서 복사한 인코딩 키와 실제 전송에 사용하는 디코딩 키를 함께 제거한다.
      decoded = decodeURIComponent(key);
    } catch {
      // 잘못된 인코딩 자체가 설정 오류여도 설정 원문은 제거한다.
    }
    // encodeURIComponent와 폼 쿼리의 표기 및 소문자 퍼센트 이스케이프도 제거한다.
    const variants = [key, decoded, encodeURIComponent(decoded), new URLSearchParams({ k: decoded }).toString().slice(2)];
    for (const variant of variants) {
      // 일반 문자의 대소문자는 유지하고 퍼센트 표기만 별도로 처리한다.
      redacted = redacted.replaceAll(variant, "[인증 정보 생략]")
        .replaceAll(variant.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()), "[인증 정보 생략]");
    }
  }
  // 공통 진단 정제기가 추가로 헤더, URL 쿼리와 본문을 제거한다.
  return redacted;
}

/**
 * 인증 이후 호출하는 사업자 등록 및 재수집 서비스를 연다.
 * @param db 기존 인증 사용자와 사업자 마이그레이션을 공유하는 DB 연결.
 * @param collect 유형별 외부 호출. 기본 수집기는 서버 환경의 기관별 서비스 키를 사용한다.
 * @param lookupGroup 등록한 업체의 통합단체번호를 조회하는 함수.
 * @returns 등록 및 등록 관계를 확인하는 재시도 명령.
 */
export function openBusinessRegistration(
  db: G2bDatabase,
  collect: CollectBusinessApi = collectBusinessApi,
  lookupGroup: (number: string) => Promise<string> = lookUpBusinessGroupNumber,
) {
  // 등록과 실행 상태를 같은 DB 연결에 기록한다.
  const store = openBusinessInformation(db);

  /**
   * 확보한 API를 서로 독립적으로 완료 처리하고, 실패 진단의 저장 오류까지 확인한다.
   * @param id 공유 사업자의 내부 ID.
   * @param number 외부 조회에 전달하는 사업자등록번호.
   * @param kinds 현재 시도에 할당된 API 목록.
   * @param token 늦게 돌아온 이전 실행의 저장을 차단하는 시도 식별자.
   * @param referenceDate 현재 SMPP 호출에 공통으로 전달할 기준일.
   * @returns 실제 저장 완료 건수와 실패 진단 기록 실패 여부.
   */
  async function run(id: number, number: string, kinds: BusinessApi[], token: string, referenceDate: string) {
    // 외부 호출은 병렬로 진행하고 한 API가 실패해도 나머지 응답을 모두 기다린다.
    const responses = await Promise.allSettled(kinds.map(async (kind) => collect(kind, number, referenceDate)));
    // 같은 사업자의 완료 결과를 순차 기록해 동시에 여러 쓰기 트랜잭션을 열지 않는다.
    let failedToRecord = false;
    // 실행권을 유지한 채 커밋한 결과만 완료 건수에 포함한다.
    let saved = 0;
    for (const [index, kind] of kinds.entries()) {
      // 요청 순서에 대응하는 결과로 이 API의 상태만 갱신한다.
      const response = responses[index];
      try {
        // 수집 실패는 원래 예외의 진단을 보존하도록 실패 기록 경로로 전달한다.
        if (response.status === "rejected") throw response.reason;
        // 검증이 끝난 API는 현재 실행권으로 업무 행과 완료 상태를 저장한다.
        const result = await collectionAsyncStep("사업자 정보 저장", () => store.complete(id, kind, token, response.value));
        // 실행권 상실은 새 시도의 상태를 변경하지 않고 다음 API로 넘어간다.
        if (result === "lease-lost") continue;
        saved++;
      } catch (error) {
        // 업무 저장 트랜잭션은 이미 취소됐으므로 기존 데이터는 유지하고 상태만 기록한다.
        const diagnostics = describeCollectionError(error, redactCredentials);
        try {
          // 정제된 진단을 현재 실행의 실패 상태에 기록한다.
          await store.fail(id, kind, token, diagnostics);
        } catch (writeError) {
          // 기록 장애의 단계와 두 오류를 정제한 뒤 내부 식별자와 함께 서버 로그에 남긴다.
          const writeDiagnostics = describeCollectionError(
            collectionError(writeError, { step: "저장소 사업자 수집 실패 상태 기록" }), redactCredentials,
          );
          console.error("[사업자 수집 실패 및 상태 저장 실패]", id, kind, diagnostics, writeDiagnostics);
          // DB가 실패 상태를 받지 못해도 다음 API의 결과 저장을 이어 간다.
          failedToRecord = true;
        }
      }
    }

    // 기록 장애가 있어도 다른 API의 커밋 건수를 잃지 않게 한다.
    return { saved, failedToRecord };
  }

  /**
   * 등록을 커밋한 사업자에 확인된 통합단체번호를 보완한다.
   * @param userId 사업자를 등록한 사용자 ID.
   * @param id 등록 트랜잭션에서 확보한 공유 사업자 ID.
   * @param number 정규화한 사업자등록번호.
   */
  async function fillBusinessGroup(userId: string, id: number, number: string) {
    // 통합단체번호 컬럼이 있는 PostgreSQL 등록 경로에서만 보완한다.
    if (db.dialect !== "postgres") return;
    try {
      // 번호가 이미 있거나 등록 관계가 해제됐으면 조달업체 조회를 생략한다.
      const registered = await store.registeredBusinessGroup(userId, number);
      if (!registered || registered.id !== id || registered.groupNumber) return;
      // 외부 조회는 업체 행의 잠금을 잡기 전에 완료한다.
      const groupNumber = await lookupGroup(number);
      // 등록이 유지되는 경우에만 공유 번호를 저장한다.
      await store.saveBusinessGroup(userId, id, number, groupNumber);
    } catch {
      // 보완에 실패해도 이미 커밋한 등록은 유효하며 다음 참가조회에서 다시 시도한다.
    }
  }

  /**
   * 입력한 번호를 사용자와 연결하고 업체 정보 수집과 통합단체번호 보완을 시작한다.
   * @param userId 인증 진입점에서 확인한 서비스 사용자 ID.
   * @param input 사용자가 직접 입력한 사업자등록번호.
   * @returns 목록과 상세에서 사용할 공유 사업자의 내부 ID.
   * @throws 번호가 유효하지 않거나 등록 관계 또는 수집 상태를 저장할 수 없는 경우.
   */
  async function register(userId: string, input: string) {
    // DB 변경 전에 번호를 검증하고 실행 세대를 정한다.
    const number = normalizeBusinessNumber(input);
    const token = randomUUID();
    // 사용자 연결과 API 실행권을 같이 커밋한 다음 외부 호출을 시작한다.
    const { id, kinds, referenceDate } = await db.transaction(async () => {
      // 공유 행을 확보하고 이 사용자와 연결한다.
      const id = await store.register(userId, number);
      // 새 실행권과 SMPP 기준일은 동일한 시점에 결정한다.
      const now = Date.now();
      const referenceDate = koreanDate.format(now).replaceAll("-", "");
      const kinds = await store.claim(id, token, now, now + LEASE_MS, referenceDate);
      // 커밋 후 수집할 대상을 정한다.
      return { id, kinds, referenceDate };
    });
    // 커밋 이후 기존 수집과 통합단체번호 보완을 병행하고 완료를 기다린다.
    const [result] = await Promise.all([
      run(id, number, kinds, token, referenceDate),
      fillBusinessGroup(userId, id, number),
    ]);
    // 기존 등록 호출부에는 상태 기록 장애를 동일한 오류로 전달한다.
    if (result.failedToRecord) throw new Error("일부 사업자 정보의 수집 상태를 저장하지 못했습니다.");
    // 신규·기존 등록 모두 같은 공유 사업자 ID로 표시한다.
    return id;
  }

  /**
   * 등록 관계가 있는 사용자에게만 실패·미완료 API 재수집을 허용한다.
   * @param userId 인증 진입점에서 확인한 서비스 사용자 ID.
   * @param id 사용자가 재수집을 요청한 사업자 내부 ID.
   * @throws 등록 관계가 없거나 수집 상태를 저장할 수 없는 경우.
   */
  async function retry(userId: string, id: number) {
    // 새 실행 세대로 이전 시도의 결과와 상태 갱신을 분리한다.
    const token = randomUUID();
    const { number, kinds, referenceDate } = await db.transaction(async () => {
      // 사용자 연결을 확인한 같은 트랜잭션에서 수집 실행권을 확보한다.
      const number = await store.registeredNumber(userId, id);
      if (!number) throw new BusinessNotRegisteredError();
      // SMPP 기준일은 이번 수집 시작 시점의 한국 날짜를 사용한다.
      const now = Date.now();
      const referenceDate = koreanDate.format(now).replaceAll("-", "");
      const kinds = await store.claim(id, token, now, now + LEASE_MS, referenceDate);
      // 승인된 사업자와 획득한 실행권만 트랜잭션 밖으로 전달한다.
      return { number, kinds, referenceDate };
    });
    // 이미 성공했거나 다른 요청에서 실행 중인 API는 호출하지 않는다.
    const result = await run(id, number, kinds, token, referenceDate);
    // 기존 재시도 호출부에서 상태 기록 장애를 계속 구분한다.
    if (result.failedToRecord) throw new Error("일부 사업자 정보의 수집 상태를 저장하지 못했습니다.");
  }

  /**
   * 등록된 동일 사업자의 전체 수집을 시작하고 실제 반영 건수를 반환한다.
   * @param userId 액션에서 인증한 사용자 ID.
   * @param id 화면에서 선택한 내부 ID.
   * @param expectedNumber 화면에 표시된 원본 사업자등록번호.
   * @returns 이미 수집 중이면 busy, 처리했다면 완료 수와 전체 수.
   * @throws 등록 관계나 번호가 일치하지 않거나 실행권 확보에 실패하면 오류를 전달한다.
   */
  async function refresh(userId: string, id: number, expectedNumber: string) {
    // 권한 확인과 전체 실행권 확보를 하나의 쓰기 트랜잭션으로 묶는다.
    const token = randomUUID();
    const { number, kinds, referenceDate } = await db.transaction(async () => {
      // 내부 ID가 재사용돼도 확인한 등록번호와 다르면 호출을 거부한다.
      const number = await store.registeredNumber(userId, id);
      if (!number || number !== expectedNumber) throw new BusinessNotRegisteredError();
      // 기존 만료 기준과 같은 시각으로 전체 유형의 기준일을 계산한다.
      const now = Date.now();
      const referenceDate = koreanDate.format(now).replaceAll("-", "");
      const kinds = await store.claim(id, token, now, now + LEASE_MS, referenceDate, true);
      return { number, kinds, referenceDate };
    });
    // 이미 진행 중인 수집은 유지하며 새로운 외부 요청을 시작하지 않는다.
    if (!kinds.length) return { status: "busy" } as const;
    // 기존 수집과 저장 흐름을 재사용해 실제 반영된 건수만 반환한다.
    const { saved } = await run(id, number, kinds, token, referenceDate);
    return { status: "finished", saved, total: kinds.length } as const;
  }

  // 화면 및 액션에서 인증 이후 재사용할 수 있는 서버 명령을 노출한다.
  return { register, retry, refresh };
}

/**
 * 운영 앱의 공유 연결로 사업자 등록 서비스를 구성한다.
 * @returns 인증된 진입점이 호출할 등록 및 재수집 명령.
 * @throws 기존 Turso 연결 환경 변수가 설정되지 않은 경우.
 */
export function getBusinessRegistration() {
  // 새 연결을 만들지 않고 현재 프로세스의 앱 DB 연결을 사용한다.
  return openBusinessRegistration(getG2bDatabase());
}

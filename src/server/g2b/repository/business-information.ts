import type { BusinessApi, BusinessItem } from "@/entities/business/model/business-apis";
import { BUSINESS_APIS, BUSINESS_API_KINDS } from "@/entities/business/model/business-apis";
import type { CollectionDiagnostic } from "@/shared/api/g2b/collection-diagnostic";
import { BUSINESS_RECOMMENDATION_KINDS, updateBusinessRecommendationVersion } from "./business-recommendation-data";
import type { G2bDatabase } from "./database";

/** 상세 화면에 제공하는 수집 상태이며 누락·만료 상태는 미완료로 표시한다. */
type DisplayStatus = "incomplete" | "running" | "failed" | "succeeded";

/** 한 아코디언의 표시 상태와 저장된 원본 업무 행이다. */
type BusinessSection = {
  /** 다시 수집할 수 있는지 판단하는 화면용 상태. */
  status: DisplayStatus;
  /** 선택한 사업자의 이 유형에 속하는 모든 저장 행. */
  items: BusinessItem[];
};

/** 버전으로 조회한 7종 업무 행을 상태와 별개로 저장하는 캐시 데이터다. */
type BusinessItems = Record<BusinessApi, BusinessItem[]>;

/** 권한 확인 후 지정한 버전의 업무 데이터만 읽는 함수다. */
type ReadBusinessItems = (id: number, version: string) => Promise<BusinessItems>;

/** 권한 조회 직후 삭제되었거나 새 버전으로 교체된 경우의 내부 신호다. */
class BusinessDataVersionChangedError extends Error {}

/** 조달청 4개 테이블과 SMPP 통합 테이블을 확인된 버전의 사업자로 제한한다. */
const businessItemsSql = `WITH target AS MATERIALIZED (
  SELECT id FROM businesses WHERE id = ? AND data_version = ?
)
SELECT NULL AS kind, NULL AS payload FROM target UNION ALL ${[
  ...BUSINESS_API_KINDS.filter((kind) => !BUSINESS_APIS[kind].certificate).map((kind) =>
    `SELECT '${kind}' AS kind, payload FROM ${BUSINESS_APIS[kind].table} WHERE business_id = (SELECT id FROM target)`),
  "SELECT kind, payload FROM business_smpp WHERE business_id = (SELECT id FROM target)",
].join(" UNION ALL ")}`;

/**
 * 사업자 및 API별 실행권을 관리하는 저장소를 연다. 호출자는 등록 및 실행권 확보를 같은 쓰기 트랜잭션에서 호출한다.
 * @param db 사업자 마이그레이션이 적용된 연결.
 * @returns 등록 관계, 실행권 및 수집 결과를 저장하는 함수.
 */
export function openBusinessInformation(db: G2bDatabase) {
  // PostgreSQL에서는 JSON 배열을 행으로 펼치되 원본 문자열의 직렬화 형식을 보존한다.
  const postgres = db.dialect === "postgres";
  const companyName = postgres ? "public.g2b_search_json(p.payload) ->> 'corpNm'" : "json_extract(p.payload, '$.corpNm')";
  const sourceRows = postgres
    ? "SELECT ?::bigint, value ->> 'kind', 'running', value ->> 'date', ?::text, ?::bigint FROM jsonb_array_elements(?::jsonb)"
    : "SELECT ?, value ->> '$.kind', 'running', value ->> '$.date', ?, ? FROM json_each(?)";
  const payloadRows = postgres ? "jsonb_array_elements_text(?::jsonb)" : "json_each(?)";

  /**
   * 등록 관계와 업무 수집 실행권 변경을 사업자 행에서 직렬화한다.
   * @param id 잠글 사업자의 내부 ID.
   * @throws 쓰기 트랜잭션에서 행을 잠그지 못한 경우.
   */
  async function lockBusiness(id: number) {
    // SQLite의 쓰기 트랜잭션은 이미 같은 DB의 쓰기를 직렬화한다.
    if (postgres) await db.prepare("SELECT id FROM businesses WHERE id = ? FOR UPDATE").get(id);
  }

  /**
   * 공유 사업자를 찾거나 생성하고 현재 사용자와 연결한다.
   * @param userId 인증된 서비스 사용자 ID.
   * @param number 체크섬 검증이 끝난 사업자등록번호.
   * @returns 공유 사업자의 내부 ID.
   * @throws 사업자 또는 연결을 저장하지 못하면 DB 오류를 전달한다.
   */
  async function register(userId: string, number: string) {
    // PostgreSQL은 번호 충돌 시 행을 잠그고 값을 그대로 유지해 마지막 연결 삭제와 직렬화한다.
    const existing = postgres ? "ON CONFLICT (registration_number) DO UPDATE SET registration_number = excluded.registration_number WHERE FALSE"
      : "ON CONFLICT DO NOTHING";
    await db.execute({ sql: `INSERT INTO businesses(registration_number) VALUES (?) ${existing}`, args: [number] });
    // 조회와 연결을 한 문장으로 처리하고 같은 사용자의 중복 등록을 허용한다.
    const result = await db.execute({
      sql: `INSERT INTO user_businesses(user_id, business_id)
            VALUES (?, (SELECT id FROM businesses WHERE registration_number = ?))
            ON CONFLICT DO NOTHING RETURNING business_id`,
      args: [userId, number],
    });
    // 기존 연결이면 번호 인덱스로 식별자만 조회한다.
    const row = result.rows[0] ?? await db.prepare("SELECT id AS business_id FROM businesses WHERE registration_number = ?").get(number);
    // 같은 트랜잭션에서 확보한 사업자의 ID를 이후 수집에 사용한다.
    return Number(row!.business_id);
  }

  /**
   * 현재 사용자의 등록 관계에서 공유 사업자 번호를 읽는다.
   * @param userId 인증된 서비스 사용자 ID.
   * @param id 요청한 사업자의 내부 ID.
   * @returns 등록한 사업자의 번호 또는 연결이 없을 때 undefined.
   * @throws 연결 조회에 실패하면 DB 오류를 전달한다.
   */
  async function registeredNumber(userId: string, id: number) {
    // 사용자와 사업자 복합 키로 연결 하나를 확인한다.
    const row = await db.prepare(`SELECT b.registration_number FROM user_businesses u
      JOIN businesses b ON b.id = u.business_id WHERE u.user_id = ? AND u.business_id = ?`).get(userId, id);
    // 등록 관계가 있는 경우에만 수집용 번호를 제공한다.
    return row?.registration_number as string | undefined;
  }

  /**
   * 사업자등록번호에 대한 현재 사용자 연결과 저장된 통합단체번호를 함께 확인한다.
   * @param userId 인증된 서비스 사용자 ID.
   * @param number 정규화한 사업자등록번호.
   * @returns 등록된 공유 사업자의 ID와 통합단체번호 또는 연결이 없을 때 undefined.
   * @throws PostgreSQL에서 등록 관계를 읽지 못한 경우.
   */
  async function registeredBusinessGroup(userId: string, number: string) {
    // 사업자등록번호 고유 인덱스와 사용자 연결 키로 한 행만 조회한다.
    const row = await db.prepare(`SELECT b.id, b.unty_grp_no FROM businesses b
      JOIN user_businesses u ON u.business_id = b.id AND u.user_id = ?
      WHERE b.registration_number = ?`).get(userId, number);
    // 외부 조회 없이 재사용할 수 있는 값을 등록 관계와 함께 제공한다.
    return row ? { id: Number(row.id), groupNumber: row.unty_grp_no as string | null } : undefined;
  }

  /**
   * 외부 조회 중에도 같은 등록이 유지된 경우에만 공유 통합단체번호를 채운다.
   * @param userId 조달업체 조회를 시작한 인증 사용자 ID.
   * @param id 외부 호출 전에 확인한 공유 사업자 ID.
   * @param number 외부 조회에 사용한 정규화 사업자등록번호.
   * @param groupNumber 조달업체 응답으로 확인한 통합단체번호.
   * @returns 저장 또는 선행 갱신된 통합단체번호. 연결이 사라졌으면 undefined.
   * @throws PostgreSQL에서 등록 관계 확인이나 갱신에 실패한 경우.
   */
  async function saveBusinessGroup(userId: string, id: number, number: string, groupNumber: string) {
    // 기존 등록 해제 및 다른 보완 요청과 같은 공유 행의 잠금을 사용한다.
    return db.transaction(async () => {
      await lockBusiness(id);
      // 외부 호출 중 삭제 후 재등록된 다른 행에는 이전 결과를 쓰지 않는다.
      const current = await registeredBusinessGroup(userId, number);
      if (!current || current.id !== id) return undefined;
      // 먼저 저장된 번호는 갱신하지 않고 이번 참가조회에 재사용한다.
      if (current.groupNumber) return current.groupNumber;
      // 공유 행 잠금과 등록 관계가 확인된 상태에서 빈 번호만 채운다.
      await db.execute({ sql: "UPDATE businesses SET unty_grp_no = ? WHERE id = ? AND unty_grp_no IS NULL", args: [groupNumber, id] });
      // 현재 요청에서 사용할 저장값을 반환한다.
      return groupNumber;
    });
  }

  /**
   * 확인한 사업자의 현재 사용자 연결을 해제하고 마지막 연결이면 공유 데이터를 정리한다.
   * @param userId 인증된 서비스 사용자 ID.
   * @param id 목록에서 선택한 사업자의 내부 ID.
   * @param number 확인 당시 목록에 표시된 정규화 사업자등록번호.
   * @returns 해제했으면 true, 일치하는 연결이 없으면 false.
   * @throws 쓰기 실패 시 연결 해제와 사업자 삭제를 함께 취소하고 DB 오류를 전달한다.
   */
  async function removeRegistration(userId: string, id: number, number: string) {
    // 연결 해제와 마지막 연결 판단을 같은 쓰기 트랜잭션으로 묶는다.
    return db.transaction(async () => {
      // 공유 연결의 마지막 사용자를 같은 잠금 안에서 판단한다.
      await lockBusiness(id);
      // 사용자 연결과 확인 당시 번호가 모두 일치할 때만 삭제한다.
      const removed = await db.execute({
        sql: `DELETE FROM user_businesses WHERE user_id = ? AND business_id = ?
              AND EXISTS (SELECT 1 FROM businesses WHERE id = ? AND registration_number = ?)`,
        args: [userId, id, id, number],
      });
      // 실제로 연결을 해제한 요청만 공유 사업자 정리를 시도한다.
      if (!removed.rowsAffected) return false;

      // 사업자 ID 인덱스로 남은 연결의 존재를 확인하고 없으면 외래 키로 수집 데이터도 정리한다.
      await db.execute({
        sql: `DELETE FROM businesses WHERE id = ?
              AND NOT EXISTS (SELECT 1 FROM user_businesses WHERE business_id = ?)`,
        args: [id, id],
      });
      // 트랜잭션이 커밋되면 호출부가 화면을 갱신할 수 있게 한다.
      return true;
    });
  }

  /**
   * 사용자 연결을 기준으로 목록에서 사용할 최소 식별 정보만 조회한다.
   * @param userId 인증한 내부 사용자 ID.
   * @returns 내부 ID 순서의 사업자 ID, 번호와 확인된 업체명.
   * @throws 조회에 실패하면 DB 오류를 전달한다.
   */
  async function listForUser(userId: string) {
    // 현재 사용자 연결을 읽고 각 사업자의 기본정보에서 첫 유효 업체명만 가져온다.
    const rows = await db.prepare(`SELECT u.business_id, b.registration_number,
      (SELECT NULLIF(trim(${companyName}), '') FROM business_basic p
        WHERE p.business_id = u.business_id AND NULLIF(trim(${companyName}), '') IS NOT NULL
        ORDER BY p.payload LIMIT 1) AS name
      FROM user_businesses u JOIN businesses b ON b.id = u.business_id
      WHERE u.user_id = ? ORDER BY u.business_id`).all(userId);
    // 원본 업무 행과 수집 진단을 제외한 목록 모델을 구성한다.
    return rows.map((row) => ({ id: Number(row.business_id), number: String(row.registration_number), name: row.name as string | null }));
  }

  /**
   * 등록 관계, 데이터 버전과 최신 수집 상태를 한 문장으로 조회한다.
   * @param userId 인증한 내부 사용자 ID.
   * @param id 선택한 사업자의 내부 ID.
   * @returns 등록된 경우 상세 조합에 필요한 행, 관계가 없으면 빈 배열.
   * @throws DB 조회 오류를 전달한다.
   */
  async function detailMetadata(userId: string, id: number) {
    // 업무 테이블을 열지 않고 권한을 확인한다. 수집된 상태가 없어도 등록 행은 반환한다.
    return db.prepare(`SELECT b.registration_number, b.data_version, c.kind,
      CASE WHEN c.status = 'running' AND c.lease_until <= ? THEN 'incomplete' ELSE c.status END AS status
      FROM user_businesses u JOIN businesses b ON b.id = u.business_id
      LEFT JOIN business_collection c ON c.business_id = b.id
      WHERE u.user_id = ? AND u.business_id = ?`).all(Date.now(), userId, id);
  }

  /**
   * 권한을 확인한 사업자의 업무 데이터가 요청한 버전과 일치할 때만 읽는다.
   * @param id 권한 확인을 통과한 사업자의 내부 ID.
   * @param version 권한 조회에서 확인한 업무 데이터 버전.
   * @returns 요청한 버전에서 읽은 7종 업무 행.
   * @throws 조회 사이에 버전이 바뀌었거나 삭제됐거나 DB 조회가 실패한 경우.
   */
  async function itemsForVersion(id: number, version: string): Promise<BusinessItems> {
    // 단일 SQL 스냅샷에서 버전 일치 표시와 업무 행을 함께 읽는다.
    const { rows } = await db.execute({ sql: businessItemsSql, args: [id, version] });
    // 일치 표시조차 없으면 빈 응답으로 캐시하지 않고 호출부에 재조회 신호를 보낸다.
    if (!rows.length) throw new BusinessDataVersionChangedError();

    // 모든 유형을 초기화해 정상 빈 데이터도 캐시할 수 있게 한다.
    const items = Object.fromEntries(BUSINESS_API_KINDS.map((kind) => [kind, []])) as BusinessItems;
    for (const row of rows) {
      // 일치 표시 행은 제외하고 실제 업무 데이터만 저장한다.
      if (typeof row.payload === "string") items[row.kind as BusinessApi].push(JSON.parse(row.payload) as BusinessItem);
    }
    // 수집 상태나 사용자 정보 없이 버전으로 식별된 업무 데이터만 반환한다.
    return items;
  }

  /**
   * 현재 등록 관계와 수집 상태를 검증한 뒤 버전 일치 업무 데이터로 상세를 구성한다.
   * @param userId 인증한 내부 사용자 ID.
   * @param id 선택한 사업자의 내부 ID.
   * @param readItems 권한 확인 뒤 호출할 서버 캐시 조회 함수. 생략 시 DB에서 직접 읽는다.
   * @returns 등록 사업자의 상세 또는 등록 관계가 없을 경우 undefined.
   * @throws 버전 경합 이외의 조회 또는 데이터 해석 오류를 전달한다.
   */
  async function detailForUser(userId: string, id: number, readItems?: ReadBusinessItems) {
    /**
     * 등록 확인 결과와 요청 버전의 업무 행을 화면 모델로 조합한다.
     * @param read 권한 확인 뒤 업무 행을 조회하는 함수.
     * @returns 권한이 있는 사업자의 상세 또는 undefined.
     * @throws 저장소 또는 업무 데이터 조회 오류를 전달한다.
     */
    async function load(read: ReadBusinessItems) {
      // 관계가 없는 요청은 업무 데이터와 캐시에 접근하기 전에 종료한다.
      const metadata = await detailMetadata(userId, id);
      const [business] = metadata;
      if (!business) return undefined;
      // 캐시 키의 버전과 화면 수집 상태를 동일한 권한 조회에서 얻는다.
      const items = await read(id, String(business.data_version));
      const sections = Object.fromEntries(BUSINESS_API_KINDS.map((kind) => [
        kind, { items: items[kind], status: "incomplete" },
      ])) as Record<BusinessApi, BusinessSection>;
      // 최신 상태는 업무 데이터 캐시를 수정하지 않고 화면에만 합친다.
      for (const { kind, status } of metadata) {
        if (typeof kind === "string") sections[kind as BusinessApi].status = status as DisplayStatus;
      }
      return { number: String(business.registration_number), sections };
    }

    // 일반 상세 요청은 읽기 트랜잭션 없이 캐시를 조회한다.
    if (readItems) {
      try {
        return await load(readItems);
      } catch (error) {
        // 버전 경합만 처리하며 실제 조회 장애는 상위에서 처리하도록 전달한다.
        if (!(error instanceof BusinessDataVersionChangedError)) throw error;
      }
    }
    // 경합 시 권한과 업무 행을 일관된 DB 스냅샷에서 한 번 다시 읽는다.
    return db.transaction(() => load(itemsForVersion), false);
  }

  /**
   * 아직 완료되지 않은 API를 한 문장에서 확보한다.
   * @param id 대상 사업자의 내부 ID.
   * @param token 현재 시도의 고유 실행권.
   * @param now 실행권 만료를 비교할 밀리초 시각.
   * @param until 현재 실행권 만료 시각.
   * @param referenceDate SMPP에서 공통으로 사용할 한국 기준일.
   * @param refresh 성공 항목도 포함하는 전체 갱신 여부. 호출자는 사업자 쓰기 트랜잭션에서 실행한다.
   * @returns 이 시도에서 확보한 업무 유형.
   * @throws 실행권을 저장하지 못하면 DB 오류를 전달한다.
   */
  async function claim(id: number, token: string, now: number, until: number, referenceDate: string, refresh = false) {
    // 전체 갱신의 사전 확인과 실제 실행권 확보 사이에 다른 요청이 끼어들지 않게 한다.
    await lockBusiness(id);
    // 전체 갱신은 유효한 실행권이 하나라도 있으면 일부만 확보하지 않는다.
    if (refresh && await db.prepare(`SELECT 1 FROM business_collection
      WHERE business_id = ? AND status = 'running' AND lease_until > ? LIMIT 1`).get(id, now)) return [];

    // 각 API 정의에서 기준일 적용 대상을 정하고 DB에 한 번에 전달한다.
    const sources = BUSINESS_API_KINDS.map((kind) => ({ kind, date: BUSINESS_APIS[kind].certificate ? referenceDate : null }));
    // 누락 또는 실패 항목과 이전 실행이 만료된 항목만 현재 실행권으로 전환한다.
    const result = await db.execute({
      sql: `INSERT INTO business_collection(business_id, kind, status, reference_date, lease_token, lease_until)
            ${sourceRows} WHERE true
            ON CONFLICT(business_id, kind) DO UPDATE SET status = 'running',
              reference_date = excluded.reference_date, lease_token = excluded.lease_token, lease_until = excluded.lease_until
            WHERE business_collection.status = 'failed' OR
              (CAST(? AS INTEGER) = 1 AND business_collection.status = 'succeeded') OR
              (business_collection.status = 'running' AND business_collection.lease_until <= ?)
            RETURNING kind`,
      args: [id, token, until, JSON.stringify(sources), refresh ? 1 : 0, now],
    });
    // 실제로 확보한 항목만 외부 요청 대상으로 전달한다.
    return result.rows.map((row) => row.kind as BusinessApi);
  }

  /**
   * 현재 실행권 소유자가 완전한 업무 응답을 저장하고 완료 상태로 전환한다.
   * PostgreSQL의 추천 유형은 원본 교체 후 추천 버전을 같은 트랜잭션 안에서 갱신한다.
   * @param id 대상 사업자의 내부 ID.
   * @param kind 저장할 API 유형.
   * @param token 현재 시도의 실행권.
   * @param items 전체 페이지를 검증한 업무 데이터.
   * @returns 커밋 후 saved, 실행권 만료 또는 인수로 반영하지 않았으면 lease-lost.
   * @throws 데이터, 상태 또는 추천 버전을 저장하지 못하면 해당 유형의 반영을 취소하고 DB 오류를 전달한다.
   */
  async function complete(id: number, kind: BusinessApi, token: string, items: BusinessItem[]) {
    // 쓰기 트랜잭션에서 실행권 확인과 업무 데이터 교체를 묶는다.
    return db.transaction(async (): Promise<"saved" | "lease-lost"> => {
      // 완료 트리거가 갱신하는 사업자 행을 실행권보다 먼저 잠근다.
      await lockBusiness(id);
      // 실행권을 잃은 요청은 후속 시도의 데이터나 상태를 바꿀 수 없다.
      const updated = await db.execute({
        sql: `UPDATE business_collection SET status = 'succeeded', lease_token = NULL, lease_until = NULL,
              error = NULL, diagnostics = NULL
              WHERE business_id = ? AND kind = ? AND lease_token = ? AND lease_until > ?`,
        args: [id, kind, token, Date.now()],
      });
      // 실행권이 만료됐거나 다른 시도가 인수했으면 업무 데이터를 그대로 두고 결과를 구분한다.
      if (!updated.rowsAffected) return "lease-lost";

      // 테이블 선택과 SMPP 유형 조건은 고정된 API 정의에서 가져온다.
      const { table, certificate } = BUSINESS_APIS[kind];
      const scope = certificate ? "business_id = ? AND kind = ?" : "business_id = ?";
      const scopeArgs = certificate ? [id, kind] : [id];
      // 정상 성공한 유형만 새 응답으로 교체하고 다른 사업자·유형은 보존한다.
      await db.execute({ sql: `DELETE FROM ${table} WHERE ${scope}`, args: scopeArgs });
      // 업무 필드 순서가 고정된 JSON을 복합 기본 키로 비교하여 동일 행을 한 번만 저장한다.
      const payloads = JSON.stringify(items.map((item) => JSON.stringify(item)));
      await db.execute({
        sql: certificate
          ? `INSERT INTO ${table}(business_id, kind, payload) SELECT ?, ?, value FROM ${payloadRows} WHERE true ON CONFLICT DO NOTHING`
          : `INSERT INTO ${table}(business_id, payload) SELECT ?, value FROM ${payloadRows} WHERE true ON CONFLICT DO NOTHING`,
        args: [...scopeArgs, payloads],
      });
      // 추천 대상 유형의 성공만 해시에 반영하고, 원본과 버전의 커밋 시점을 일치시킨다.
      if (postgres && BUSINESS_RECOMMENDATION_KINDS.includes(kind)) {
        await updateBusinessRecommendationVersion(db, id);
      }
      // 원본과 필요한 버전 반영을 마친 뒤 커밋 결과를 호출부에 전달한다.
      return "saved";
    });
  }

  /**
   * 업무 데이터는 그대로 두고 현재 시도의 실패 진단을 저장한다.
   * @param id 대상 사업자의 내부 ID.
   * @param kind 실패한 API 유형.
   * @param token 현재 시도의 실행권.
   * @param diagnostics 인증 정보를 제거한 공통 오류 진단.
   * @throws 실패 상태를 기록하지 못하면 DB 오류를 전달한다.
   */
  async function fail(id: number, kind: BusinessApi, token: string, diagnostics: CollectionDiagnostic) {
    // 아직 현재 실행권으로 열려 있는 시도에만 요약과 구조화 진단을 기록한다.
    await db.execute({
      sql: `UPDATE business_collection SET status = 'failed', lease_token = NULL, lease_until = NULL,
            error = ?, diagnostics = ? WHERE business_id = ? AND kind = ? AND lease_token = ? AND lease_until > ?`,
      args: [diagnostics.message || "사업자 정보 수집에 실패했습니다.", JSON.stringify(diagnostics), id, kind, token, Date.now()],
    });
  }

  // 등록 서비스에서 트랜잭션 경계를 조합할 수 있게 저장소 동작을 전달한다.
  return { register, registeredNumber, registeredBusinessGroup, saveBusinessGroup, removeRegistration, listForUser, detailForUser, itemsForVersion, claim, complete, fail };
}

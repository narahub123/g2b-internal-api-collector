import { canLookUpBriefingParticipation } from "@/entities/notice/model/briefing-participation";
import type { NoticeKey } from "@/entities/notice";
import { normalizeBusinessNumber } from "@/entities/business/model/business-number";
import { lookUpBriefingParticipation } from "@/features/notice-briefing/server";
import { G2bLookupError } from "@/shared/api/g2b/g2b-lookup-error";
import { withBusinessAccess } from "@/server/auth/business-access";
import { verifyBusinessUser } from "@/server/auth/business-session";
import { getG2bDatabase, getG2bRepository } from "@/server/g2b/repository";
import { openBusinessInformation } from "@/server/g2b/repository/business-information";
import { describeCollectionError } from "@/shared/api/g2b/collection-diagnostic";
import { maintenanceResponse } from "@/shared/api/g2b/g2b-maintenance";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";

/** 공고 상세 주소에 전달되는 비동기 경로 정보다. */
type BriefingContext = {
  /** 나라장터 공고번호와 세 자리 차수를 포함한다. */
  params: Promise<NoticeKey>;
};

/**
 * 선택지와 참가조회 응답을 브라우저 및 공유 캐시에 남기지 않고 전송한다.
 * @param body 화면에 전달할 JSON 데이터.
 * @param status 정상 응답 또는 오류의 HTTP 상태.
 * @returns 캐시가 금지된 JSON 응답.
 */
function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 현재 주소의 저장 공고를 읽고 화면과 동일한 참가조회 조건을 검사한다.
 * @param context 공고번호와 차수를 포함한 라우트 정보.
 * @returns 조회 가능한 저장 공고의 키 또는 미존재·제외 시 undefined.
 * @throws 저장소에서 공고를 읽지 못한 경우.
 */
async function loadBriefingKey({ params }: BriefingContext): Promise<NoticeKey | undefined> {
  // 저장소 조회 전에 경로의 번호와 차수가 공고 상세 형식에 맞는지 확인한다.
  const key = await params;
  if (g2bNumber(key.number) !== key.number || !/^\d{3}$/.test(key.revision)) return;
  // 조작된 요청도 화면과 같은 원본 기준으로 검사한다.
  const notice = await getG2bRepository().find(key);
  if (notice && canLookUpBriefingParticipation(notice)) {
    return { number: notice.number, revision: notice.revision };
  }
}

/**
 * 로그인한 사용자의 등록 업체를 현재 공고의 Dialog에 제공한다.
 * @param _request 업무 인증 가드가 검사한 요청.
 * @param context 현재 공고 주소 정보.
 * @returns 등록 업체 목록 또는 접근·목록 조회 실패 응답.
 */
async function getBusinesses(_request: Request, context: BriefingContext) {
  try {
    // 가드와 동일한 요청 범위 인증 결과에서 현재 사용자 ID를 얻는다.
    const auth = await verifyBusinessUser();
    if (auth.status !== "authenticated") return reply({ error: "등록 업체를 확인할 수 없습니다." }, 503);
    // 대상 공고에서만 사용자 목록을 제공한다.
    if (!await loadBriefingKey(context)) return reply({ error: "참가조회 대상 공고를 찾을 수 없습니다." }, 404);
    // 마이페이지와 같은 사용자 범위의 저장 업체를 읽는다.
    const businesses = await openBusinessInformation(getG2bDatabase()).listForUser(auth.user.id);
    // 선택에 필요한 번호와 업체명만 전달한다.
    return reply({ businesses: businesses.map(({ number, name }) => ({ number, name })) });
  } catch {
    // 목록 조회 실패를 빈 목록과 구분해 재시도할 수 있게 한다.
    return reply({ error: "등록 업체 목록을 불러오지 못했습니다." }, 503);
  }
}

/**
 * 검증된 공고와 사업자등록번호로 참가조회 API를 호출한다.
 * @param request 사업자등록번호 JSON을 담은 업무 요청.
 * @param context 현재 공고 주소 정보.
 * @returns 정제한 참가 상태 또는 입력·업무·시스템 오류 응답.
 */
async function postParticipation(request: Request, context: BriefingContext) {
  // 등록 번호와 직접 입력 번호 모두 같은 형식 및 검증 숫자 검사를 거친다.
  let businessNumber: string;
  try {
    // 유효한 JSON 문자열 필드만 사업자등록번호로 해석한다.
    const body = await request.json();
    businessNumber = normalizeBusinessNumber(typeof body?.businessNumber === "string" ? body.businessNumber : "");
  } catch {
    // 잘못된 요청은 외부 API 호출 전에 종료한다.
    return reply({ error: "사업자등록번호를 확인해 주세요." }, 400);
  }

  try {
    // 사용자 입력 대신 저장된 공고 키를 외부 요청에 사용한다.
    const key = await loadBriefingKey(context);
    if (!key) return reply({ error: "참가조회 대상 공고를 찾을 수 없습니다." }, 404);
    // 현재 사용자 연결 범위에서 저장한 번호를 재사용해 익명 세션으로 조회한다.
    const auth = await verifyBusinessUser();
    if (auth.status !== "authenticated") return reply({ error: "참가조회 사용자를 확인할 수 없습니다." }, 503);
    return reply(await lookUpBriefingParticipation(key, auth.user.id, businessNumber));
  } catch (error) {
    // 공통 점검 상태와 안내를 캐시 금지 응답에 유지한다.
    const maintenance = maintenanceResponse(error);
    if (maintenance) return reply(await maintenance.json(), maintenance.status);
    // 업체 검색 결과나 반환 식별자를 검증하지 못한 경우 정제된 안내만 반환한다.
    if (error instanceof G2bLookupError) return reply({ error: error.message }, error.status);
    // 원본 업무 오류 내용은 화면에 전달하지 않고 공통 진단의 단계만 확인한다.
    const { step } = describeCollectionError(error);
    if (step === "나라장터 업무 응답") {
      return reply({ error: "나라장터에서 참가조회 요청을 처리하지 못했습니다." }, 502);
    }
    // 통신, 세션, 응답 형식과 저장소 장애는 다시 실행할 수 있도록 안내한다.
    return reply({ error: "참가 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요." }, 503);
  }
}

// 로그인 권한을 두 독립적인 API 진입점에 모두 적용한다.
export const GET = withBusinessAccess("USER", getBusinesses);
export const POST = withBusinessAccess("USER", postParticipation);

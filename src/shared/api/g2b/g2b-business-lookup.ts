import { normalizeBusinessNumber } from "@/entities/business/model/business-number";
import { postG2b, type G2bRequest } from "@/features/collect-g2b/api/request";
import { createG2bSession } from "./g2b-session";
import { G2bLookupError } from "./g2b-lookup-error";

// 업체 검색 화면의 메뉴 식별자를 참가조회 화면의 기본 메뉴와 구분한다.
const businessSearchMenu = '{"menuNo":"02569","menuCangVal":"FACA109_01","bsneClsfCd":"%EC%97%85130023","scrnNo":"05806"}';

/**
 * 업체 조회 목록의 행이 요청한 사업자등록번호의 업체인지 확인한다.
 * @param entry 나라장터 업체 조회 목록의 원본 행.
 * @param businessNumber 검증과 정규화를 마친 요청 번호.
 * @returns 번호가 일치하면 참, 형식이 잘못되었거나 다른 업체이면 거짓.
 */
function matchesBusiness(entry: unknown, businessNumber: string): entry is { untyGrpNo?: unknown } {
  // 목록에서 업체 번호가 있는 행만 비교한다.
  if (!entry || typeof entry !== "object" || !("bzmnRegNo" in entry) || typeof entry.bzmnRegNo !== "string") return false;
  try {
    // 요청과 같은 정규화 규칙으로 하이픈이 포함된 응답도 비교한다.
    return normalizeBusinessNumber(entry.bzmnRegNo) === businessNumber;
  } catch {
    // 잘못된 번호의 행을 요청 업체로 선택하지 않는다.
    return false;
  }
}

/**
 * 조달업체 목록에서 요청 번호에 해당하는 유일한 통합단체번호를 찾는다.
 * @param businessNumber 정규화와 검증을 마친 사업자등록번호.
 * @param request 참가조회에서 재사용할 익명 세션 요청 함수. 등록 시에는 새로 발급한다.
 * @returns 요청 번호와 정확히 일치하는 업체의 통합단체번호.
 * @throws 조달업체 조회에 실패하거나 단일 일치 업체를 확인할 수 없는 경우.
 */
export async function lookUpBusinessGroupNumber(businessNumber: string, request?: G2bRequest) {
  // 참가조회가 전달한 세션을 우선 사용하고 등록에서는 조회에 필요한 세션을 발급한다.
  const sessionRequest = request ?? await createG2bSession();
  // 사업자등록번호 검색의 첫 페이지에서 참가조회에 필요한 통합단체번호를 조회한다.
  const businesses = await postG2b(
    "/fu/fuu/fuua/PrsnMbrOgdp/selectEtpsListTotCnt.do",
    "sbmSrch",
    { dlParamM: { bzmnRegNo: businessNumber, grpNm: "", currentPage: 1, kfsmJoinYn: "", usrNm: "", usrId: "", recordCountPerPage: "10", totCnt: "" } },
    sessionRequest,
    businessSearchMenu,
  );
  // 응답 형식이 잘못된 경우를 정상적인 빈 검색 결과와 구분한다.
  const rows: unknown = businesses.dlResult;
  if (!Array.isArray(rows)) throw new G2bLookupError(502, "나라장터 업체 정보를 확인할 수 없습니다.");
  // 요청 번호와 일치하는 업체가 정확히 하나일 때만 통합단체번호를 사용한다.
  const matches = rows.filter((row) => matchesBusiness(row, businessNumber));
  if (!matches.length) throw new G2bLookupError(404, "사업자등록번호에 해당하는 업체 정보를 찾을 수 없습니다.");
  const token = matches[0].untyGrpNo;
  const groupNumber = typeof token === "string" ? token.trim() : "";
  if (matches.length !== 1 || !groupNumber) throw new G2bLookupError(502, "나라장터 업체 정보를 확인할 수 없습니다.");

  // 검증된 번호만 두 업무에 제공한다.
  return groupNumber;
}

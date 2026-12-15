import type { NoticeKey } from "@/entities/notice";
import { normalizeBusinessNumber } from "@/features/business-information/server/registration";
import { postG2b } from "@/features/collect-g2b/api/request";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { BriefingLookupError, toBriefingResult } from "./model";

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
 * 나라장터 익명 세션에서 업체를 특정한 뒤 현재 공고의 참가 정보를 조회해 표시용으로 변환한다.
 * @param key 저장 공고의 공고번호와 차수.
 * @param businessNumber 서버에서 검증한 10자리 사업자등록번호.
 * @returns 등록 상태와 화면에 표시할 업체신청정보.
 * @throws 익명 세션 발급, 시스템 점검, 통신, 응답 검증 또는 업무 오류가 발생하거나 업체를 특정할 수 없는 경우.
 */
export async function lookUpBriefingParticipation(key: NoticeKey, businessNumber: string) {
  // 공통 세션의 쿠키를 확보하고 두 API 요청에 재사용한다.
  const request = await createG2bSession();
  // 사업자등록번호 검색의 첫 페이지에서 참가조회에 필요한 통합단체번호를 조회한다.
  const businesses = await postG2b(
    "/fu/fuu/fuua/PrsnMbrOgdp/selectEtpsListTotCnt.do",
    "sbmSrch",
    { dlParamM: { bzmnRegNo: businessNumber, grpNm: "", currentPage: 1, kfsmJoinYn: "", usrNm: "", usrId: "", recordCountPerPage: "10", totCnt: "" } },
    request,
    businessSearchMenu,
  );
  // 응답 형식이 잘못된 경우를 정상적인 빈 검색 결과와 구분한다.
  const rows: unknown = businesses.dlResult;
  if (!Array.isArray(rows)) throw new BriefingLookupError(502, "나라장터 업체 정보를 확인할 수 없습니다.");
  // 요청 번호와 일치하는 업체가 정확히 하나일 때만 통합단체번호를 사용한다.
  const matches = rows.filter((row) => matchesBusiness(row, businessNumber));
  if (!matches.length) throw new BriefingLookupError(404, "사업자등록번호에 해당하는 업체 정보를 찾을 수 없습니다.");
  const token = matches[0].untyGrpNo;
  const groupNumber = typeof token === "string" ? token.trim() : "";
  if (matches.length !== 1 || !groupNumber) throw new BriefingLookupError(502, "나라장터 업체 정보를 확인할 수 없습니다.");

  // 업체를 특정한 경우에만 실제 통합단체번호로 참가 상태를 조회한다.
  const response = await postG2b(
    "/pb/pba/pbab/FildBfssPrcpAply/selectFildBfssPtcpEtps.do",
    "sbmSrch",
    {
      dlBfssPtcpEtpsInfoM: {
        bidPbancNo: key.number,
        bidPbancOrd: key.revision,
        etpsUntyGrpNo: groupNumber,
        bzmnRegNo: businessNumber,
      },
    },
    request,
  );
  // 성공 응답은 원본을 저장하지 않고 필요한 표시값으로 반환한다.
  return toBriefingResult(response.dlPtcpEtpsInqRsltM, { ...key, groupNumber });
}

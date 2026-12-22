import { postG2b } from "@/features/collect-g2b/api/request";
import { createG2bSession } from "./g2b-session";

// 나라장터의 시·도 및 시군구 목록을 조회하는 경로다.
const regionPath = "/fa/fac/faca/Bsne/selectCtpvSgnguList.do";

// 지역 조회 팝업을 식별하는 나라장터 메뉴 정보다.
const menuInfo = '{"menuNo":"02563","menuCangVal":"FACA249_01","bsneClsfCd":"%EC%97%85130023","scrnNo":"04049"}';
// 팝업에서 목록 검색을 실행하는 동작의 식별자다.
const submissionId = "mf_wfm_container_tacBidPbancLst_contents_tab2_body_CtpvSgnguPL_wframe_popupCnts_sbmSrch";

/** 나라장터가 제공하는 지역 식별 정보와 사용 상태다. */
export type G2bRegion = {
  /** 앞자리 0을 보존하는 10자리 법정동코드. */
  code: string;
  /** 상위 지역을 포함하는 전체 법정동명. */
  name: string;
  /** 나라장터에서 사용 대상으로 표시하는지 여부. */
  active: boolean;
};

/**
 * 나라장터 익명 세션을 확보한 뒤 시·도와 시군구 전체 목록을 한 번 조회한다.
 * 업무 성공을 확인한 뒤 모든 행의 목록 완전성과 필수 값을 검사한다.
 * @returns 원본 순서대로 정리한 지역 코드, 전체 이름 및 사용 상태.
 * @throws 익명 세션 발급, 통신, 업무 응답 또는 지역 목록 검증이 실패한 경우.
 */
export async function fetchG2bRegions(): Promise<G2bRegion[]> {
  // 지역 API 요청 전에 홈페이지에서 익명 쿠키를 발급받고 요청 함수에 보관한다.
  const sessionRequest = await createG2bSession();

  /**
   * 지역 팝업의 검색 동작을 지정하고 발급받은 익명 세션으로 요청한다.
   * @param url 나라장터 지역 조회 주소.
   * @param init 메뉴 정보와 요청 본문이 포함된 공통 POST 옵션.
   * @returns 공통 오류 검사에 전달할 나라장터 응답.
   * @throws 세션 요청을 보내거나 응답을 받는 데 실패한 경우.
   */
  function requestRegions(url: URL, init: RequestInit): Promise<Response> {
    // postG2b에서 구성한 헤더에 HAR의 검색 버튼 식별자를 추가한다.
    const headers = new Headers(init.headers);
    headers.set("Target-Id", "btnS0001");
    // 세션 요청 함수가 같은 출처의 쿠키와 익명 조회 헤더를 추가해 전송한다.
    return sessionRequest(url, { ...init, headers });
  }

  // HAR의 전체 조회 조건을 사용하고 모든 행을 첫 페이지에서 요청한다.
  const result = await postG2b(regionPath, submissionId, {
    dlParamM: {
      infoSysCd: "정010029",
      lgdngCd: "",
      lgdngNm: "",
      ctpvCd: "",
      ctpvNm: "",
      sgnguCd: "",
      sgnguNm: "",
      ctpvSgnguGbn: "C",
      unueRgnIncsYn: "",
      frctWhabIndtYn: "",
      currentPage: 1,
      recordCountPerPage: "1000",
      unueRgnIncshideYn: "",
    },
  }, requestRegions, menuInfo);

  // 업무 성공 응답에서 페이지 정보가 포함된 지역 행을 꺼낸다.
  const rows: unknown = result.dlCtpvSgnguL;
  // 빈 목록은 전체 지역 조회의 결과로 사용할 수 없다.
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("나라장터 지역 목록이 비어 있거나 형식이 올바르지 않습니다.");
  }

  // 같은 코드가 다른 이름으로 등록되는 경우를 감지한다.
  const codes = new Set<string>();
  // 원본 순서대로 검증을 통과한 지역을 담는다.
  const regions: G2bRegion[] = [];
  // 모든 행을 검증하며 첫 오류에서 조회를 중단한다.
  for (const row of rows) {
    // 행 수와 마지막 페이지 표시가 응답 전체에서 일치해야 한다.
    if (row?.currentPage !== 1 || row.totCnt !== rows.length || row.nextRowYn !== "N") {
      throw new Error("나라장터 지역 목록의 전체 건수 또는 페이지 정보가 일치하지 않습니다.");
    }
    // 시·도 행은 시군구 값이 없으므로 공통 법정동 필드만 검증한다.
    if (typeof row.lgdngCd !== "string" || !/^\d{10}$/.test(row.lgdngCd)
      || typeof row.lgdngNm !== "string" || !row.lgdngNm.trim()
      || (row.useYn !== "Y" && row.useYn !== "N")) {
      throw new Error("나라장터 지역 코드, 이름 또는 사용 상태의 형식이 올바르지 않습니다.");
    }
    // 중복 코드는 전체 조회의 정확성을 보장할 수 없으므로 실패로 처리한다.
    if (codes.has(row.lgdngCd)) throw new Error("나라장터 지역 목록에 중복 코드가 있습니다.");
    // 다음 행을 검사할 때 현재 코드를 중복 비교에 사용한다.
    codes.add(row.lgdngCd);
    // 업무별 변환을 호출자가 결정할 수 있도록 사용 상태를 함께 전달한다.
    regions.push({ code: row.lgdngCd, name: row.lgdngNm.trim(), active: row.useYn === "Y" });
  }
  // 일부 지역만 보완에 사용되는 일을 막기 위해 전체 검증 후 결과를 반환한다.
  return regions;
}

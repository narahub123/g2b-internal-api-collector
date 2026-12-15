import type { NoticeGuidanceResult } from "@/entities/notice/model/conditional-guidance";
import { noticePostRecord } from "@/entities/notice/model/notice-posts";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { findMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { postG2b } from "./request";

// 최초 게시일시와 우려품목 API가 사용하는 공고 상세 화면 식별자다.
const goodsMenu = '{"menuNo":"01196","menuCangVal":"PNPE027_01","bsneClsfCd":"%EC%97%85130026","scrnNo":"06085"}';
// 공사 국고귀속 조회는 원본 화면에서 최초 게시일자 조회와 같은 제출 식별자를 사용한다.
const forfeitureSubmission = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_selectFrstBidPbancPstgYmd";
// 최초 게시일시 조회에 실패하면 나라장터 기준 시간대로 후속 조회용 날짜를 만든다.
const publicationClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

// 수집 호출부가 기존 상세 응답 분기에서 선택한 업무 유형이다.
type GuidanceType = "goods" | "construction" | "technical" | "foreign";

/**
 * 검증된 공고 상세를 기준으로 새 저장본에 포함할 안내를 결정한다.
 * @param type 기존 수집 분기에서 선택한 적용 대상 공고 유형.
 * @param detail 유형별 상세 데이터 맵.
 * @param itemRows 일반 내자 물품의 원본 품목 배열.
 * @param recordFailure 수집 이력에 부가 조회 실패를 전달하는 콜백.
 * @returns 표시 대상 안내와 실패 단계. 정상 미대상은 빈 안내 목록으로 반환한다.
 * @throws 나라장터 점검 응답은 기존 수집 보류 경로로 전달한다.
 */
export async function collectNoticeGuidance(
  type: GuidanceType,
  detail: Record<string, unknown>,
  itemRows: unknown,
  recordFailure?: (reason: unknown) => void,
): Promise<NoticeGuidanceResult> {
  // 공통 안내부터 기록해 유형별 안내와 독립적으로 표시한다.
  const result: NoticeGuidanceResult = { entries: [], failures: [] };
  if ((detail.bidMthdCd === "입180008" || detail.bidMthdCd === "입180010") && detail.pbancNdcsYn !== "Y") {
    result.entries.push({ id: "private-tender" });
  }

  /**
   * 부가 조회 실패는 판정 결과에 기록하고 시스템 점검은 기존 수집 보류 흐름에 맡긴다.
   * @param stage 실패한 안내 조회 또는 입력값 확인 단계.
   * @param reason 수집 진단에 남길 원인.
   * @throws 원인이 나라장터 점검이면 같은 예외를 전달한다.
   */
  function report(stage: NoticeGuidanceResult["failures"][number], reason: unknown) {
    // 수집 중단이 필요한 원인과 안내에만 영향을 주는 오류를 구분한다.
    if (findMaintenance(reason)) throw reason;
    result.failures.push(stage);
    recordFailure?.(reason);
  }

  // 내자 공고에서 보증금 안내를 평가할 때만 최초 게시일시와 우려품목을 조회한다.
  if (type === "goods" && detail.prcmMthoSeCd === "조020001" && detail.prcmBsneSeCd === "01" &&
    detail.stdCtrtMthdCd !== "계030004" && detail.scsbdMthdCd === "낙030001" && detail.mnftrSpplSeCd !== "제240001") {
    try {
      // 같은 익명 세션에서 첫 조회와 후속 목록 조회를 순서대로 실행한다.
      const request = await createG2bSession();
      // 원본 일시를 구하지 못했을 때의 대체값을 한국 시간으로 준비한다.
      let publication = publicationClock.format(new Date()).replace(/\D/g, "");
      try {
        // 상세 공고번호만 보내 최초 게시일시를 조회한다.
        const first = await postG2b("/pn/pnp/pnpg/bidBsneCndtCrtr/selectFrstPbancPstgDt.do",
          "selectFrstPbancPstgDt", { dlParamM: { bidPbancNo: detail.bidPbancNo } }, request, goodsMenu);
        // 정상 값은 원본 형식 그대로 후속 요청에 전달한다.
        if (typeof first.frstPbancPstgDt !== "string" || !first.frstPbancPstgDt.trim()) {
          throw new Error("최초 공고 게시일시가 비어 있습니다.");
        }
        publication = first.frstPbancPstgDt;
      } catch (error) {
        // 통신 실패 또는 빈 일시는 기록하고 현재 시각으로 목록 조회를 계속한다.
        report("first-publication", error);
      }
      // PNPE226 목록의 정상 배열만 품목 비교에 사용한다.
      const concern = await postG2b("/pn/pnp/pnpg/bidBsneCndtCrtr/selectConcernItemList.do",
        "selectConcernItemList", { dmParam: { bidBsneCndtCrtrCd: "PNPE226", pstgDt: publication } }, request, goodsMenu);
      if (!Array.isArray(concern.lisBidInfoLst)) throw new Error("우려품목 목록 배열이 없습니다.");
      // 빈 품목번호끼리는 일치하지 않도록 검증하고 원본 번호로 비교한다.
      const noticeItems = new Set((Array.isArray(itemRows) ? itemRows : []).map((row) => noticePostRecord(row).dtlsPrnmNo));
      const entries = concern.lisBidInfoLst.map(noticePostRecord);
      // 비교키가 없는 행은 정상 불일치로 처리할 수 없으므로 목록 검증 실패로 기록한다.
      if (entries.some(({ bsneCndt3Val }) => typeof bsneCndt3Val !== "string" || !bsneCndt3Val.trim())) {
        throw new Error("우려품목 목록에 세부품명번호가 없는 행이 있습니다.");
      }
      if (entries.some(({ bsneCndt3Val }) => typeof bsneCndt3Val === "string" && bsneCndt3Val.trim() && noticeItems.has(bsneCndt3Val))) {
        // 하나라도 일치하면 화면에 사용할 전체 응답의 품목명만 보관한다.
        result.entries.push({ id: "concern-items", items: entries.flatMap(({ bsneCndt4Val }) =>
          typeof bsneCndt4Val === "string" && bsneCndt4Val.trim() ? [bsneCndt4Val] : []) });
      } else if (detail.mnftrSpplSeCd === "제240002" && detail.mnftrSpplYn === "Y") {
        // 정상 불일치인 경우에만 페이퍼컴퍼니 안내를 대신 표시한다.
        result.entries.push({ id: "paper-company" });
      }
    } catch (error) {
      // 세션·목록 실패는 정상 불일치가 아니므로 보증금 분기를 선택하지 않는다.
      report("concern-items", error);
    }
  }

  // 강원랜드 식자재 지정업체 안내는 모든 원본 코드가 일치할 때 추가한다.
  if (type === "goods" && detail.pbancInstUntyGrpNo === "IN0100000059188" && detail.prcmBsneSeCd === "01" &&
    detail.lcrtTyCd === "계040003" && detail.stdCtrtMthdCd === "계030002" &&
    detail.ctrtTyCd === "계120002" && detail.scsbdMthdCd === "낙030021") {
    result.entries.push({ id: "kangwon-land" });
  }

  // 적격심사 조건을 충족하는 공사만 국고귀속 여부를 조회한다.
  if (type === "construction" && detail.bidQlfcFctExmnYn === "Y" &&
    detail.prcmMthoSeCd === "조020001" && detail.scsbdMthdCd === "낙030001") {
    let forfeiture = false;
    try {
      // 원본 상세의 식별자와 업역·계약법 값을 그대로 전달한다.
      const { bidPbancNo, bidPbancOrd, faciAplcnYn, cbsarSeCd, lcrtTyCd } = detail;
      const request = await createG2bSession();
      const response = await postG2b("/pn/pnp/pnpe/facilBidPbac/selectBidDepoPayNtrsRvrsPopupYn.do",
        forfeitureSubmission, { dlParamM: { bidPbancNo, bidPbancOrd, faciAplcnYn, cbsarSeCd, lcrtTyCd } }, request);
      // 정상 응답의 명시적인 Y만 국고귀속 안내에 사용한다.
      const flag = noticePostRecord(response.result).bidDepoPayNtrsRvrsPopupYn;
      if (typeof flag !== "string" || !flag.trim()) throw new Error("입찰보증금 국고귀속 여부가 비어 있습니다.");
      forfeiture = flag === "Y";
    } catch (error) {
      // 조회 실패 상태는 기록하고 일반 사실조사 안내를 유지한다.
      report("construction-check", error);
    }
    result.entries.push({ id: forfeiture ? "construction-forfeiture" : "construction-check" });
  }

  // 기술용역의 안전점검 지정 여부는 상세 값만으로 판정한다.
  const year = detail.sftyChckDsgnEtpsDsgnYear;
  if (type === "technical" && detail.lcrtTyCd === "계040003" && detail.scsbdMthdCd === "낙030033" &&
    detail.untyNmstUtznInstYn === "Y" && year != null && String(year).trim()) {
    const organization = detail.sftyChckDsgnEtpsDsgnYearNm;
    // 명칭이 없으면 불완전한 자격 안내를 저장하지 않고 진단만 남긴다.
    if (typeof organization === "string" && organization.trim()) {
      result.entries.push({ id: "safety-inspection", organization });
    } else {
      report("safety-inspection", new Error("안전점검 수행기관 지정 명칭이 비어 있습니다."));
    }
  }
  // 화면 조회가 추가 API를 호출하지 않아도 되도록 수집 시점의 판정을 반환한다.
  return result;
}

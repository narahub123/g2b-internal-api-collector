import type { NoticeKey } from "@/entities/notice";
import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { postG2b } from "./request";
import { collectPages } from "./collect-pages";

// 비축 상세 화면이 공고 키 및 페이지와 함께 빈 문자열로 제출하는 원본 필드다.
const reserveEmptyRequestFields = [
  "pbancSttsCd", "pbancSttsNm", "pbancPstgDt", "bidPbancNoOrd", "usrDocNoVal", "bidPbancNm",
  "dmstUntyGrpNm", "pbancInstUntyGrpNm", "bidMthdNm", "scsbdMthdNm", "scsbdMthdDtlsNm",
  "bidCtrtMthdNm", "dmstcOvrsSeNm", "frstAtmgNm", "bidBlffNm", "slprRcptBgngDt", "slprRcptDdlnDt",
  "onbsPrnmntDt", "onbsPlacNm", "rbidPrmsYn", "pnprDcsnMthoNm", "laseMtnb", "laseWncrItrt",
  "laseDolrItrt", "dolrExrt", "itemPbancUntyAtchFileNo", "exrtAplcnDt", "pbancKndNm", "rsrvCtrtFormNm",
  "bidDepoPayYn", "bidDepoPayTermDt", "ppsCtrtPicNm", "ctrtTyNm", "pbancPicId", "pbancPicNm",
  "pbancPicTlphNo", "lcrtTyCd", "lcrtTyNm", "lastPbancYn", "emrgPbancYn", "rsrvSeNm",
  "relaPbancNo", "recordCountPerPage",
] as const;

/**
 * 비축 상세와 구매 대상물품을 조회한다. 페이지별 공고 식별자와 품목 목록을 검증하고,
 * 원본 화면의 다음 페이지 표시가 남아 있으면 순서대로 후속 원본 응답을 보관한다.
 * @param key 상세 및 후속 페이지 조회에 사용할 공고번호와 정규화한 차수.
 * @param businessCode 비축 내자 또는 비축 외자 업무 코드.
 * @param submission 원본 상세 화면의 제출 식별자.
 * @returns 첫 페이지 원본과 후속 페이지가 있는 경우 각 페이지의 원본 응답.
 * @throws 상세 응답이 요청한 공고와 다르거나 품목 페이지를 끝까지 확인할 수 없는 경우.
 */
export async function fetchReserveNotice(key: NoticeKey, businessCode: "12" | "13", submission: string) {
  // 모든 페이지가 공유하는 제출 맵을 만들고 각 요청에서 페이지 번호만 바꾼다.
  const request = {
    ...Object.fromEntries(reserveEmptyRequestFields.map((field) => [field, ""])),
    bidPbancNo: key.number,
    bidPbancOrd: key.revision,
    prcmBsneSeCd: businessCode,
  };
  // 기존 비축 상세의 페이지 요청과 검증 조건을 공통 순회에 전달한다.
  const pages = await collectPages({
    /**
     * 비축 공고의 현재 페이지를 전용 상세 API로 조회한다.
     * @param number 요청 페이지 번호.
     * @returns 비축 상세 원본.
     * @throws 상세 요청에 실패한 경우.
     */
    fetchPage: (number) => postG2b("/pn/pnp/pnpe/BidPbac/selectRsrvBidPbacDtlInfo.do", submission, {
      dlBidPbancM: { ...request, currentPage: number },
    }),
    /**
     * 비축 물품 배열을 읽는다. 배열 형식 오류는 공고 식별 확인 후 처리한다.
     * @param response 비축 상세 원본.
     * @returns 원본 물품 배열 또는 검증에 전달하는 빈 배열.
     */
    readRows: (response): Record<string, unknown>[] => Array.isArray(response.dlBidPbancItemL) ? response.dlBidPbancItemL : [],
    /**
     * 원본 공고 식별자 및 마지막 물품 행의 페이지 정보를 검증한다.
     * @param current 현재 페이지의 원본, 요청 번호 및 물품 배열.
     * @throws 공고, 페이지 또는 물품 배열이 올바르지 않은 경우.
     */
    validatePage({ response, rows: items, number: page }) {
      // 본문 식별자는 후속 페이지에서도 요청한 공고와 일치해야 한다.
      const detail = response.dlBidPbancM;
      // 숫자 차수와 앞에 0이 붙은 차수는 같은 공고차수로 검증한다.
      const revision = String(detail?.bidPbancOrd);
      // 잘못된 공고 또는 업무의 응답으로 기존 저장본을 갱신하지 못하게 한다.
      if (detail?.bidPbancNo !== key.number || !/^\d{1,3}$/.test(revision) ||
          revision.padStart(3, "0") !== key.revision || detail?.prcmBsneSeCd !== businessCode ||
          typeof detail?.bidPbancNm !== "string" || !detail.bidPbancNm.trim()) {
        throw collectionValidationError("요청한 비축 공고의 상세 응답을 받지 못했습니다.", "dlBidPbancM",
          key, { number: detail?.bidPbancNo, revision });
      }
      // 구매 대상물품 배열이 누락되거나 후속 페이지가 비어 있으면 부분 수집으로 처리한다.
      if (!Array.isArray(response.dlBidPbancItemL) || (page > 1 && items.length === 0)) {
        throw collectionValidationError("비축 공고의 구매 대상물품 페이지가 누락됐습니다.", "dlBidPbancItemL");
      }
      // 마지막 행의 응답 페이지 정보로 같은 페이지의 반복과 잘못된 이동을 검증한다.
      const last = items.at(-1);
      const more = last?.nextRowYn === "Y";
      // 다음 페이지를 요청할 때는 원본 페이지 식별자와 전체 건수로 잘못된 반복을 막는다.
      if (((page > 1 || more || last?.currentPage != null) && Number(last?.currentPage) !== page) ||
          (more && (!Number.isSafeInteger(Number(last.totCnt)) || Number(last.totCnt) <= page))) {
        throw collectionValidationError("비축 공고의 구매 대상물품 페이지가 일치하지 않습니다.", "dlBidPbancItemL");
      }
    },
    /**
     * 비축 원본 마지막 행이 다음 페이지를 명시하는지 확인한다.
     * @param page 현재 페이지의 물품 배열.
     * @returns 원본이 다음 페이지를 예고하면 참.
     */
    hasNextPage: ({ rows }) => rows.at(-1)?.nextRowYn === "Y",
  });
  // 첫 상세 원본과 후속 페이지 원본을 기존 키와 배열 순서로 보존한다.
  const [firstPage, ...following] = pages;
  const additionalPages = following.map(({ response }) => response);
  return additionalPages.length ? { ...firstPage.response, reserveItemPages: additionalPages } : firstPage.response;
}

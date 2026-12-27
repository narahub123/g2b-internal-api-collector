import type { NoticeKey } from "@/entities/notice";
import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { postG2b } from "./request";
import { collectPages } from "./collect-pages";

// 원본 구매대상물품 그리드의 한 페이지 행 수다.
const catalogItemPageSize = 10;

// 원본 상세 첫 제출에서 공고 식별자와 현재 페이지 이외에 빈 문자열을 전송하는 필드다.
const catalogEmptyFields = [
  "ctrtDmndRcptNo", "ctrtDmndRcptOrd", "docPcstCd", "pbancSttsCd", "pbancSttsNm",
  "etcAmt", "prcmBsneSeCd", "ctrtTyCd", "usrDocNoVal", "bidPbancNm",
  "pbancInstUntyGrpNo", "pbancInstUntyGrpNm", "brcoOrgnCd", "dmstUntyGrpNo", "dmstUntyGrpNm",
  "bidMthdCd", "scsbdMthdCd", "scsbdMthdDtlsCd", "bidCtrtMthdCd", "slprRcptBgngDay",
  "slprRcptBgngTime", "slprRcptDdlnDay", "slprRcptDdlnTime", "onbsPrnmntDay", "onbsPrnmntTime",
  "onbsPlacCd", "onbsPlacNm", "bidQlfcRegDay", "bidQlfcRegTime", "bsamtRlsYn",
  "pnprDcsnMthoCd", "totlPnprTnum", "drawPlrlPnprTnum", "scsbdLwlmRat", "pbancKndCd",
  "emrgPbancYn", "lastPbancYn", "alotBgtAmt", "prspPrce", "fcrgPbancCratDnNm",
  "elctSgntVal", "pbancPstgDt", "pbancPstgYn", "fncrId", "fncrNm",
  "pnprEncrYn", "pnprClcYn", "pnprAplcnCrtrCd", "pnprPgmUseYn", "pnprRwrtYn",
  "mindCd", "spcyIntpCd", "lcrtTyCd", "pstmRlsYn", "pstmFlfmtPrcsTyCd",
  "pstmFlfmtNotm", "drawNoRlsYn", "picId", "picNm", "picTlphNo",
  "bidBlffId", "bidBlffNm", "pbancNdcsYn", "samePrceBidAtmtDrawYn", "atcsCd",
  "prpsRqbxNo", "stdCtrtMthdCd", "upCtrtMthdCd", "itemPbancUntyAtchFileNo", "bdngAntcEtpsCnt",
  "scsbdAplcnPlnCd", "pvctSpplEtpsUntyGrpNo", "pvctFbctnEtpsUntyGrpNo", "prspAmt", "vatAmt",
  "bizAmt", "rfpNo", "rfpOrd", "bidPbancPgstCd", "prcrId",
  "kbrdrId", "prcsDt", "scsbdMthdDtlsCrtrNo", "slprRcptBgngDt", "slprRcptBgngDtTime",
  "slprRcptDdlnDt", "slprRcptDdlnDtTime", "onbsPrnmntDt", "onbsPrnmntDtTime", "bidQlfcRegDt",
  "bidQlfcRegDtTime", "prpsRqbxNm", "prcmMthoSeCd", "rbidPrmsYn", "etpmDsgnCrfcNo",
  "elpdtEtpsCtrtDmndYmd", "elpdtNewRctrtSeCd", "elpdtNewRctrtSeNm", "coexStlmTrgtYn", "etpsCtrtDmndNo",
  "etpsCtrtDmndOrd", "etpsUntyGrpNo", "etpsUntyGrpNm", "bzmnRegNo", "pvctNdcsRsnCd",
  "pvctNdcsRsn", "pbancMngDeptOrgnCd", "recordCountPerPage",
] as const;

/**
 * 카탈로그 본문과 구매대상물품을 조회한다. 공고와 페이지를 순서대로 검증해 저장에 필요한 원본을 반환한다.
 * @param key 조회할 공고번호와 정규화한 차수.
 * @param businessCode 분류에서 확인한 내자 또는 일반용역 업무구분.
 * @param submission 카탈로그 상세 화면 제출 식별자.
 * @returns 첫 페이지 상세와 실제 물품을 반환한 후속 페이지 원본.
 * @throws 요청이 실패하거나 공고 식별자, 페이지 또는 품목 순번이 올바르지 않은 경우.
 */
export async function fetchCatalogNotice(key: NoticeKey, businessCode: string, submission: string) {
  // 최초 요청의 원본 제출 맵을 준비하고 각 페이지에서 번호만 변경한다.
  const request = {
    ...Object.fromEntries(catalogEmptyFields.map((field) => [field, ""])),
    bidPbancNo: key.number,
    bidPbancOrd: key.revision,
  };
  // 페이지 간 물품 순번이 반복되면 원본 페이지 이동 실패로 처리한다.
  const itemNumbers = new Set<string>();
  // 기존 카탈로그의 요청, 검증 및 종료 규칙을 공통 순회에 제공한다.
  const pages = await collectPages({
    /**
     * 카탈로그 상세의 해당 페이지를 원본 형식으로 조회한다.
     * @param number 요청할 페이지 번호.
     * @returns 카탈로그 상세 원본.
     * @throws 상세 요청이 실패한 경우.
     */
    fetchPage: (number) => postG2b("/pn/pnp/pnpe/BidPbac/selectCtglBidPbacDtlInfo.do", submission, {
      dlBidPbancM: { ...request, currentPage: number },
    }),
    /**
     * 원본의 물품 필드를 선택한다. 배열 여부는 공고 식별 확인 후 검증한다.
     * @param response 카탈로그 상세 원본.
     * @returns 물품 배열 또는 검증에서 오류로 처리할 빈 배열.
     */
    readRows: (response): Record<string, unknown>[] => Array.isArray(response.dlBidPbancItemL) ? response.dlBidPbancItemL : [],
    /**
     * 동일 공고의 올바른 페이지인지 확인하고 물품 순번 중복을 검사한다.
     * @param current 현재 페이지의 원본 및 물품 배열.
     * @param previous 이전 페이지. 첫 페이지에는 없다.
     * @throws 공고 식별자, 페이지 번호 또는 물품 목록이 올바르지 않은 경우.
     */
    validatePage({ response, rows: items, number: page }, previous) {
      // 후속 페이지에서도 같은 공고의 본문이 반환되어야 한다.
      const detail = response.dlBidPbancM;
      // 원본이 숫자 또는 문자열로 제공해도 같은 차수인지 판단한다.
      const revision = String(detail?.bidPbancOrd);
      // 식별자가 다르거나 제목이 없으면 부분 수집 상태로 기존 공고를 갱신하지 않는다.
      if (detail?.bidPbancNo !== key.number || !/^\d{1,3}$/.test(revision) ||
          revision.padStart(3, "0") !== key.revision || detail.prcmBsneSeCd !== businessCode ||
          typeof detail.bidPbancNm !== "string" || !detail.bidPbancNm.trim()) {
        throw collectionValidationError("요청한 카탈로그 공고의 상세 응답을 받지 못했습니다.", "dlBidPbancM",
          key, { number: detail?.bidPbancNo, revision });
      }
      // 비어 있는 첫 장은 유효하지만 배열 누락이나 예고된 다음 장의 공란은 수집 실패다.
      if (!Array.isArray(response.dlBidPbancItemL) || (previous?.rows.at(-1)?.nextRowYn === "Y" && items.length === 0)) {
        throw collectionValidationError("카탈로그 공고의 구매대상물품 페이지가 누락됐습니다.", "dlBidPbancItemL");
      }
      // 페이지 번호가 제공될 때 원본이 요청한 장을 반환했는지 확인한다.
      const last = items.at(-1);
      if (last?.currentPage != null && Number(last.currentPage) !== page) {
        throw collectionValidationError("카탈로그 공고의 구매대상물품 페이지가 일치하지 않습니다.", "dlBidPbancItemL");
      }
      // 물품 순번은 공고 내에서 고유하며 중복되면 동일 페이지 반복으로 간주한다.
      for (const item of items) {
        // 원본 숫자와 문자열 순번을 같은 방식으로 비교한다.
        const itemNumber = String(item?.bidPbancItemSqno ?? "").trim();
        // 순번을 확인할 수 없는 행은 다음 장과의 중복을 검증할 수 없다.
        if (!itemNumber || itemNumbers.has(itemNumber)) {
          throw collectionValidationError("카탈로그 공고의 구매대상물품 순번이 누락되거나 중복됐습니다.", "dlBidPbancItemL");
        }
        // 이후 행과 페이지에서 동일 물품이 다시 오면 감지할 수 있게 기록한다.
        itemNumbers.add(itemNumber);
      }
    },
    /**
     * 원본 플래그를 우선하고 플래그가 없으면 가득 찬 페이지에서만 다음 페이지를 확인한다.
     * @param page 현재 페이지의 물품 배열.
     * @returns 카탈로그 후속 조회가 필요하면 참.
     */
    hasNextPage({ rows }) {
      // 마지막 행의 원본 플래그에 다음 조회 여부가 담긴다.
      const next = rows.at(-1)?.nextRowYn;
      return next === "Y" || (next !== "N" && rows.length >= catalogItemPageSize);
    },
  });
  // 첫 장의 상세를 보존하고 실제 물품을 반환한 후속 응답만 기존 저장 키에 넣는다.
  const [firstPage, ...following] = pages;
  const additionalPages = following.filter(({ rows }) => rows.length).map(({ response }) => response);
  return additionalPages.length ? { ...firstPage.response, catalogItemPages: additionalPages } : firstPage.response;
}

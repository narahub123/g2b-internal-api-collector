import { openingResultQuery } from "@/entities/opening-result/model/opening-result";
import { formatG2bDisplayDate, formatG2bDisplayNumber } from "@/shared/lib/g2b/g2b-display-format";
import { formatG2bPhone } from "@/shared/lib/g2b-phone";
import type { fields, getRelatedNoticeKeys, record, table } from "./notice-display";

/**
 * 리스 전용 원본을 공고일반부터 입찰진행현황까지 나라장터 순서대로 구성한다.
 * @param payload 상세 본문, 품목 및 진행현황을 포함한 원본 응답.
 * @param builders 공용 필드, 표 및 객체 변환 함수.
 * @param relatedNotices 원본 순서로 확인한 관련공고 목록.
 * @param openingResultPath 조회할 수 있는 개찰결과의 내부 주소를 찾는 함수.
 * @param documents 공용 첨부파일 표시 모델.
 * @returns 조달방식과 업무구분에 맞는 상세 섹션과 표.
 */
export function getLeaseNoticeSections(
  payload: Record<string, unknown>,
  builders: { fields: typeof fields; table: typeof table; record: typeof record },
  relatedNotices: ReturnType<typeof getRelatedNoticeKeys>,
  openingResultPath: (key: { number: string; revision: string }) => string | undefined,
  documents: ReturnType<typeof table>[],
) {
  // 기존 공고 상세와 같은 값 정규화 및 표 구성을 사용한다.
  const { fields, table, record } = builders;
  // 원본 본문에서 자체조달과 중앙조달의 노출 조합을 판별한다.
  const detail = record(payload.dlBidPbancM);
  // 자체조달에만 예가와 자체조달 품목 열을 표시한다.
  const self = detail.prcmMthoSeCd === "조020002";
  // 중앙조달에만 업무별 리스정보와 리스 일반정보를 표시한다.
  const central = detail.prcmMthoSeCd === "조020001";
  // 중앙조달의 외자 리스는 내자 및 일반용역과 다른 리스정보를 표시한다.
  const foreign = detail.prcmBsneSeCd === "11";
  // 원본 전화번호는 공통 포맷으로 표시하고 데이터는 그대로 둔다.
  const phone = typeof detail.pbancPicTlphNo === "string" ? formatG2bPhone(detail.pbancPicTlphNo) : undefined;
  // 원본과 같이 R·T로 시작하는 공고에서만 낙찰방법세부기준을 표시하고 낙찰방법은 응답값을 사용한다.
  const showMethodDetail = /^[RT]/.test(String(detail.bidPbancNo ?? ""));
  // 공고종류와 담당자 표시를 조합하고 단위만 반환한 금리는 화면에서 빈값으로 처리한다.
  const display = {
    ...detail,
    kind: [detail.pbancKndNm, detail.pbancSttsNm && `(${detail.pbancSttsNm})`].filter(Boolean).join(" "),
    contact: [detail.pbancPicNm, phone && `(☎ ${phone})`].filter(Boolean).join(" "),
    laseWncrItrt: detail.laseWncrItrt === "%" ? undefined : detail.laseWncrItrt,
    laseDolrItrt: detail.laseDolrItrt === "%" ? undefined : detail.laseDolrItrt,
    frcpItdcAnRt: detail.frcpItdcAnRt === "%" ? undefined : detail.frcpItdcAnRt,
    liboItrt: detail.liboItrt === "%" ? undefined : detail.liboItrt,
    crtrItrt: detail.crtrItrt === "%" ? undefined : detail.crtrItrt,
    rmngValuCn: typeof detail.rmngValuCn === "string" && detail.rmngValuCn.trim() === "%" ? undefined : detail.rmngValuCn,
  };
  // 품목의 날짜와 원화 금액을 표시용 복사본에서만 원본 그리드 형식으로 변환한다.
  const items = Array.isArray(payload.dlBidPbancItemL) ? payload.dlBidPbancItemL.map((value) => {
    // 공용 표에는 행 객체를 전달하고 누락된 금액은 그대로 빈 셀로 둔다.
    const row = record(value);
    // 원본 그리드의 원화 열은 소수 셋째 자리까지 표시한다.
    const amounts = Object.fromEntries(["itemCtrtFee", "laseCtrtFee", "itemPymtAmt"].map((key) => {
      // 숫자 금액에는 단위를 붙이고 이미 문자열인 표시값은 중복 변환하지 않는다.
      const amount = row[key];
      // 금액 열에 사용할 키와 표시값을 함께 반환한다.
      return [key, typeof amount === "number" ? `${formatG2bDisplayNumber(String(amount), 3)}원` : amount];
    }));
    // 날짜는 원본과 같이 YYYY/MM/DD로 표시하고 다른 열의 원본값도 유지한다.
    return {
      ...row,
      ...amounts,
      dlvgdsTermYmd: typeof row.dlvgdsTermYmd === "string" ? formatG2bDisplayDate(row.dlvgdsTermYmd, "date") : row.dlvgdsTermYmd,
    };
  }) : [];
  // 원본 화면의 섹션 및 열 순서를 사용하고 빈 표는 공통 상세에서 숨긴다.
  return [
    {
      title: "공고일반",
      fields: fields(display, [
        ["kind", "공고종류"], ["pbancPstgDt", "게시일시"],
        ["bidPbancNoOrd", "입찰공고번호"], ["usrDocNoVal", "참조번호"],
        ["bidPbancNm", "공고명"], ["pbancInstUntyGrpNm", "공고기관"], ["dmstUntyGrpNm", "수요기관"],
        ["bidMthdNm", "입찰방식"], ["scsbdMthdNm", "낙찰방법"], ["scsbdMthdDtlsNm", "낙찰방법세부기준", showMethodDetail],
        ["bidCtrtMthdNm", "계약방법"], ["ctrtTyCdNm", "계약구분"], ["dmstcOvrsSeNm", "국제입찰구분"],
        ["rbidPrmsYn", "재입찰여부"], ["bulkBidQlfcCn", "입찰자격"],
      ]),
    },
    {
      title: "입찰집행 및 진행 정보",
      relatedNotices,
      fields: fields(display, [
        ["contact", "공고담당자"], ["bidBlffNm", "집행관"],
        ["slprRcptBgngDt", "입찰개시일시"], ["slprRcptDdlnDt", "입찰마감일시"],
        ["onbsPrnmntDt", "개찰(입찰)일시"], ["onbsPlacNm", "개찰장소"], ["rbidPrmsYn", "재입찰허용여부"],
      ]),
    },
    // 자체조달에는 예가와 적용 금리 및 환율을 표시한다.
    ...(self ? [{ title: "예가", fields: fields(display, [
      ["pnprDcsnMthoNm", "예가방법"], ["laseMtnb", "리스개월수"], ["laseWncrItrt", "기준금리"],
      ["laseDolrItrt", "달러금리"], ["dolrExrt", "US환율"], ["exrtAplcnDt", "환율적용일자"],
    ]) }] : []),
    // 중앙조달의 내자와 일반용역은 같은 비용·보험·종료 조건을 표시한다.
    ...(central && !foreign ? [{ title: "내자리스정보", fields: fields(display, [
      ["crnyCd", "적용통화"], ["acqsPmcs", "취득원가"], ["sumItemPymtAmt", "품대"], ["premGiveMthdCn", "보험료지급방법"],
      ["sumItemCtrtFee", "물품계약수수료"], ["laseAfendDspsCndtCn", "종료후처분조건"],
      ["sumLaseCtrtFee", "리스수수료"], ["feePayMthdDtlCn", "수수료납부방법 내용"],
    ]) }] : []),
    // 외자 리스의 금액과 금리 조건은 원본 화면이 참조하는 키 순서로 표시한다.
    ...(central && foreign ? [{ title: "외자리스정보", fields: fields(display, [
      ["laseChrgCrnySeNm", "리스금액구분"], ["frcpItdcAnRt", "도입부대비 비율"],
      ["wncrAntcAcqsPmcs", "리스금액원화"], ["dolrAntcAcqsPmcs", "리스금액달러"], ["liboItrt", "LIBO_RATE"],
      ["lasePbncSeNm", "공고문 선택"], ["exrtAplcnDt", "환율적용일자"], ["dolrExrt", "US 환율"],
      ["laseAplcnItrtCndtNm", "적용금리조건"], ["laseIntrCndtNm", "리스이자조건"],
      ["lasePremCndtNm", "보험료조건"], ["laseFeePayMthdNm", "수수료납부방법"],
    ]) }] : []),
    // 중앙조달의 업무별 정보 뒤에 기간과 지급 조건을 표시한다.
    ...(central ? [{ title: "리스 일반정보", fields: fields(display, [
      ["laseMtnb", "리스기간"], ["crtrItrt", "기준금리"], ["laseChrgPayeMthdNm", "리스료 지급방법"],
      ["rmngValuCn", "잔존가치"], ["pbancEtcCn", "기타사항"],
    ]) }] : []),
    // 조달방식에 맞는 품목 열을 사용하고 품명이나 수량이 없어도 원본 행을 유지한다.
    table("시설대여(리스)대상물품", central || self ? items : undefined, central ? [
      ["gbCd", "구분"], ["ctrtDmndRcptNo", "계약/납품요구/물품식별번호"], ["dtlsPrnmNm", "세부품명/식별명"],
      ["dmstUntyGrpNm", "수요기관"], ["itemCtrtFee", "물품수수료"], ["laseCtrtFee", "리스수수료"],
      ["itemPymtAmt", "품대"], ["dlvgdsTermYmd", "납품기한"],
    ] : [
      ["dtlsPrnmNo", "세부품명번호"], ["dtlsPrnmNm", "세부품명"], ["prchsDtlItemQty", "수량"],
      ["prchsDtlItemUntVal", "단위"], ["itemDtlSpecCn", "규격 또는 명세"], ["dmstUntyGrpNm", "수요기관"],
      ["dlvgdsTermYmd", "납품기한"],
    ], undefined, undefined, true),
    // 기존 다운로드 표를 품목과 입찰진행현황 사이에 배치한다.
    ...documents.filter(({ title }) => title === "파일첨부"),
    // 개찰 결과가 있는 진행 상태에 기존 상세 이동 경로를 부여한다.
    table("입찰진행현황", payload.dlBidPgstL, [
      ["bidPbancNoOrd", "입찰공고번호"], ["bidPrgrsOrd", "재입찰번호"],
      ["bidPbancNm", "공고명"], ["onbsPrnmntDt", "개찰일시"], ["bidPgstNm", "진행현황"],
    ], (row) => {
      // 기존 개찰 조회가 지원하는 행의 식별값으로 저장된 결과 주소를 확인한다.
      const query = openingResultQuery(row, detail);
      // 결과를 연결할 수 없는 상태는 원본 상태명만 표시한다.
      return query ? openingResultPath(query) : undefined;
    }, "bidPgstNm", true),
  ];
}

// 원본의 날짜와 연락처에 기존 나라장터 표시 형식을 적용한다.
import { formatG2bDisplayDate, formatG2bDisplayDateTime, formatG2bDisplayRate } from "@/shared/lib/g2b/g2b-display-format";
import { formatG2bPhone } from "@/shared/lib/g2b-phone";
// 기존 상세 화면의 공통 필드 및 표 생성 계약을 재사용한다.
import type { fields, getRelatedNoticeKeys, record, table } from "./notice-display";
// 경쟁적대화와 같은 첫 행 병합 구성을 카탈로그 구매대상물품 표에서도 사용한다.
import { dialogueAndCatalogPurchaseItemLayout } from "./notice-table-layout";

// 공통 표시 모델이 만든 연관정보 섹션을 카탈로그 화면에 삽입하는 데 사용한다.
type CatalogRelations = {
  // 기존 상세가 관계 섹션을 식별하는 제목이다.
  title: string;
  // 사전규격과 발주계획 등 기존 변환을 거친 표시 필드다.
  fields: ReturnType<typeof fields>;
  // 공통 상세가 내부 또는 원본 링크를 구성할 관련 공고 키다.
  relatedNotices?: ReturnType<typeof getRelatedNoticeKeys>;
};

/**
 * 분리된 원본 날짜와 시각을 합쳐 입찰 일정에 표시한다.
 * @param day 나라장터가 반환한 일정 날짜.
 * @param time 분 단위 또는 초 단위 일정 시각.
 * @returns 날짜가 있으면 공통 형식의 날짜 또는 일시, 날짜가 없으면 빈 문자열.
 */
function catalogDateTime(day: unknown, time: unknown) {
  // 일정 원본에서 날짜와 시간을 각각 읽는다.
  const date = String(day ?? "").trim();
  const clock = String(time ?? "").trim();
  // 날짜만 있는 경우 시각을 가정하지 않고 원본 날짜를 표시한다.
  if (!clock) return formatG2bDisplayDate(date, "date");
  // 날짜가 있는 일정은 원본 시각을 공통 일시 표기로 조합한다.
  return date ? formatG2bDisplayDateTime(date + clock) : "";
}

/**
 * 카탈로그 원본을 관리자 상세의 공통 섹션과 표로 변환한다.
 * @param payload 공고 본문과 구매대상물품의 페이지별 원본.
 * @param builders 기존 공고 상세 필드와 표의 변환 함수.
 * @param commonTables 기존 기초금액공개와 파일첨부를 재사용할 표 목록.
 * @param relations 공통 노출 조건을 충족한 연관정보 섹션. 대상이 없으면 생략한다.
 * @returns 기존 상세 테이블과 연관정보 위치를 반영한 카탈로그 섹션 목록.
 */
export function getCatalogNoticeSections(
  payload: Record<string, unknown>,
  builders: { fields: typeof fields; table: typeof table; record: typeof record },
  commonTables: ReturnType<typeof table>[],
  relations?: CatalogRelations,
) {
  // 원본 응답을 복사하지 않고 공통 변환기에 전달할 표시값만 만든다.
  const { fields, table, record } = builders;
  // 카탈로그 전용 API가 반환한 공고 본문을 읽는다.
  const detail = record(payload.dlBidPbancM);
  // 카탈로그 중 내자와 일반용역에만 두 행 구조를 적용한다.
  const purchaseItemLayout = detail.prcmBsneSeCd === "01" || detail.prcmBsneSeCd === "03"
    ? dialogueAndCatalogPurchaseItemLayout : undefined;
  // 공고담당자 연락처는 이름과 전화번호가 있는 부분만 조합한다.
  const phone = typeof detail.picTlphNo === "string" && detail.picTlphNo.trim()
    ? formatG2bPhone(detail.picTlphNo) : "";
  // 원본에 낙찰하한율이 있을 때만 백분율 단위를 붙인다.
  const rate = String(detail.scsbdLwlmRat ?? "").trim();
  // 원본 공고번호와 차수는 한 행에 표시하고 분리된 일정은 일시로 조합한다.
  const display = {
    ...detail,
    noticeNumber: [detail.bidPbancNo, detail.bidPbancOrd].filter(Boolean).join("-"),
    start: catalogDateTime(detail.slprRcptBgngDt, detail.slprRcptBgngDtTime),
    deadline: catalogDateTime(detail.slprRcptDdlnDt, detail.slprRcptDdlnDtTime),
    opening: catalogDateTime(detail.onbsPrnmntDt, detail.onbsPrnmntDtTime),
    qualificationDeadline: catalogDateTime(detail.bidQlfcRegDt, detail.bidQlfcRegDtTime),
    contact: [detail.picNm, phone && `(☎ ${phone})`].filter(Boolean).join(" "),
    rate: rate ? `${formatG2bDisplayRate(rate)}%` : "",
  };
  // 첫 응답과 후속 물품 원본은 수집 순서대로 공통 테이블에 전달한다.
  const pages = Array.isArray(payload.catalogItemPages) ? [payload, ...payload.catalogItemPages] : [payload];
  // 페이지 원본에서는 물품 배열만 꺼내고 표시용 조합을 별도로 만든다.
  const items = pages.flatMap((page) => {
    // 이 페이지의 구매대상물품 배열을 읽는다.
    const rows = record(page).dlBidPbancItemL;
    // 저장된 원본에 배열이 없는 경우 표시할 물품이 없다.
    if (!Array.isArray(rows)) return [];
    // 나라장터가 표시하는 납품 날짜와 일수를 같은 열에 배치한다.
    return rows.map((value) => {
      // 개별 물품에서 납품기한의 두 원본 값을 읽는다.
      const row = record(value);
      // 날짜만 공통 일자 형식으로 변환한다.
      const date = formatG2bDisplayDate(String(row.dlvgdsTermYmd ?? ""), "date");
      // 원본 표와 같이 일수를 같은 셀에서 읽을 수 있도록 문자열로 준비한다.
      const days = String(row.dlvgdsTermNody ?? "").trim();
      // 원본 행의 값을 유지하고 표시할 납품기한만 추가한다.
      return { ...row, deliveryTerm: [date, days].filter(Boolean).join(" ") };
    });
  });
  // 원본 섹션 순서를 적용하며 기초금액과 파일첨부 표는 기존 동작을 그대로 호출한다.
  return [
    {
      title: "공고일반",
      fields: fields(display, [
        ["prpsRqbxNo", "제안요청번호"], ["prpsRqbxNm", "제안요청명"],
        ["noticeNumber", "입찰공고번호"], ["pbancSttsNm", "공고정보"],
        ["usrDocNoVal", "참조번호"], ["pbancInstUntyGrpNm", "공고기관"],
        ["dmstUntyGrpNm", "수요기관"], ["bidPbancNm", "공고명"], ["rate", "낙찰하한율"],
      ]),
    },
    {
      title: "입찰집행",
      fields: fields(display, [
        ["start", "입찰서 접수 개시 일시"], ["deadline", "입찰서 접수 마감 일시"],
        ["opening", "개찰(입찰) 일시"], ["onbsPlacNm", "입찰장소"],
        ["qualificationDeadline", "입찰참가자격 등록 마감 일시"],
      ]),
    },
    {
      title: "예가",
      fields: fields(display, [
        ["totlPnprTnum", "총예비가격갯수"], ["drawPlrlPnprTnum", "추첨예비가격갯수"],
        ["fncrNm", "재무관"], ["alotBgtAmt", "배정예산"], ["prspPrce", "추정가격"],
        ["vatAmt", "부가가치세금액"], ["bizAmt", "사업금액"],
      ]),
    },
    // 기존 상세 조회 버튼과 상세 영역을 표시하는 기초금액 표를 재사용한다.
    ...commonTables.filter(({ title }) => title === "기초금액공개"),
    {
      title: "기관담당자정보",
      fields: fields(display, [
        ["pbancInstUntyGrpNm", "공고기관"], ["contact", "공고담당자"], ["bidBlffNm", "집행관"],
      ]),
    },
    // 기존 공고처럼 구매대상물품 앞에 공통 연관정보를 표시한다.
    ...(relations ? [relations] : []),
    {
      // 원본 열 순서를 유지하고 대상 업무의 수량에만 정수 형식을 적용한다.
      ...table("구매대상물품", items, [
        ["dmstUntyGrpNm", "수요기관"], ["dtlsPrnmNm", "세부품명"], ["dlvgdsPlacNm", "납품장소"],
        ["prchsDtlItemQty", "수량", purchaseItemLayout ? "integer" : undefined],
        ["prchsDtlItemUntVal", "단위"], ["prchsDtlItemUprc", "추정단가(원)"],
        ["dtlsPrnmNo", "세부품명번호/물품식별번호"], ["itemDtlSpecCn", "규격"],
        ["deliveryTerm", "납품기한(일수)"], ["devyCndtNm", "인도조건"],
      ], undefined, undefined, true, Boolean(purchaseItemLayout)),
      // 두 행 구조를 지정한 표의 빈 열도 원본 위치에 유지한다.
      layout: purchaseItemLayout,
    },
    // 원본 화면의 마지막에 있는 파일첨부를 기존 다운로드 표로 표시한다.
    ...commonTables.filter(({ title }) => title === "파일첨부"),
  ];
}

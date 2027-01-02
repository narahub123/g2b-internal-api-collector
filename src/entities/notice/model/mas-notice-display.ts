import { formatG2bPhone } from "@/shared/lib/g2b-phone";
import { formatG2bDisplayText } from "@/shared/lib/g2b/g2b-display-format";
import type { fields, record, table } from "./notice-display";

// 원본 품목 그리드의 공통 공개 열 순서다.
const itemColumns = [
  ["itemClsfNo", "물품분류번호"], ["itemNm", "물품분류명"], ["dtlsPrnmNm", "세부품명"],
  ["prchsDtlItemQty", "구매예상수량", "integer"], ["prchsDtlItemUntVal", "단위"],
  ["devyCndtNm", "인도조건"], ["dlvgdsTermNody", "납품일수"],
  ["bidPrqfNm", "입찰참가자격"], ["bfQlfcSrngNm", "평가구분"],
] as const;

/**
 * 구형 MAS 공고에서 원본 화면이 채우는 협상 및 신청 안내를 재현한다.
 * @param detail 구형 공고 여부와 레미콘·아스콘 유형을 포함하는 본문.
 * @returns 본문에 덧씌울 표시용 안내 항목.
 */
function masDisplayGuidance(detail: Record<string, unknown>) {
  // 신규 본문은 저장한 안내를 사용하며 레미콘·아스콘 협상성립 문구만 보완한다.
  const concrete = detail.rmcnAscnYn === "Y";
  // 원본 화면에서 계약 유형에 따라 이어 붙이는 공통 설명이다.
  const concreteTerms = "(레미콘·아스콘 계약의 경우 「레미콘·아스콘 다수공급자계약 업무처리규정」에 의함)";
  // 신규 본문의 응답 내용은 표시 단계에서만 조합한다.
  // 신규 본문의 협상성립 강조 문구 앞에 원본 화면과 동일한 줄바꿈을 적용한다.
  const ngtnVldt = typeof detail.ngtnVldt === "string"
    ? detail.ngtnVldt.replace(/ +(&lt;font color="red"&gt;)/i, "&lt;br/&gt;$1")
    : detail.ngtnVldt;

  // 신규 본문은 저장된 안내를 사용하며 레미콘·아스콘 협상성립 문구만 보완한다.
  if (detail.oldDataYn !== "Y") return concrete
    ? { ngtnVldt: [ngtnVldt, concreteTerms].filter(Boolean).join("&lt;br/&gt;") }
    : { ngtnVldt };
  // 구형 공고는 레미콘, 아스콘과 그 외 물품을 원본 서류 제출처로 안내한다.
  const shoppingCenter = [
    "· 수신인 : 나라장터 쇼핑몰지원센터",
    "· 주소 : 서울특별시 서초구 반포대로 217 서울지방조달청 본관 4층 나라장터 쇼핑몰지원센터 (우편번호: 06578)",
    '· 전화 : 나라장터 쇼핑몰 공지사항 "품목별 담당자 알림"을 참조하여 주시기 바랍니다.',
  ];
  // 두 유형이 모두 표시된 경우에는 원본과 같이 레미콘의 제출처가 우선한다.
  const application = concrete && detail.rmcnYn === "Y" ? [
    "· 수신인 : 정부조달지원센터",
    "· 주소 : 서울특별시 강남구 영동대로 644(삼성동 원일빌딩 4F) (우편번호 : 06078)",
    "· 전화 : 02-540-1891", "· FAX : 02-544-4355",
  ] : concrete && detail.ascnYn === "Y" ? [
    "· 수신인 : 정부조달지원센터",
    "· 주소 : 서울특별시 서초구 서초중앙로 63 리더스빌딩 8층 (우편번호 : 06651)",
    "· 전화 : 02-583-5241~3", "· FAX : 02-583-5244",
  ] : concrete && (detail.rmcnYn || detail.ascnYn) ? [] : shoppingCenter;
  // 표시용 텍스트를 구성해 수집한 원본의 안내 필드를 보존한다.
  return {
    ngtnMtho: "적격성 평가를 통과한 적격자와 직접 또는 전자 가격협상에 의함",
    ngtnVldt: [
      "「다수공급자계약 업무처리규정」제15조에 의함",
      '<font color="red">(카탈로그 계약의 경우 「카탈로그 상품 다수공급자계약 업무처리규정」에 의함)</font>',
      concrete && concreteTerms,
    ].filter(Boolean).join("<br/>"),
    ntceMatr: [
      `다수공급자계약을 체결한 업체가 우대가격 유지의무${concrete ? "(레미콘·아스콘 제외)" : ""}를 위반한 경우에는 아래와 같이`,
      '<font color="blue">해당 세부품명에 대하여 거래정지 및 차기계약배제(3차이상 적발) 대상이 됨 (‘23.7.1.시행)</font>',
      "■ 1차 적발: 1월 거래정지, 2차 적발: 3월 거래정지, 3차 이상 적발: 6월 거래정지, 차기계약 배제 등",
    ].join("<br/>"),
    prcpAplyMthd: application.length ? ["서류제출 :", ...application].join("<br/>") : undefined,
  };
}

/**
 * 공고 본문, 두 첨부 위치와 신청 안내를 원본 순서대로 구성한다.
 * @param detail 공통 상세 맵에 연결된 MAS 본문.
 * @param helpers 기존 상세의 필드·테이블 빌더.
 * @returns 공통 상세에서 표시할 섹션 목록.
 */
export function getMasNoticeSections(
  detail: Record<string, unknown>,
  helpers: { fields: typeof fields; table: typeof table },
) {
  // 원본의 담당자 복합 표시와 제출 마감 일시를 표시 단계에서 조합한다.
  const phone = typeof detail.tlphNo === "string" ? formatG2bPhone(detail.tlphNo) : undefined;
  // 원본처럼 제출 마감 날짜와 시간을 각각 독립적으로 표시한다.
  const date = String(detail.elgtEvlDataSbmsnTermDt ?? "").trim();
  const time = String(detail.elgtEvlDataSbmsnTermTime ?? "").trim();

  const formattedDate = formatG2bDisplayText(date, "date");
  const formattedTime = time.replace(/^(\d{2})(\d{2})$/, "$1:$2");

  const deadline = [formattedDate, formattedTime].filter(Boolean).join(" ");
  // 본문과 신청안내가 공유하는 표시용 값이며 수집 원본은 보존한다.
  const display = {
    ...detail,
    ...masDisplayGuidance(detail),
    contact: [detail.pbancPicNm, phone && `(☎ ${phone})`].filter(Boolean).join(" "),
    deadline,
    // 원본 신청안내의 고정 접미사는 날짜·시간 존재 여부와 관계없이 표시한다.
    applicationDeadline: [deadline, "까지"].filter(Boolean).join(" "),
  };
  // 첨부와 품목 영역은 같은 위치에서 각각 공용 첨부 표와 탭으로 렌더링한다.
  return [
    { title: "구매공고", fields: helpers.fields(display, [
      ["bidPbancNoOrd", "공고번호"], ["pbancSttsNm", "공고정보"],
      ["pbancKndNm", "공고종류"], ["bidMthd", "계약방법"], ["prcmBsneSeNm", "용역물품여부"],
      ["bidPbancNm", "공고명"], ["contact", "담당자"], ["pbancPstgDt", "공고게시일시"],
      ["deadline", "1차 제출서류 마감일시"], ["pbancEndDate", "공고종료일시"],
      ["ngtnMtho", "협상방식"], ["ngtnVldt", "협상성립"], ["bulkBidQlfcCn", "협상참가자격"], ["ntceMatr", "알림사항"],
    ]) },
    helpers.table("규격서", undefined, []),
    helpers.table("공고서", undefined, []),
    { title: "신청안내", fields: helpers.fields(display, [
      ["prcpAplyMthd", "적격성평가(사전자격심사) 서류 제출방법"], ["applicationDeadline", "1차 제출서류 마감일시"],
    ]) },
    helpers.table("신청대상물품", undefined, []),
  ];
}

/**
 * 저장된 낙찰방법으로 첫 탭의 이름을 정하고, 심사 구분별 현재 품목 응답으로 표와 탭 가용성을 구성한다.
 * @param payload 상세 본문과 MAS·MSC 품목 원본을 포함하는 공고 데이터.
 * @param helpers 원본 맵과 표에 사용하는 공통 변환 함수.
 * @returns 원본 탭 순서와 각 탭에서 표시할 품목 표.
 */
export function getMasItemTables(payload: Record<string, unknown>, helpers: { record: typeof record; table: typeof table }) {
  // 저장된 상세 본문에서 카탈로그계약 코드가 확인되면 첫 탭과 표 제목에 카탈로그를 사용한다.
  const firstTab = helpers.record(payload.dmItemMap).scsbdMthdCd === "낙030031" ? "카탈로그" : "MAS";
  // 첫 탭의 가용성에는 첫 심사 구분의 현재 품목 배열만 사용한다.
  const masItems = helpers.record(payload.masItems).dlPbancItemL;
  // MSC 탭의 가용성에는 두 번째 심사 구분의 현재 품목 배열만 사용한다.
  const mscItems = helpers.record(payload.mscItems).dlPbancItemL;
  // 요청별 결과를 그대로 대응시키고 응답이 같아도 서로의 행에 영향을 주지 않는다.
  return [
    // 첫 표에는 낙찰방법에 맞는 이름과 해당 심사 구분에서 받은 행을 표시한다.
    { tab: firstTab, enabled: Array.isArray(masItems) && masItems.length > 0, data: helpers.table(`${firstTab} 신청대상물품`,
      masItems, [...itemColumns, ["ctrtNo", "계약번호"]]) },
    { tab: "MSC", enabled: Array.isArray(mscItems) && mscItems.length > 0, data: helpers.table("MSC 신청대상물품",
      mscItems, [...itemColumns, ["mscEtpsRegDmndPgstNm", "업체등록요청상태"], ["ctrtNo", "계약번호"]]) },
  ];
}

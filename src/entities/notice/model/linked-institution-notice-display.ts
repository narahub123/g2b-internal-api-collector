import { formatG2bDisplayText, type G2bDisplayFormat } from "@/shared/lib/g2b/g2b-display-format";

// 원본 화면에서 각 항목을 표시하는 데 필요한 응답 키, 라벨 및 변환 형식이다.
type DisplayField = readonly [key: string, label: string, format?: G2bDisplayFormat];

/**
 * 원본의 외부 링크 값을 브라우저에서 열 수 있는 HTTP(S) 주소로 변환한다.
 * @param value 원본의 기관, 공고서 또는 영문 요약 주소.
 * @returns 유효한 공개 웹 주소. 빈값과 지원하지 않는 스킴은 undefined.
 */
function publicUrl(value: unknown) {
  // 원본이 허용하는 스킴 없는 도메인에도 HTTP를 붙인다.
  const text = typeof value === "string" ? value.trim() : "";
  // 스킴이 없는 경우 도메인 형태일 때만 웹 주소로 처리한다.
  if (!text || (!/^https?:\/\//i.test(text) && !/^[\w-]+(?:\.[\w-]+)+(?:[/:?#]|$)/.test(text))) return;
  try {
    // 명시적인 HTTP(S) 주소를 우선하고 사용자 정보가 포함된 주소는 노출하지 않는다.
    const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    if (!url.username && !url.password) return url.href;
  } catch {
    // 올바르지 않은 주소에서는 클릭 동작 없이 원본 표시값만 유지한다.
    return undefined;
  }
}

/**
 * 연계기관 상세를 원본 필드 순서와 업무별 노출 조건으로 변환하고, 참가가능지역은 값이 있을 때 표시한다.
 * @param detail 연계기관 API가 반환한 원본 공고 맵.
 * @param displayValue 공용 공고 표시값 변환기.
 * @returns 공고일반, 입찰진행, 관련금액, 첨부파일 섹션.
 */
export function getLinkedInstitutionNoticeSections(
  detail: Record<string, unknown>,
  displayValue: (value: unknown) => string | undefined,
) {
  // 원본은 업무구분별로 공동수급, 공사 및 영문 요약을 다르게 표시한다.
  const business = String(detail.prcmBsneSeCd);
  const construction = business === "07";
  const jointBid = ["01", "03", "05", "07"].includes(business);
  const siteExplanation = ["03", "05", "07"].includes(business);
  const bidSummary = ["02", "04", "11", "13"].includes(business);
  // 링크는 원본과 같은 출처 우선순위에서 첫 유효한 HTTP(S) 주소를 사용한다.
  const institution = publicUrl(detail.linkInstPbancLnkUrl);
  const announcement = publicUrl(detail.linkInstPbncUrl) ?? institution;
  const summary = publicUrl(detail.engPbncUrl);

  // 원본의 세 지역 필드를 순번대로 읽고 값이 있는 지역만 대괄호로 감싸 연결한다.
  const participatingRegions = [detail.odn1LmtLgdngNm, detail.odn2LmtLgdngNm, detail.odn3LmtLgdngNm]
    .map(
      /**
       * 각 순번의 지역을 독립적으로 변환해 표시 문자열을 구성한다.
       * @param value 해당 순번의 원본 지역명.
       * @returns 대괄호로 감싼 지역명 또는 연결 시 생략할 빈 문자열.
       */
      function formatRegion(value) {
        // 공용 표시값 변환 후 지역명 앞뒤의 공백을 제거한다.
        const region = displayValue(value)?.trim();
        // 빈 순번은 대괄호를 남기지 않고 연결에서 생략한다.
        return region ? `[${region}]` : "";
      },
    )
    .join("");

  /**
   * 원본 화면의 정적 라벨과 표시값을 유지하고 필요한 형식을 적용한다.
   * @param definitions 섹션에서 사용할 필드 목록과 표시 순서.
   * @returns 비어 있는 고정 필드를 포함한 렌더러 입력.
   */
  function fixedFields(definitions: readonly DisplayField[]) {
    // 빈값은 라벨을 남기고 금액 단위를 생략한다.
    return definitions.map(([key, label, format]) => {
      // 값이 있으면 기존 표시 형식을 적용하고 관련금액에만 원 단위를 붙인다.
      const value = displayValue(detail[key]);
      return { label, value: value === undefined ? "" :
        format === "integer" ? `${formatG2bDisplayText(value, format)} 원` : formatG2bDisplayText(value, format) };
    });
  }

  // 공고기관과 공고서는 원본 라벨 위치에 링크를 제공한다.
  return [
    { title: "공고일반", fields: [
      ...fixedFields([
        ["pbancKndNm", "공고종류"], ["pbancPstgDt", "공고일시", "dateTime"],
        ["bidPbancUntyNoOrd", "입찰공고번호-차수"], ["ldocNoVal", "참조번호"], ["bidPbancNm", "공고명"],
      ]),
      { label: "공고기관", value: displayValue(detail.oderInstUntyGrpNm) ?? "", href: institution },
      ...fixedFields([
        ["dmstNm", "수요기관"], ["bidCtrtMthdNm", "계약방법"], ["dmstcOvrsSeNm", "국제입찰구분"],
        ["bidMthdNm", "입찰방법"], ["scsbdMthdNm", "낙찰방법"],
      ]),
      ...(siteExplanation ? fixedFields([["cntstNm", "공사현장"]]) : []),
      ...(construction ? fixedFields([["wholIntpNm", "공종"]]) : []),
      // 공고서를 새 탭에서 열어 사용자가 연계기관 공고 상세에 그대로 머물 수 있게 한다.
      { label: "공고서", value: displayValue(detail.linkInstPbncUrl) ?? announcement ?? "", href: announcement, openInNewTab: true },
      ...fixedFields([["rbidPrmsYnNm", "재입찰"], ["crdrNm", "채권자명"]]),
      ...(bidSummary ? [{ label: "Bid Summary", value: displayValue(detail.engPbncUrl) ?? "", href: summary }] : []),
    ] },
    { title: "입찰진행", fields: [
      ...fixedFields([
        ["slprRcptBgngDt", "입찰서접수 개시일시", "dateTime"], ["slprRcptDdlnDt", "입찰서접수 마감일시", "dateTime"],
        ["onbsPrnmntDt", "개찰일시", "dateTime"], ["bidPrqfRegDdlnDt", "입찰참가자격 등록마감일시", "dateTime"],
        ...(jointBid ? [
          ["jintSyddCmnMthoNm", "공동수급협정서 구성방식"], ["jsagrSbmsnDdlnDt", "공동수급협정서 마감일시", "dateTime"],
        ] as const : []),
        ...(siteExplanation ? [
          ["fildDscrPlacNm", "현장(과업)설명장소"], ["fildDscrDt", "현장(과업)설명일시", "dateTime"],
        ] as const : []),
        ["onbsPlacNm", "개찰장소"],
      ]),
      // 업무구분과 관계없이 표시할 지역명이 있으면 개찰장소 다음에 행을 추가한다.
      ...(participatingRegions ? [{ label: "참가가능지역", value: participatingRegions }] : []),
      ...fixedFields([["bidQlfcCn", "입찰자격"], ["rmrkCn", "비고"]]),
    ] },
    { title: "관련금액", fields: fixedFields([
      ["bgtAmt", construction ? "공사예정금액" : "배정예산", "integer"], ["bidPrspPrce", "추정가격", "integer"],
      ...(construction ? [
        ["concstGvspAmt", "관급금액(도급자)", "integer"], ["govcstGvspAmt", "관급금액(관급자)", "integer"],
      ] as const : []),
      ["vatAmt", "부가가치세", "integer"], ["bidEtcAmt", "기타금액", "integer"],
    ]) },
    // 기존 공용 첨부 렌더러가 원본의 첨부파일 섹션을 구성하도록 표 형태를 전달한다.
    { title: "첨부파일", columns: [], rows: [] },
  ];
}

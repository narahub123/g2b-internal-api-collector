import { openingResultQuery } from "@/entities/opening-result/model/opening-result";
import { formatG2bPhone } from "@/shared/lib/g2b-phone";
import type { fields, getRelatedNoticeKeys, record, table } from "./notice-display";

// 전용 화면의 값은 응답을 변경하지 않고 표시 단계에서만 조합한다.
type Source = Record<string, unknown>;

/**
 * 원본 표가 행 위치로 표시하는 순번을 추가한다.
 * @param source 전용 응답의 표 데이터.
 * @param asRecord 공통 응답 행 변환기.
 * @returns 순번이 있는 표시용 행 목록.
 */
function numbered(source: unknown, asRecord: typeof record) {
  // 순번은 원본 배열 순서를 따르며 배열이 없는 응답에는 빈 표를 반환한다.
  return Array.isArray(source) ? source.map((row, index) => ({ ...asRecord(row), no: index + 1 })) : [];
}

/**
 * 물품 외자 상세를 원본 화면 순서에 맞춰 구성한다.
 * 조달방식과 계약 조건을 먼저 판별하고 공고 정보, 구매 물품, 평가 및 진행 정보를 조합한다.
 * @param payload 물품 외자 전용 API 원본.
 * @param builders 공용 필드·표 구성 함수.
 * @param relatedNotices 공고일반 끝에 표시하는 관련공고 목록.
 * @param openingResultPath 개찰 결과 상세 주소를 조회하는 함수.
 * @param documents 이미 구성한 공개 첨부와 제안요청 표.
 * @returns 표시값이 있는 전용 상세 섹션.
 */
export function getForeignGoodsNoticeSections(
  payload: Source,
  builders: { fields: typeof fields; table: typeof table; record: typeof record },
  relatedNotices: ReturnType<typeof getRelatedNoticeKeys>,
  openingResultPath: (key: { number: string; revision: string }) => string | undefined,
  documents: ReturnType<typeof table>[],
) {
  // 공용 포맷과 표 렌더링에 맞는 표시 모델을 만든다.
  const { fields, table, record } = builders;
  // 응답의 공고 맵에서 조달방식과 낙찰방법을 판별한다.
  const detail = record(payload.dlBidPbancM);
  const self = detail.prcmMthoSeCd === "조020002";
  const central = detail.prcmMthoSeCd === "조020001";
  const negotiation = detail.scsbdMthdCd === "낙030005";
  const twoStage = detail.scsbdMthdCd === "낙030002" || detail.scsbdMthdCd === "낙030003";
  // 담당자 전화번호는 저장 원본을 그대로 두고 나라장터 형식으로 변환한다.
  const phone = typeof detail.pbancPicTlphNo === "string" ? formatG2bPhone(detail.pbancPicTlphNo) : undefined;
  // 화면에서 조합하는 공고 상태와 담당자 정보 및 평가 여부를 계산한다.
  const display = {
    ...detail,
    kind: [detail.pbancKndNm, detail.pbancSttsNm && `(${detail.pbancSttsNm})`].filter(Boolean).join(" "),
    title: [detail.bidPbancNm, detail.emrgPbancYn === "Y" && "(긴급공고)",
      detail.lastPbancYn === "N" && "(최종 공고가 아닙니다.)"].filter(Boolean).join(" "),
    contact: [detail.pbancPicNm, phone && `(☎ ${phone})`].filter(Boolean).join(" "),
    blind: detail.blndEvlAplcnYn === "Y" ? "예" : detail.blndEvlAplcnYn === "N" ? "아니오" : "공고서참조",
  };
  // 원본은 조달방식별 번호 칸을 고정 표시하므로 값이 비어 있어도 해당 라벨을 남긴다.
  const reference = self
    ? fields(detail, [["usrDocNoVal", "참조번호"]])[0] ?? { label: "참조번호", value: "" }
    : fields(detail, [["ctrtDmndRcptNoOrd", "구매요청번호"]])[0] ?? { label: "구매요청번호", value: "" };
  // 평가 섹션은 공통 정보를 먼저 표시하고 낙찰방법에 맞는 평가 기준을 붙인다.
  const evaluation = fields(display, [
    ["evlMaagSeNm", "평가기관"], ["evlSysUtztnYnNm", "평가시스템이용여부"],
    ["evlPlacNm", "제안서평가장소"], ["blind", "블라인드평가적용여부", negotiation && !self],
    ["techAbltEvlRt", "기술능력평가비율(%)", negotiation],
    ["bidPrceEvlRt", "입찰가격평가비율(%)", negotiation],
    ["stbltCrtrScr", "적합기준점수", twoStage], ["rfpSbmsnDocTyNm", "제안서필수제출서류설정"],
  ]);
  // 섹션과 표 열의 순서는 MainFrcpBidAnncMngV의 한국어 화면을 따른다.
  const sections = [
    {
      title: "공고일반", relatedNotices,
      fields: [
        ...fields(display, [["kind", "공고종류"], ["pbancPstgDt", "게시일시"], ["bidPbancNoOrd", "입찰공고번호"]]),
        reference,
        ...fields(display, [
          ["title", "공고명"], ["pbancInstUntyGrpNm", "공고기관"], ["dmstUntyGrpNm", "수요기관"],
          ["stdCtrtMthdNm", "계약방법"], ["ctrtTyCdNm", "계약구분"],
          ["oderPlanUntyNo", "발주계획번호"], ["bidMthdNm", "입찰방식"],
          ["specRlsDt", "규격공개일자"], ["bfSpecRegNo", "사전규격등록번호"],
          ["scsbdMthdNm", "낙찰방법"], ["scsbdMthdDtlsNm", "낙찰방법세부기준", /^[RT]/.test(String(detail.bidPbancNo))],
          ["rbidPrmsYn", "재입찰여부"],
        ]),
      ],
    },
    {
      title: "입찰집행 및 진행 정보",
      fields: fields(display, [
        ["contact", "공고담당자"], ["bidBlffNm", "집행관"], ["rschDvlpItemYn", "연구개발물품여부"],
        ["bidDepoPayYn", "입찰서보증금 면제여부"],
      ]),
    },
    // 중앙조달 화면의 부속서류 안내는 응답값이 아닌 고정 문구로 표시한다.
    ...(central ? [{
      title: "입찰부속서류 제출",
      fields: [
        { label: "필수 서류 제출(미제출시 무효 입찰)", value: "입찰품목의 상세규격서(Specification)" },
        { label: "부속 제출 서류", value: [
          "세부견적서", "제조사증명서(해당될 경우)", "A/S계획서(해당될 경우)",
          "입찰규격 증빙자료(입찰규격 제원이 표시된 카탈로그 등) 또는 기타요구서",
          "공급자증명서(Supplier's Certificate)",
        ].join("\n") },
      ],
    }] : []),
    table("구매 대상물품", numbered(payload.dlBidPbancItemL, record), [
      ["no", "No"], ["bidClsfNo", "분류"], ["hskCd", "HSK번호"], ["dtlsPrnmNo", "세부품명번호"],
      ["dtlsPrnmNm", "세부품명"], ["prchsDtlItemQty", "수량"], ["frcpItemUntVal", "단위"],
      ["alotAmt", "배정금액"], ["crnyCd", "통화국코드"],
    ]),
    // 협상계약에서만 공개 제안요청 문서를 본문에 배치한다.
    ...documents.filter(({ title }) => negotiation && title === "제안요청정보"),
    ...(negotiation || twoStage ? [{ title: negotiation ? "협상에의한 계약" : "규격가격동시/2단계경쟁", fields: evaluation }] : []),
    // 공고 첨부는 평가 정보 뒤와 지명업체 표 사이에 배치한다.
    ...documents.filter(({ title }) => title === "파일첨부"),
    table("지명업체", detail.stdCtrtMthdCd === "계030002" ? payload.dmEtpsGrpList : undefined, [
      ["no", "NO"], ["bzmnRegNo", "사업자등록번호"], ["etpsUntyGrpNm", "업체명"], ["rprsvNm", "대표자명"],
    ]),
    table("입찰진행정보", numbered(payload.dlBidPgstL, record), [
      ["no", "No"], ["subject", "진행명"], ["prgNm", "진행방법"], ["startDt", "시작일시"],
      ["endDt", "종료일시"], ["placNm", "장소"],
    ]),
    table("입찰진행현황", numbered(payload.dlBidBasePgstL, record), [
      ["no", "순번"], ["bidPbancNoOrd", "입찰공고번호"], ["bidPrgrsOrd", "재입찰번호"],
      ["bidPbancNm", "공고명"], ["onbsPrnmntDt", "개찰일시"], ["bidPgstNm", "진행현황"],
    ], (row) => {
      // 개찰 결과가 있는 진행 상태에만 기존 상세 이동 경로를 제공한다.
      const query = openingResultQuery(row, detail);
      return query ? openingResultPath(query) : undefined;
    }, "bidPgstNm"),
  ];
  // 값이 있는 필드·관련공고 또는 표 행을 본문에 표시한다.
  return sections.filter((section) => "fields" in section
    ? section.fields.length || ("relatedNotices" in section && section.relatedNotices?.length)
    : section.rows.length);
}

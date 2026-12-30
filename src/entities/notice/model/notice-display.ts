import { proposalEvaluationVisibility, proposalRfp, usesGeneralProposalDisplay } from "./proposal-evaluation";
import { openingResultQuery } from "@/entities/opening-result/model/opening-result";
import { noticeBaseAmountRows } from "./base-amount";
import { getCatalogNoticeSections } from "./catalog-notice-display";
// 구매대상물품 섹션에만 원본 그리드의 병합 구성을 지정한다.
import { dialogueAndCatalogPurchaseItemLayout, internalPurchaseItemLayout, regularPurchaseItemLayout } from "./notice-table-layout";
import { agreementNoticeText, getAllowedIndustriesGuidance, inlineRestrictionFields, licenseSharesGuidance, type NoticeGuidanceLine } from "./notice-inline-display";
import type { Notice } from "./types";
import { constructionSectionOrder, getConstructionNoticeSections } from "./construction-notice-display";
import { getTechnicalServiceSections, technicalServiceSectionOrder } from "./technical-service-notice-display";
import { etcNoticeDetail, noticeAttachmentGroup, noticeDetail, privateNoticeResult } from "./notice-detail";
import { getForeignGoodsNoticeSections } from "./foreign-goods-notice-display";
import { getLeaseNoticeSections } from "./lease-notice-display";
import { getMasNoticeSections } from "./mas-notice-display";
import { getReserveNoticeSections } from "./reserve-notice-display";
import { getLinkedInstitutionNoticeSections } from "./linked-institution-notice-display";
import { attachmentGroup, publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { getNoticeOrderPlanNumber } from "@/entities/order-plan/model/order-plan";
import { getNoticePriorSpecNumber } from "@/entities/prior-spec/model/prior-spec";
import { getNoticeAttachmentKindName } from "@/shared/model/g2b/attachment-kind-codes";
// 제안요청 문서의 기존 표시 순서를 첨부 설정과 공유한다.
import { proposalKinds } from "@/shared/model/g2b/proposal-attachment-kinds";
import { formatAttachmentFileSize } from "@/shared/model/g2b/attachment-file-size";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import type { NumberWithRevision } from "@/shared/lib/g2b/revision-route";
import { formatG2bDisplayNumber, formatG2bDisplayText, type G2bDisplayFormat, } from "@/shared/lib/g2b/g2b-display-format";

type RecordValue = Record<string, unknown>;
/** 원본 필드와 제목, 해당 열 전용 표시 형식을 연결하는 표 열 정의다. */
type Column = readonly [
  /** 행 원본에서 값을 읽을 필드 이름이다. */
  key: string,
  /** 표 머리글에 표시할 이름이다. */
  label: string,
  /** 해당 열에만 적용할 형식이다. 생략하면 필드의 기존 기본 형식을 따른다. */
  format?: G2bDisplayFormat,
];
type Field = readonly [key: string, label?: string, visible?: boolean, accordionTitle?: string];

// 연관정보는 일반 필드 외에 관련공고와 계약 목록도 표시하므로 섹션 이름을 공유한다.
export const relatedNoticeSectionTitle = "연관정보";

/**
 * 새 연관정보를 적용할 상세 원본을 판별한다.
 * @param payload 전용 응답 또는 과거 일반 응답을 저장한 공고 원본.
 * @param documents 수집 시 판별한 전용 상세 유형.
 * @returns 공통 배치 대상 유형. 기존 상세 경로는 undefined.
 */
export function movedNoticeRelationType(payload: RecordValue, documents: Notice["documents"]) {
  // 민간과 연계기관은 전용 응답 맵으로 상세 화면을 구성한다.
  if (privateNoticeResult(payload)) return "private";
  if (etcNoticeDetail(payload)) return documents?.linkedInstitution ? "linked" : undefined;
  // 전용 원본이 없는 과거 공고와 MAS는 기존 상세 분기를 유지한다.
  if (payload.dlBidPbancM === undefined || documents?.mas) return undefined;
  // 상세 표시 모델과 같은 유형 우선순위를 사용한다.
  if (documents?.foreignGoods) return "foreignGoods";
  if (documents?.lease) return "lease";
  if (documents?.reserve) return "reserve";
  // 일반 및 검토 제외 유형은 기존 섹션에 표시한다.
  return undefined;
}

/**
 * 물품 외자 공고일반에서 옮기는 원본 업무 번호를 표시 필드로 변환한다.
 * @param payload 외자 공고 맵을 포함한 원본.
 * @returns 공고일반에서 사용하던 순서의 발주계획 및 사전규격 필드.
 */
export function getForeignGoodsRelationFields(payload: RecordValue) {
  // 원래 화면에 값이 있는 필드만 연관정보에 넣는다.
  return fields(record(payload.dlBidPbancM), [
    ["oderPlanUntyNo", "발주계획번호"], ["bfSpecRegNo", "사전규격등록번호"],
  ]);
}

/**
 * 전용 상세의 연관정보 후보를 기존 필드 섹션 형태로 구성한다.
 * @param relatedNotices 원본 상세에서 확인한 관련공고 키.
 * @param relationFields 기존 위치에서 옮기는 업무 참조 필드.
 * @returns 실제 표시 섹션을 기준으로 배치할 연관정보 후보.
 */
export function movedNoticeRelationSection(
  relatedNotices: ReturnType<typeof getRelatedNoticeKeys> = [],
  relationFields: ReturnType<typeof fields> = [],
) {
  // 계약이나 보충 링크만 있는 공고도 표시 여부를 공통 본문에서 판정한다.
  return { title: relatedNoticeSectionTitle, fields: relationFields, relatedNotices };
}

/**
 * 보충 목록에서 이미 공고 상세에 표시된 관계를 제외할 경로를 구성한다.
 * @param notice 원본 공고와 계약 참조 목록.
 * @param orderPlanNumber 현재 화면이 확인한 발주계획 상세 식별자.
 * @param detailPath 관리자 또는 사용자 화면에서 사용하는 업무 상세 경로 생성기.
 * @returns 관련공고, 계약 및 실제 기본 업무 필드와 중복되는 경로.
 */
export function getNoticeRelationExclusionPaths(
  notice: Notice,
  orderPlanNumber: string | undefined,
  detailPath: (
    section: "notices" | "contracts" | "contract-requests" | "prior-specs" | "order-plans",
    key: NumberWithRevision,
  ) => string,
) {
  // 관계 표시 위치를 바꾸는 전용 원본에서만 새 표시 정책을 적용한다.
  const type = movedNoticeRelationType(notice.payload, notice.documents);
  // 연계기관에서 원본 관련공고를 별도로 그리지 않으므로 저장된 링크를 보충 목록에 남긴다.
  const notices = type === "linked" ? [] : getRelatedNoticeKeys(notice.payload);
  // 외자에서만 기본 업무 번호를 직접 표시하며 나머지 전용 상세는 보충 목록에서 제공한다.
  const foreignFields = type === "foreignGoods" ? getForeignGoodsRelationFields(notice.payload) : [];
  // 기존 상세는 원래 경로 제외 방식으로 유지하고 새 상세는 표시 필드 기준으로 확인한다.
  const priorSpec = type
    ? g2bNumber(foreignFields.find(({ label }) => label === "사전규격등록번호")?.value)
    : getNoticePriorSpecNumber(notice.payload);
  // 발주계획 별칭이 있으면 원본 번호와 화면에서 이동하는 업무 번호를 모두 제외한다.
  const foreignPlan = g2bNumber(foreignFields.find(({ label }) => label === "발주계획번호")?.value);
  const shownOrderPlan = !type || foreignPlan ? orderPlanNumber : undefined;
  // 개찰결과는 이 목록에서 제외하지 않아 입찰진행현황과 연관정보에 함께 표시할 수 있다.
  return [
    ...notices.map((key) => detailPath("notices", key)),
    ...(notice.contracts ?? []).map((key) => detailPath("contracts", key)),
    ...(notice.contractRequests ?? []).map((key) => detailPath("contract-requests", key)),
    ...(priorSpec ? [detailPath("prior-specs", { number: priorSpec, revision: "" })] : []),
    ...(foreignPlan ? [detailPath("order-plans", { number: foreignPlan, revision: "" })] : []),
    ...(shownOrderPlan ? [detailPath("order-plans", { number: shownOrderPlan, revision: "" })] : []),
  ];
}

// ItemBidAnncMngV 화면에서 필드와 표가 나오는 순서다.
// 이 배열은 섹션의 최종 정렬 기준이며, 데이터가 없는 섹션을 강제로 표시하지는 않는다.
const sectionOrder = [
  "공고안내",
  "공고일반",
  "입찰자격",
  "투찰제한-일반",
  "입찰참가자격 및 참가자격등록 안내",
  "입찰진행정보",
  "입찰진행정보 기타",
  "제안발표순서",
  "제안요청정보",
  "협상에의한 계약",
  "규격가격동시/2단계경쟁",
  "복수견적(역경매)",
  "제출서류",
  "가격",
  "기초금액공개",
  "지명업체",
  "기관담당자정보",
  "수요기관담당자정보 목록",
  relatedNoticeSectionTitle,
  "구매대상물품",
  "입찰진행현황",
  "파일첨부",
];

// 경쟁적대화 교부 파일의 독립 섹션 제목과 아코디언 식별자로 사용한다.
export const finalRfpAttachmentSectionTitle = "최종제안요청서교부-첨부파일";

// 경쟁적대화 원본은 안내와 교부 단계, 가격, 첨부를 이 순서로 배치한다.
const competitiveDialogueSectionOrder = [
  "공고안내", "공고일반", "안내사항", "입찰자격",
  "입찰참가자격 및 참가자격등록 안내", "입찰진행정보", "입찰진행정보 기타",
  "경쟁적대화에 의한 계약", "최종제안요청서 교부내용", finalRfpAttachmentSectionTitle, "제출서류",
  "가격", "가용금액공개", "기초금액공개", "기관담당자정보",
  "수요기관담당자정보 목록", relatedNoticeSectionTitle, "구매대상물품", "경쟁적대화-첨부파일",
] as const;

// 입찰진행정보 표의 열 정의 순서다.
const schedule = [
  ["subject", "진행명"],
  ["prgNm", "진행방법"],
  ["startDt", "시작일시"],
  ["endDt", "종료일시"],
  ["placNm", "장소"],
] as const;

// 구매대상물품 표의 기본 열 정의다. 자체물품 분류 사용 여부에 따라 열이 추가된다.
const itemColumns = [
  ["bidClsfNo", "분류"],
  ["dmstUntyGrpNm", "수요기관"],
  ["dtlsPrnmNm", "세부품명"],
  ["dlvgdsTermNody", "납품일수"],
  ["dlvgdsPlacNm", "납품장소"],
  ["prchsDtlItemQty", "수량"],
  ["prchsDtlItemUntValNm", "단위"],
  ["prchsDtlItemUprc", "추정단가(원)"],
  ["dtlsPrnmNo", "세부품명번호"],
  ["itemIdnfNo", "물품식별번호"],
  ["itemDtlSpecCn", "규격"],
  ["dlvgdsTermDt", "납품기한"],
  ["devyCndtNm", "인도조건"],
] as const;

// 경쟁적대화 원본의 구매대상물품은 납품장소를 수량 앞에 두고 합성 납품기한을 표시한다.
const competitiveDialogueItemColumns = [
  ["dmstUntyGrpNm", "수요기관"],
  ["dtlsPrnmNm", "세부품명"],
  ["dlvgdsPlacNm", "납품장소"],
  ["prchsDtlItemQty", "수량"],
  ["prchsDtlItemUntVal", "단위"],
  ["prchsDtlItemUprc", "추정단가(원)"],
  ["dtlsPrnmNo", "세부품명번호"],
  ["itemDtlSpecCn", "규격"],
  ["dlvgdsTerm", "납품기한(일수)"],
  ["devyCndtNm", "인도조건"],
] as const;

// 수요기관담당자정보 목록의 기본 열 정의다. 평가담당자 여부 열은 조건에 따라 추가된다.
const contactColumns = [
  ["dmstUntyGrpNm", "수요기관"],
  ["deptNm", "부서명"],
  ["picNm", "담당자"],
  ["faxNo", "팩스번호"],
  ["tlphNo", "전화번호"],
] as const;

/**
 * 공개 첨부파일을 추리고 비축 안내 적용 여부에 맞는 문서구분 명칭을 추가한다.
 * @param documents 원본 첨부 목록과 첨부 표시 기준을 가진 문서 수집 결과.
 * @param competitiveDialogue 경쟁적대화 공고 여부.
 * @returns 원본 다운로드 식별자와 화면용 이름 및 용량을 가진 첨부 목록.
 */
function documentRows(documents: Notice["documents"],competitiveDialogue = false,) {
  const attachmentList = documents?.attachments?.dlUntyAtchFileL;

  if (!Array.isArray(attachmentList)) return [];

  return attachmentList
    .map(record)
    // 경쟁적대화는 화면표시여부가 null인 첨부파일도 표시한다.
    .filter((row) =>(row.scrnIndtYn === "Y" || (competitiveDialogue && row.scrnIndtYn === null)) && displayValue(row.orgnlAtchFileNm),
    )
    .map((row) => ({
      ...row,

      // API의 첨부파일 종류 코드를 통일된 문서구분 명칭으로 변환한다.
      documentType:
        typeof row.atchFileKndCd === "string"
          ? getNoticeAttachmentKindName(row.atchFileKndCd)
          : undefined,

      // API 원본 fileSz는 보존하고 표시용 문자열만 추가한다.
      fileSizeText: formatAttachmentFileSize(row.fileSz),
    }));
}

/**
 * 협상계약에서 공개 표시 대상인 제안요청 문서를 반환한다.
 * @param payload 공고 상세 API 응답.
 * @param documents 저장한 문서 API 응답.
 * @returns 화면과 다운로드 라우트에서 사용하는 공개 문서 행.
 */
export function getPublicProposalRows(
  payload: RecordValue,
  documents: Notice["documents"],
) {
  // 전용 외자 상세도 원본 상세 맵의 낙찰방법으로 공개 제안요청 여부를 판별한다.
  if (noticeDetail(payload).scsbdMthdCd !== "낙030005") return [];
  const proposalList = documents?.proposal?.dlUntyAtchFileL;
  const rows = Array.isArray(proposalList) ? proposalList.map(record) : [];
  // 나라장터의 제안요청 표는 기타문서만 같은 분류의 여러 건을 표시한다.
  return proposalKinds.flatMap(([code, kind]) => {
    const matches = rows.filter((row) => row.rfpAtchFileKndCd === code);
    return (code === "첨020109" ? matches : matches.slice(0, 1))
      .filter(
        (row) =>
          row.rfpAtchDocRlsYn === "Y" && displayValue(row.orgnlAtchFileNm),
      )
      .map((row) => ({
        kind,
        orgnlAtchFileNm: row.orgnlAtchFileNm,
        fileNo: displayValue(row.rfpUntyAtchFileNo),
        seq: displayValue(row.rfpAtchFileSqno),
      }));
  });
}

/**
 * 일반 공고 및 기술용역 화면에 표시할 공개 제안요청 첨부를 고른다.
 * @param payload 공고 상세 원본.
 * @param documents 제안요청 상세 원본과 공고 유형 정보.
 * @returns 접두사 제한을 적용한 화면용 공개 첨부 행.
 */
function visibleProposalRows(payload: RecordValue, documents: Notice["documents"]) {
  const rows = getPublicProposalRows(payload, documents);
  // 화면에서만 숨기고 공개 파일의 해석과 기존 다운로드 경로에는 영향을 주지 않는다.
  const rfpNo = proposalRfp(documents?.proposal).rfpNo;
  return (usesGeneralProposalDisplay(documents) || documents?.technicalService) && typeof rfpNo === "string" && /^[TR]/.test(rfpNo)
    ? rows.filter(({ kind }) => kind !== "긴급발주사유서" && kind !== "대기업참여제한예외사유서")
    : rows;
}

// 빈 문자열은 표시 대상에서 제외하고 숫자는 문자열로 변환한다.
export function displayValue(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (typeof value === "number") return String(value);
}

// 공고 상세·일정·품목·담당자 API의 표시 키만 지정한다. 식별자와 다운로드 키는 원본을 사용한다.
const fieldFormats: Readonly<Record<string, G2bDisplayFormat>> = {
  pbancPstgDt: "dateTime",
  pbancBfssDt: "dateTime",
  plrlEstmPrcpRegDdlnDt: "dateTime",
  startDt: "dateTime",
  endDt: "dateTime",
  onbsPrnmntDt: "dateTime",
  inptDt: "dateTime",
  dlvgdsTermDt: "date",
  dlvgdsTermNody: "integer",
  prchsDtlItemQty: "decimal",
  prchsDtlItemUprc: "decimal",
  alotAmt: "decimal",
  bizAmt: "integer",
  alotBgtAmt: "integer",
  prspPrce: "integer",
  baseAmt: "integer",
  // 경쟁적대화 원본의 가용금액을 원 단위로 표시한다.
  usefAmt: "integer",
  pmcsRtnmEvlcrtAmt: "integer",
  prspAmt: "integer",
  prspRt: "decimal",
  scsbdLwlmRat: "decimal",
  dfrlScrItvlScr: "decimal",
  techAbltEvlRt: "decimal",
  bidPrceEvlRt: "decimal",
  stbltCrtrScr: "decimal",
  minReduRt: "decimal",
  etpsMaxBdngNotm: "integer",
  pbancPicTlphNo: "phone",
  faxNo: "phone",
  tlphNo: "phone",
  // 공사 화면의 공개 시각, 공종별 금액 및 평가 비율에 동일한 표시 형식을 적용한다.
  bpfaaRlsDt: "dateTime",
  vatAmt: "integer",
  // 기술용역 원본의 설계공모 금액, 등록 시각, 평가 배점, 면적 및 통과기준점수 형식이다.
  dscg: "integer",
  dcct: "integer",
  dpcsPrcpRegDdlnDt: "dateTime",
  tpSoqAlptRt: "decimal",
  cstrnBldsSqms: "decimal",
  cstrnGfa: "decimal",
  gttrCrtrScr1: "decimal",
  gvspAmt: "integer",
  etcAmt: "integer",
  mindCstrnPrnmntAmt: "integer",
  mindPrspPrce: "integer",
  mindVatAmt: "integer",
  cnscAbltEvlAmt: "integer",
  evlTrgtAmt: "integer",
  subIntpPrspPrce: "integer",
  subIntpEvlRt: "decimal",
  intpEvlRt: "decimal",
  rgnDutyJintSyddRt: "decimal",
  evlRt: "decimal",
  mrfnAnntPrem: "integer",
  mrfnHlthPrem: "integer",
  rtrfundCt: "integer",
  odpsLotmRcprPrem: "integer",
  sftyMgcs: "integer",
  sftyChckMgcs: "integer",
  qltyMgcs: "integer",
  smkpSumAmt: "integer",
  aamtinfosumamt: "integer",
  aamtinfosumamt2: "integer",
};

/**
 * 빈값을 제외하고 원본 필드를 화면에 표시할 문자열로 변환한다.
 * @param key 기존 공고 필드의 기본 형식을 찾을 키.
 * @param value 변환할 원본 값.
 * @param format 호출부가 지정한 열 전용 형식. 생략 시 필드의 기본 형식을 사용한다.
 * @returns 포맷을 적용한 값. 표시할 값이 없으면 undefined.
 */
function displayFieldValue(key: string, value: unknown, format = fieldFormats[key]): string | undefined {
  // 공통 빈값 판정을 적용한 뒤 대상 필드의 형식으로 변환한다.
  const text = displayValue(value);
  return text === undefined ? undefined : formatG2bDisplayText(text, format);
}

/** @param value 원본 값. @returns 필드 접근이 가능한 객체 또는 빈 객체. */
export function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}

/**
 * 공고 필드를 정의 순서대로 검사하고 포맷을 적용한다.
 * @param source 표시값의 원본 객체.
 * @param definitions 표시 순서, 제목과 조건.
 * @returns 표시 조건을 충족하고 값이 있는 필드 목록.
 */
export function fields(source: RecordValue, definitions: readonly Field[]) {
  return definitions.flatMap(([key, label, visible = true, accordionTitle]) => {
    // 원본 표시 조건에서 허용하는 값만 변환한다.
    const value = visible ? displayValue(source[key]) : undefined;
    return value === undefined
      ? []
        : [{ label, value: key === "stbltCrtrScr" || key === "gttrCrtrScr1" ? `${formatG2bDisplayText(value, fieldFormats[key])} 점`: key === "tpSoqAlptRt" || key === "techAbltEvlRt" || key === "bidPrceEvlRt" ? `${formatG2bDisplayText(value, fieldFormats[key])} %` : key === "cstrnBldsSqms" || key === "cstrnGfa" ? `${formatG2bDisplayText(value, fieldFormats[key])} ㎡` : formatG2bDisplayText(value, fieldFormats[key]),
        ...(key === "bidPbancNm" ? { noticeTitle: true } : {}),
        // 유형마다 라벨이 다르므로 원본 키로 현장설명일시 필드를 식별한다.
        ...(key === "pbancBfssDt" ? { briefingDateTime: true } : {}),
        ...(accordionTitle ? { accordionTitle } : {}) }];
  });
}

/**
 * 원본 행을 공고 상세의 표로 변환한다.
 * @param title 표 제목.
 * @param source 원본 행 배열.
 * @param columns 표시할 필드와 열 제목 및 선택적 열 전용 형식.
 * @param linkForRow 지정된 열에 표시할 링크를 구성하는 함수.
 * @param linkColumn 링크를 붙일 필드.
 * @param sequenceSource 기존 순번 때문에 유지하던 행의 조건. 참이면 모든 원본 행, 문자열이면 해당 원본 필드에 값이 있는 행을 유지한다.
 * @param keepEmptyColumns 호출부가 확정한 열 구성을 값이 비어 있어도 유지할지 결정하는 선택값.
 * @returns 정의 순서로 구성한 표. 기본적으로 값이 없는 열을 제외하고 기존 순번 조건에 따라 행을 유지한다.
 */
export function table(
  title: string,
  source: unknown,
  columns: readonly Column[],
  linkForRow?: (row: RecordValue) => string | undefined,
  linkColumn = "orgnlAtchFileNm",
  sequenceSource?: true | string,
  keepEmptyColumns = false,
) {
  const rows = Array.isArray(source) ? source.map(record) : [];
  // 고정 열이 필요한 표만 전달받은 열을 유지하고 나머지는 기존 빈 열 필터를 적용한다.
  const visible = keepEmptyColumns ? columns : columns.filter(([key]) =>
    rows.some((row) => displayValue(row[key]) !== undefined),
  );
  /**
   * 기존 순번이 있었는지 확인해 순번 외의 값이 없는 행도 같은 기준으로 유지한다.
   * @param row 원본 행의 표시 필드.
   * @returns 기존 순번이 이 행의 표시 근거였다면 참.
   */
  const keepSequenceRow = (row: RecordValue) => sequenceSource === true ||
    (typeof sequenceSource === "string" && displayValue(row[sequenceSource]) !== undefined);
  return {
    title,
    columns: visible.map(([, label]) => label),
    // 기존 순번만으로 표시되던 표는 공통 번호를 데이터 셀에 넣지 않고도 본문을 유지한다.
    hasSequenceContent: rows.some(keepSequenceRow),
    rows: rows.flatMap((row) => {
      // 각 행에 표시할 데이터 열과 링크를 원래 순서대로 구성한다.
      const cells = visible.map(([key, , format]) => ({
        value: displayFieldValue(key, row[key], format),
        href: key === linkColumn ? linkForRow?.(row) : undefined,
      }));
      // 데이터값이 있거나 기존 순번에 의해 유지하던 행만 표시 후보로 넘긴다.
      return keepSequenceRow(row) || cells.some(({ value }) => value !== undefined) ? [cells] : [];
    }),
  };
}

// 공고 식별자와 파일 순번을 검증한 뒤 일반 첨부파일 다운로드 주소를 만든다.
function attachmentDownloadUrl(detail: RecordValue, attachment: RecordValue) {
  const bidPbancNo = displayValue(detail.bidPbancNo);
  const bidPbancOrd = displayValue(detail.bidPbancOrd)?.padStart(3, "0");
  const prcmBsneSeCd = displayValue(detail.prcmBsneSeCd);
  const fileSeq = displayValue(attachment.atchFileSqno);
  if (
    !bidPbancNo ||
    !/^[A-Z0-9-]{1,30}$/.test(bidPbancNo) ||
    !bidPbancOrd ||
    !/^\d{3}$/.test(bidPbancOrd) ||
    !prcmBsneSeCd ||
    !/^\d{2}$/.test(prcmBsneSeCd) ||
    !fileSeq ||
    !/^[1-9]\d*$/.test(fileSeq) ||
    attachment.dwnldPrmsYn === "N"
  ) {
    return;
  }

  // 일반 첨부 목록의 순번을 공고 다운로드 주소의 fileSeq에 사용한다.
  const url = new URL(
    "https://www.g2b.go.kr/pn/pnp/pnpe/UntyAtchFile/downloadFile.do",
  );
  url.search = new URLSearchParams({
    bidPbancNo,
    bidPbancOrd,
    fileType: "",
    fileSeq,
    prcmBsneSeCd,
  }).toString();
  return url.href;
}

/**
 * 기존 입찰공고 공개 파일 조건과 다운로드 주소를 유지하면서
 * 공통 AttachmentTable에 전달할 파일 목록을 구성한다.
 */
export function getNoticeAttachmentFiles(
  payload: RecordValue,
  documents?: Notice["documents"],
) {
  const etc = etcNoticeDetail(payload);
  if (etc) {
    // 공통 다운로드 API에는 기타 상세 응답의 BK 번호·차수와 업무구분을 전달한다.
    const downloadKey = {
      // 연계기관 자료에는 상세 API에서 검증한 통합번호와 차수를 사용한다.
      bidPbancNo: documents?.linkedInstitution ? etc.untyBidPbancNo : etc.bidPbancUntyNo,
      bidPbancOrd: documents?.linkedInstitution ? etc.untyBidPbancOrd : etc.bidPbancUntyOrd,
      prcmBsneSeCd: etc.prcmBsneSeCd,
    };
    return publicAttachmentFiles(noticeAttachmentGroup(payload), documents?.attachments, "etc-notice")
      .map((file) => ({
        ...file,
        attachmentGroup: noticeAttachmentGroup(payload),
        href: file.downloadable ? attachmentDownloadUrl(downloadKey, { atchFileSqno: file.seq }) : undefined,
      }));
  }
  // 외자 전용 상세에서도 공고 식별값을 읽어 기존 첨부 주소를 구성한다.
  const detail = noticeDetail(payload);
  const competitiveDialogue = detail.scsbdMthdCd === "낙030008";
  return documentRows(documents, competitiveDialogue).map((row) => {
    const source: RecordValue = row;
    const href = attachmentDownloadUrl(detail, source);
    return {
      filename: displayValue(source.orgnlAtchFileNm) ?? "",
      seq: String(source.atchFileSqno ?? ""),
      attachmentGroup: attachmentGroup(source.untyAtchFileNo) ?? noticeAttachmentGroup(payload),
      documentType: row.documentType,
      fileSize: source.fileSz,
      downloadable: Boolean(href),
      businessCode:
        typeof source.bsneClsfCd === "string" ? source.bsneClsfCd : "업130020",
      href,
    };
  });
}

/**
 * 공개 대상으로 선별된 제안요청 문서를 공통 AttachmentTable 형식으로 변환한다.
 * 문서 종류별 표시 순서와 공개 조건은 getPublicProposalRows()의 결과를 그대로 따른다.
 * 일반 파일첨부와 달리 제안요청 문서는 별도의 다운로드 경로를 사용한다.
 */
export function getNoticeProposalFiles(
  payload: RecordValue,
  documents: Notice["documents"],
) {
  // 공개 제안요청 파일 주소는 외자 전용 맵에서도 같은 공고 식별자를 사용한다.
  const detail = noticeDetail(payload);

  return visibleProposalRows(payload, documents).map((row, index) => {
    // 기존 제안요청 문서 다운로드 라우트와 API에서 받은 파일번호·순번을 유지한다.
    const href =
      row.fileNo &&
      row.seq &&
      typeof detail.bidPbancNo === "string" &&
      detail.bidPbancOrd != null
        ? `/api/notices/${encodeURIComponent(detail.bidPbancNo)}/${encodeURIComponent(String(detail.bidPbancOrd).padStart(3, "0"))}/proposal-download?${new URLSearchParams({ fileNo: row.fileNo, seq: row.seq })}`
        : undefined;

    // seq는 테이블 행 식별용이며 다운로드에 사용하는 row.seq와는 별개다.
    // 제안요청정보 API에는 파일크기 정보가 없어 해당 열을 표시하지 않는다.
    return {
      filename: displayValue(row.orgnlAtchFileNm) ?? "",
      seq: String(index),
      attachmentGroup: row.fileNo,
      attachmentSeq: row.seq,
      documentType: row.kind,
      fileSize: undefined,
      downloadable: Boolean(href),
      businessCode: "업130026",
      href,
    };
  });
}

/**
 * 기타 공고의 고정 필드와 조건부 표시값을 구성하고 관련공고를 공통 연관정보에 배치한다.
 * @param detail 기타 공고의 원본 상세 필드.
 * @param relatedNotices 공통 변환에서 확인한 관련공고의 번호와 차수.
 * @returns 공통 상세 컴포넌트가 노출 여부를 판단할 섹션 후보 목록.
 */
function etcNoticeSections(detail: RecordValue, relatedNotices: ReturnType<typeof getRelatedNoticeKeys>) {
  // 공고종류에 사용할 원본 종류를 표시값으로 변환한다.
  const kind = displayValue(detail.pbancKndNm);
  // 종류 옆에 붙일 원본 상태를 표시값으로 변환한다.
  const status = displayValue(detail.pbancSttsNm);
  // 상태 강조의 기준이 되는 원본 공고명을 준비한다.
  const title = displayValue(detail.bidPbancNm);
  // 화폐 단위를 붙이기 전에 수수료가 있는지 확인한다.
  const fee = displayValue(detail.bidFee);
  // 같은 번호와 차수가 원본에 반복되어도 최초 등장 순서대로 링크 하나만 제공한다.
  const uniqueRelatedNotices = Array.from(
    new Map(relatedNotices.map((key) => [JSON.stringify([key.number, key.revision]), key])).values(),
  );
  // 원본은 유지하고 표시용 값만 덧씌운다.
  const values: RecordValue = {
    ...detail,
    kindAndStatus: kind && status ? `${kind}(${status})` : kind ?? status,
    bidPbancNm: title,
    bidFee: fee === undefined ? undefined : `${formatG2bDisplayText(fee, "integer")} 원`,
  };
  /**
   * 기타 공고의 필드 정의를 섹션 본문에서 사용할 행으로 변환한다.
   * @param definitions 원본 필드 키와 화면에 표시할 라벨.
   * @returns 원본 순서에 따른 표시 후보와 공고명 강조에 필요한 표시 정보.
   */
  const fixedFields = (definitions: readonly Field[]) => definitions.map(([key, label]) => ({
    label,
    value: displayFieldValue(key, values[key]) ?? "",
    // 상태 문구를 붙이는 기타 공고의 원본 공고명 필드를 식별한다.
    ...(key === "bidPbancNm" ? { noticeTitle: true } : {}),
  }));
  // 보충 링크만 있을 때도 공통 필터가 연관정보를 표시할 수 있도록 후보를 포함한다.
  return [
    { title: "공고일반", fields: fixedFields([
      ["kindAndStatus", "공고종류"],
      ["pbancPstgDt", "공고일시"],
      ["bidPbancUntyNoOrd", "입찰공고번호-차수"],
      ["ldocNoVal", "참조번호"],
      ["oderInstUntyGrpNm", "공고기관"],
      ["dmstNm", "수요기관"],
      ["bidPbancNm", "공고명"],
      ["bidMthdNm", "입찰방법"],
      ["scsbdMthdNm", "낙찰방법"],
    ]) },
    { title: "입찰집행", fields: fixedFields([
      ["bidFee", "입찰참가 수수료"],
      ["depoElctPayTrgtYnNm", "보증금 여부"],
      ["onbsPrnmntDtStr", "개찰(입찰)일시"],
      ["jintSyddYnNm", "공동수급 여부"],
      ["onbsPlacNm", "개찰장소"],
    ]) },
    { title: "기타", fields: fixedFields([
      ["rbidPrmsYnNm", "재입찰여부"],
    ]).concat(fields(detail, [
      ["bulkBidQlfcCn", "입찰자격", true, "입찰자격"],
      ["rmrkCn", "비고", true, "비고"],
    ])) },
    { title: relatedNoticeSectionTitle, fields: [], relatedNotices: uniqueRelatedNotices },
    { title: "파일첨부", columns: [], rows: [] },
  ];
}

/**
 * 민간 관련공고의 기존 공개 주소에 쓸 값과 내부 조회용 식별자를 원본 순서대로 읽는다.
 * @param payload 공고 상세 응답과 민간 관련공고 배열을 포함하는 저장 원본.
 * @returns 민간 관련공고 배열이 있으면 원본과 조회 키의 목록, 배열이 없으면 undefined.
 */
export function getPrivateRelatedNoticeReferences(payload: RecordValue) {
  // 배열이 없는 응답은 기존 공통 추출기가 다른 원본 형식을 확인한다.
  const list = privateNoticeResult(payload)?.bidInfoList;
  if (!Array.isArray(list)) return undefined;
  // 공개 링크에는 원본 표기와 차수를 보존하고 내부 이동에는 검증된 키를 사용한다.
  return list.map((item) => {
    // 민간 응답은 공고번호와 차수를 별도 필드로 전달한다.
    const { bidPbancNo, bidPbancOrd } = record(item);
    // 원래 공개 링크의 문자열 변환은 숫자와 문자열에만 적용한다.
    const original = {
      number: typeof bidPbancNo === "string" || typeof bidPbancNo === "number" ? String(bidPbancNo) : "",
      revision: typeof bidPbancOrd === "string" || typeof bidPbancOrd === "number" ? String(bidPbancOrd) : "",
    };
    // 내부 조회에는 기존 공고번호 검증과 차수 정규화를 적용한다.
    const number = g2bNumber(bidPbancNo);
    const revision = displayValue(bidPbancOrd);
    // 정상 식별자와 공개 주소용 값을 분리해 원본 주소로 전환할 수 있게 한다.
    return { original, key: number && revision && /^\d{1,3}$/.test(revision)
      ? { number, revision: revision.padStart(3, "0") } : undefined };
  });
}

/**
 * 상세 응답에 포함된 관련공고 번호를 원본 순서대로 상세 조회 키로 변환한다.
 * @param payload 관련공고의 번호와 차수를 확인할 상세 원본.
 * @returns 일반 공고의 유효한 번호와 차수 목록. 기타 공고의 관련공고 목록은 별도 형식을 사용한다.
 */
export function getRelatedNoticeKeys(payload: RecordValue) {
  const unified = etcNoticeDetail(payload);
  if (unified) {
    return Array.isArray(unified.relaPbancList) ? unified.relaPbancList.flatMap((item) => {
      const { bidPbancUntyNo, bidPbancUntyOrd } = record(item);
      const number = displayValue(bidPbancUntyNo);
      const revision = displayValue(bidPbancUntyOrd);
      return number && revision && /^\d{1,3}$/.test(revision)
        ? [{ number, revision: revision.padStart(3, "0") }] : [];
    }) : [];
  }
  // 민간 원본의 관련공고 목록은 공개 주소용 원본 값과 내부 조회 키를 함께 읽는다.
  const privateList = getPrivateRelatedNoticeReferences(payload);
  if (privateList) {
    // 저장 관계에 사용하던 유효한 식별자만 기존 형태로 반환한다.
    return privateList.flatMap(({ key }) => key ? [key] : []);
  }
  // 기술용역은 원본 화면에서 관련공고 데이터 목록을 순서대로 렌더링한다.
  // 외자 전용 상세는 관련공고 배열을 공고 맵 안에 제공한다.
  const foreignRelated = record(payload.dlBidPbancM).relaPbancList;
  // 리스와 비축은 별도 관련공고 응답의 데이터 맵에 같은 형식의 공고번호와 차수를 제공한다.
  const dedicatedRelated = record(payload.reserveRelated ?? payload.leaseRelated ??
    record(payload.masRelated).dmParamMap).relaPbancList;
  // 업무별 관련공고 배열의 공고번호·차수 형식이 같아 공통 변환을 사용한다.
  const relatedList = Array.isArray(foreignRelated) ? foreignRelated :
    Array.isArray(dedicatedRelated) ? dedicatedRelated :
    record(payload.dmItemMap).prcmBsneSeCd === "05" ? payload.dmRelaPbancList : undefined;
  if (Array.isArray(relatedList)) {
    // 유효한 번호와 차수만 상세 이동 링크로 변환한다.
    return relatedList.flatMap((item) => {
      // 배열의 공고번호와 차수는 별도 필드로 제공된다.
      const { bidPbancNo, bidPbancOrd } = record(item);
      const number = g2bNumber(bidPbancNo);
      const revision = displayValue(bidPbancOrd);
      // 차수를 정규화한 앱 상세 키를 원본 배열 순서대로 반환한다.
      return number && revision && /^\d{1,3}$/.test(revision)
        ? [{ number, revision: revision.padStart(3, "0") }] : [];
    });
  }
  const value = record(payload.dmItemMap).relaPbancNo;
  // 공고번호 자체에 하이픈이 포함될 수 있으므로 끝의 세 자리를 차수로 분리한다.
  return typeof value === "string"
    ? value.split(",").flatMap((entry) => {
        const match = /^(.+)-(\d{3})$/.exec(entry.trim());
        const number = g2bNumber(match?.[1]);
        return number && match ? [{ number, revision: match[2] }] : [];
      })
    : [];
}

/**
 * 일반공고와 경쟁적대화에서 공통으로 사용하는 허용업종 표를 만든다.
 * @param rows 공고 상세 응답의 허용업종 목록.
 * @param licenseLimited 업종제한 적용 여부.
 * @param standard 표준공고서 적용 여부.
 * @returns 실제 허용업종 또는 조건에 따른 대체 행과 안내 문구를 표시하는 표.
 */
function getAllowedIndustriesTable(rows: unknown, licenseLimited: boolean, standard: boolean) {
  // 업종제한이 적용된 경우에만 실제 목록 또는 표준공고 여부에 따른 대체 행을 사용한다.
  const allowedIndustries = licenseLimited
    ? Array.isArray(rows) && rows.length ? rows : [{ lmtIntpNm: "-", bidPrmsIntpNm: standard ? "해당없음" : "공고서참조" }]
    : undefined;
  return {
    ...table("투찰가능한업종", allowedIndustries, [
      ["lmtIntpNm", "투찰가능한업종"],
      ["bidPrmsIntpNm", "허용업종"],
    ]),
    guidanceLines: licenseLimited ? getAllowedIndustriesGuidance() : undefined,
  };
}

/**
 * 저장 원본에서 경쟁적대화의 안내, 자격, 기본제안서 및 최종제안요청서 표시 항목을 만든다.
 * @param payload 최종제안요청서 교부 정보를 담은 공고 응답.
 * @param detail 지역·업종 제한과 공고번호가 담긴 상세 맵.
 * @param evaluation 기본제안서 평가 및 제출 서류 정보.
 * @param licenseShares 기존 변환을 적용한 업종별 지분율 표.
 * @returns 경쟁적대화 전용 필드 섹션. 미교부 시 교부 상세 대신 예정 안내를 제공한다.
 */
function getCompetitiveDialogueSections(
  payload: RecordValue,
  detail: RecordValue,
  evaluation: RecordValue,
  licenseShares: ReturnType<typeof table>,
) {
  // 교부일시가 없으면 채워진 다른 값이 있어도 교부 상세를 공개하지 않는다.
  const finalRequest = record(payload.dmLastRfpDtbn);
  // 원본의 교부 여부 판정에 사용하는 일시다.
  const issuedAt = displayValue(finalRequest.rfpDtbnDt);
  // 관련 교부차수는 원본의 차수 목록과 교부 여부 목록을 같은 순서로 짝짓는다.
  const rounds = displayValue(finalRequest.bfRfpDtbnOrd)?.split(",") ?? [];
  // 차수와 대응하는 교부 상태를 표시하는 원본 값이다.
  const roundStatuses = displayValue(finalRequest.bfRfpDtbnYn)?.split(",") ?? [];
  // 차세대 공고의 최초 차수는 000이고 이행 공고의 최초 차수는 001이다.
  const firstRound = /^[RT]/.test(String(detail.bidPbancNo ?? "")) ? "000" : "001";
  // 원본은 최초 차수를 초과한 경우에만 교부 변경 안내를 표시한다.
  const revised = Number(rounds[0]) > Number(firstRound);
  // 교부 상태와 차수 조합을 표시 데이터에 추가해 저장 원본을 보존한다.
  const finalDisplay = {
    ...finalRequest,
    status: issuedAt && `교부(교부일시 : ${issuedAt} )`,
    relatedRounds: rounds.map((round, index) =>
      // 짝이 없는 차수도 표시하되 존재하지 않는 상태는 표시하지 않는다.
      roundStatuses[index] ? `${round}-${roundStatuses[index]}` : round,
    ).join(" / "),
    guidance: [
      [
        { text: "조달청 입찰참가등록 가능시간은 평일 09:00~18:00 이며, 토요일, 일요일 및 공휴일은 업무처리가 불가합니다." },
      ],
      [
        { text: "※ 본 입찰에 참여하는 업체는 입찰참가자격등록마감일시까지 나라장터에 경쟁입찰참가자격등록(특히 물품, 업종 등 자격제한 사항 필히 확인)을 해야 합니다.", color: "red" },
      ],
      [
        { text: "※ 입찰참가자는 첨부된 주요 입찰무효 사유 안내자료를 반드시 숙지하여 주시기 바랍니다.(공동수급체로 입찰에 참여하는 경우 공동수급체 구성원 모두 해당)", color: "red" },
      ],
      [
        { text: "※ 보증서 접수마감일시를 입력하지 않은 경우에는, 입찰서 접수마감일 전일 18시까지 제출이 가능합니다.", color: "blue" },
      ],
      [
        { text: "    (단, 입찰보증금지급각서로 대체하는 경우 보증금이 면제됩니다.)", color: "blue" },
      ],
    ] satisfies NoticeGuidanceLine[],
  };
  // 지역과 업종 안내는 각각 원본 제한 플래그가 켜진 경우에만 표시한다.
  const regionLimited = detail.rgnLmtYn === "Y";
  // 업종 제한을 적용하지 않으면 저장된 설명과 업종별 지분율을 숨긴다.
  const licenseLimited = detail.lcnsLmtYn === "Y";
  // 교부 전후 안내를 원본 화면의 상태와 차수에 맞춰 선택한다.
  const notice: NoticeGuidanceLine[] = issuedAt
    ? [
        ...(rounds[0] === firstRound ? [[
          { text: "※ 최종제안요청서가 교부", color: "red", bold: true },
          { text: "된 상태입니다.", color: "red" },
        ] as NoticeGuidanceLine] : []),
        ...(revised ? [[
          { text: "※ 최종제안요청서가 교부내용이 변경", color: "red", bold: true },
          { text: "되었습니다.", color: "red" },
        ] as NoticeGuidanceLine] : []),
        [
          { text: "      ", color: "blue" },
          { text: "최종제안요청서 교부안내서 등을 반드시 확인하여 입찰서 및 최종제안서 제출 등", color: "blue", bold: true, underline: true },
          { text: "에 착오없으시기 바랍니다.", color: "blue", underline: true },
        ],
        [
          { text: "     (최종제안서와 가격입찰서의 제출이 완료된 건에 대해서만 본 입찰이 유효합니다.)", color: "red", bold: true },
        ],
      ]
    : [
        [
          { text: "※ 기본제안요청서가 교부", color: "red", bold: true },
          { text: "된 상태입니다.", color: "red" },
        ],
        [
          { text: "      경쟁적 대화 참가신청은 공고서 또는 기본제안요청서 등을 확인하시기 바랍니다.", color: "red" },
        ],
        [
          { text: "※ ", color: "blue" },
          { text: "[최종제안요청서 교부내용] 등은 ", color: "blue", underline: true },
          { text: "최종제안요청서 교부이후에 공개", color: "blue", bold: true, underline: true },
          { text: "됩니다.", color: "blue" },
        ],
      ];
  // 원본 섹션별로 공통 필드 변환을 적용하고, 교부 상세는 교부일시가 있을 때만 반환한다.
  return [
    ...(detail.lastPbancYn !== "N" ? [{ title: "안내사항", fields: [{ value: "", guidanceLines: notice }] }] : []),
    {
      title: "입찰자격",
      fields: [
        ...fields({
          ...detail,
          // 참가가능지역과 안내 문구를 같은 값 영역에 표시한다.
          rgnLmtCn: [
            displayValue(detail.rgnLmtCn),
            // 공동수급방식이 지정되지 않은 경우 단독입찰 문구를 변경한다.
            !detail.jintSyddCmnMthoCd
              ? displayValue(detail.rgnLmtGuidCn)?.replace("단독으로 입찰", "입찰")
              : displayValue(detail.rgnLmtGuidCn),
          ].filter(Boolean).join("\n"),
        }, [
          ["rgnLmtYnNm", "지역제한"],
          ["bofcBdngPrmsYnNm", "법인사업자 지역판단기준", regionLimited],
          ["etpsRgnLmtYnNm", "공동수급체 구성원지역제한 적용여부", regionLimited && detail.aagrSbmsnElctHdwrSeCd !== "전010003"],
          ["rgnLmtCn", "참가가능지역", regionLimited],
          ["lcnsLmtYnNm", "업종제한"],
        ]),
        // 제한이 있을 때만 기존 업종 안내와 표를 같은 위치에 배치한다.
        ...(licenseLimited ? inlineRestrictionFields("업종제한사항", displayValue(detail.intpLmtCn) ?? "", [
          // 허용업종 표가 먼저 나오고 데이터가 있는 경우에만 지분율 표가 뒤에 붙는다.
          getAllowedIndustriesTable(payload.dmLcnsLmtPrmsIntpList, licenseLimited, detail.stdPbancDocAplcnYn === "Y"),
          licenseShares,
        ]) : []),
        // 원본의 제조물품 제한 조건에 맞는 문구를 표시한다.
        ...fields({
          ...detail,
          manufacturing: detail.mnftrItemLmtYn === "Y"
            ? "제조물품으로 제한 (경쟁입찰참가자격등록증에 공고서상 물품분류가 제조물품으로 등록되어 있어야 함)"
            : "관련없음 (경쟁입찰참가자격등록증에 공고서상 물품분류가 공급 또는 제조물품으로 등록되어 있어야 함)",
        }, [
          ["itemClsfBdngLmtAtrbNm", "물품분류제한여부"],
          ["manufacturing", "물품등록구분"],
        ]),
      ],
    },
    {
      title: "경쟁적대화에 의한 계약",
      // 기본제안서 제출방식은 원본에 전자로 고정되어 있다.
      fields: fields({ ...evaluation, basicSubmissionMethod: "전자" }, [
        ["evlMaagSeNm", "평가기관"],
        ["basicSubmissionMethod", "기본제안서제출방식"],
        ["evlPlacNm", "기본제안서평가장소"],
        ["stbltCrtrScr", "적합기준점수"],
        ["evlDocSbmsnElctHdwrSeNm", "최종제안서 제출방식"],
      ]),
    },
    {
      title: "최종제안요청서 교부내용",
      // 원본의 미교부 영역은 교부 상세 대신 단일 안내 문구를 표시한다.
      fields: issuedAt ? [
        ...fields(finalDisplay, [
          ["status", "교부상태"],
          ["relatedRounds", "관련교부차수"],
          ["risuRsn", "교부내용 변경사유"],
          ["onbsPlacNm", "개찰장소"],
          ["evlSysUtztnNm", "평가시스템이용여부"],
          ["evlPrgrsOnofSeNm", "최종제안서평가방식"],
          ["evlPlacNm", "최종제안서평가장소"],
          ["techAbltEvlRt", "기술능력평가비율(%)"],
          ["bidPrceEvlRt", "입찰자격평가비율(%)"],
        ]),
        // 필수 제출서류는 최종 교부 영역에 배치하지만 원본 값은 평가 단계 맵에 있다.
        ...fields(evaluation, [["rfpSbmsnDocTyNm", "제안서필수제출서류설정"]]),
        ...fields(finalDisplay, [
          ["samePrceBidAtmtDrawNm", "동가 자동추첨프로그램"],
        ]),
        // 최종제안요청서가 교부된 경쟁적대화에서 기타 안내와 입찰무효 자료를 함께 표시한다.
        { label: "최종제안요청서교부내용 기타", value: "", guidanceLines: finalDisplay.guidance, bidInvalidityGuide: true },
      ] : fields({ notice: "※ 최종제안요청서가 교부되면 교부내용이 표기됩니다." }, [["notice"]]),
    },
    // 교부 첨부는 상세에서 별도 아코디언으로 렌더링하며 저장된 목록과 실패 상태로 노출을 정한다.
    { title: finalRfpAttachmentSectionTitle, fields: [] },
  ];
}

/**
 * 저장한 응답에서 공고 유형에 맞는 상세 화면 항목을 구성한다.
 * @param payload 공고 상세 API의 원본 응답.
 * @param documents 문서 API의 원본 응답. 이전에 저장한 공고에는 없을 수 있다.
 * @param openingResultPath 연결된 개찰결과의 주소를 만든다. 주소가 없으면 표에는 원래 값만 표시한다.
 * @param hasContractLinks 연결된 계약요청 또는 계약현황이 있으면 관련 공고 정보 섹션을 표시한다.
 * @param showBriefingParticipationDate 참가조회 버튼이 제공되면 전용 표시가 없는 과거 공고에도 원본 현장설명일시를 표시한다.
 * @returns 원본 화면 순서대로 배열한 섹션 후보. 실제 본문 노출은 공통 상세에서 결정한다.
 */
export function getNoticeDisplay(
  payload: RecordValue,
  documents: Notice["documents"],
  openingResultPath: (key: { number: string; revision: string }) => string | undefined,
  hasContractLinks = false,
  showBriefingParticipationDate = false,
) {
  const etc = etcNoticeDetail(payload);
  // 같은 응답 맵을 사용하는 기존 통합 자료와 전용 연계기관 화면을 수집 출처로 구분한다.
  if (etc) return documents?.linkedInstitution
    ? [...getLinkedInstitutionNoticeSections(etc, displayValue), movedNoticeRelationSection()]
    : etcNoticeSections(etc, getRelatedNoticeKeys(payload));
  // 전용 원본이 저장된 MAS 공고는 일반 입찰 상세의 표시 조건을 적용하기 전에 처리한다.
  if (documents?.mas) {
    // 구매공고 본문 아래에 공통 연관정보를 배치하고 기존 추출 결과를 전달한다.
    return [
      ...getMasNoticeSections(record(payload.dmItemMap), { fields, table }),
      { title: relatedNoticeSectionTitle, fields: [], relatedNotices: getRelatedNoticeKeys(payload) },
    ];
  }
  // 공고 기본정보·안내정보·평가정보를 각각 원본 응답에서 분리한다.
  const detail = noticeDetail(payload);
  // 전용 원본을 보유한 카탈로그 공고에서 섹션 순서와 연관정보 위치를 적용한다.
  const catalog = documents?.catalog === true && payload.dlBidPbancM !== undefined;
  // 연관정보와 보충 관계 제외 규칙이 같은 전용 저장 원본을 기준으로 동작하도록 한다.
  const relationType = movedNoticeRelationType(payload, documents);
  const guide = record(payload.dmItemGuidMap);
  const evaluation = record(payload.dmEvlStepMap);
  // 전용 수집 여부를 확인해 과거에 저장된 공사의 일반 상세 표시를 보존한다.
  const construction = documents?.construction !== undefined && detail.prcmBsneSeCd === "07";
  // 저장된 수집 출처로 기술용역 전용 화면을 선택한다. 상세에 코드가 없으면 수집 시 판별한 유형을 사용한다.
  const technicalService = documents?.technicalService === true &&
    (detail.prcmBsneSeCd === "05" || detail.prcmBsneSeCd == null || detail.prcmBsneSeCd === "");
  const relatedNotices = getRelatedNoticeKeys(payload);
  // 이하 조건들은 원본 화면의 필드 및 표 표시 여부를 판단하는 데 사용한다.
  const standard = detail.stdPbancDocAplcnYn === "Y";
  const goods = detail.prcmBsneSeCd === "01";
  const services = detail.prcmBsneSeCd === "03";
  const own = detail.prcmMthoSeCd === "조020002";
  const negotiated = detail.scsbdMthdCd === "낙030005";
  // 경쟁적대화 공고에만 원본 전용 항목과 순서를 적용한다.
  const competitiveDialogue = detail.scsbdMthdCd === "낙030008";
  const staged =
    detail.scsbdMthdCd === "낙030002" || detail.scsbdMthdCd === "낙030003";
  const showEvaluator = (negotiated || staged) && !own;
  const regionLimited = detail.rgnLmtYn === "Y";
  const licenseLimited = detail.lcnsLmtYn === "Y";
  const internalItems = detail.iritemClsfNoUseYn === "Y";
  // 이전 저장본에도 남아 있는 MAS·MSC 낙찰방법은 일반 품목 표의 변경 대상에서 제외한다.
  const legacyMas = detail.scsbdMthdCd === "낙030004" || detail.scsbdMthdCd === "낙030031";
  // 업무구분과 수집 출처가 일반·우수제품·경쟁적대화에 해당할 때만 원본의 두 행 구조를 지정한다.
  const purchaseItemLayout = (goods || services) && !legacyMas && !privateNoticeResult(payload) &&
    !documents?.catalog && !documents?.foreignGoods && !documents?.lease && !documents?.reserve &&
    !documents?.linkedInstitution && !documents?.technicalService && !documents?.construction
    ? competitiveDialogue ? dialogueAndCatalogPurchaseItemLayout : internalItems ? internalPurchaseItemLayout : regularPurchaseItemLayout
    : undefined;
  // 평가담당자 표시 조건이 충족되면 담당자 여부를 화면용 문자열로 변환한다.
  const contacts =
    showEvaluator && Array.isArray(payload.dmItemList2)
      ? payload.dmItemList2.map((value) => {
          const contact = record(value);
          return {
            ...contact,
            evlPicYn: contact.evlPicYn === "Y" ? "예" : "아니오",
          };
        })
      : payload.dmItemList2;
  // 원본은 자체조달 일반용역에서만 현장설명회 행과 참가 제한을 노출한다.
  // 현장설명회 관련 필드는 자체조달 일반용역에서만 표시한다.
  const showBriefing = services && own;
  // 조회 대상인 과거 공사·기술용역의 일반 상세에는 일시 행만 보완한다. 전용 상세는 기존 일시 행을 사용한다.
  const showBriefingDate = showBriefing || (showBriefingParticipationDate && !construction && !technicalService);
  const showPresentationDetails =
    negotiated &&
    evaluation.evlDocSbmsnElctHdwrSeCd === "전010001" &&
    detail.prsntnYn === "Y" &&
    evaluation.evlSysUtztnYn === "Y";
  const officerName = displayValue(detail.pbancPicNm);
  const officerPhone = displayFieldValue("pbancPicTlphNo", detail.pbancPicTlphNo);
  const officer =
    officerName && officerPhone
      ? `${officerName} ( ☎ ${officerPhone} )`
      : (officerName ?? officerPhone);
  // 업종별 지분율의 그룹명과 금액·비율 표시를 원본 화면에 맞춘다.
  const licenseShareRows =
    licenseLimited && Array.isArray(payload.dmItemLmtList3)
      ? payload.dmItemLmtList3.map((item) => {
          const row = record(item);
          const group = displayValue(row.lmtGupSqno);
          const amount = displayValue(row.prspAmt);
          const rate = displayValue(row.prspRt);

          return {
            ...row,
            lmtGupSqno:
              group !== undefined && /^(?:[1-9]|1\d|20)$/.test(group)
                ? `${String.fromCharCode(64 + Number(group))}그룹`
                : group,
            prspAmt:
              amount === undefined
                ? undefined
                : `${formatG2bDisplayNumber(amount, 0)} 원`,
            prspRt:
              rate === undefined
                ? undefined
                : `${formatG2bDisplayNumber(rate, 2)} %`,
          };
        })
      : undefined;

  // 업종별 지분율은 투찰제한-일반 섹션에 포함되는 중첩 표다.
  const licenseShares = table(
    "업종별 지분율",
    licenseShareRows,
    [
      ["lmtGupSqno", "그룹"],
      ["bidLmtUntyNm", "업종"],
      ["prspAmt", "금액(원)"],
      ["prspRt", "비율(%)"],
    ], undefined, undefined, "no",
  );

  // 일반 필드 섹션을 구성한다. 여기의 선언 순서와 최종 화면 순서는 별개다.
  const groups = [
    {
      title: "공고일반",
      fields: [
        ...fields(detail, [
          ["pbancKndNm", "공고종류"],
          ["pbancPstgDt", "게시일시"],
          ["bidPbancText", "입찰공고번호"],
          ["usrDocNoVal", "참조번호"],
          ["bidPbancNm", "공고명"],
          // 경쟁적대화 원본 공고일반에는 검사·검수 항목이 없다.
          ["inspInstSeNm", "검사", !own && !competitiveDialogue],
          ["igiInspInstSeNm", "검수", !own && !competitiveDialogue],
          ["bidMthdNm", "입찰방식"],
          ["scsbdMthdNm", "낙찰방법"],
          [
            "scsbdMthdDtlsNm",
            "낙찰방법 세부기준",
            /^[RT]/.test(String(detail.bidPbancNo ?? "")),
          ],
          // 낙찰하한율은 일반 공고의 기존 조건에서만 표시한다.
          ["scsbdLwlmRat", "낙찰하한율", !competitiveDialogue && Number(detail.scsbdLwlmRat) > 0],
        ]),

        // 낙찰방법 안내: 원본 JS의 grpScsbdMthd 위치
        ...fields(guide, [["bulkPbancScsbdMthdCn", " ", standard, "낙찰방법 안내"]]),

        ...fields(detail, [
          [
            "dfrlScrItvlScr",
            "차등점수제 순위간 점수차",
            !competitiveDialogue && detail.dfrlScrAplcnYn === "Y",
          ],
          [
            "dfrlScrEvlcrtSeNm",
            "차등점수제 순위간 점수차 부여기준",
            !competitiveDialogue && detail.dfrlScrAplcnYn === "Y",
          ],
          [
            "pmcsRtnmEvlcrtAmt",
            "원가절감의 적정성평가 기준금액",
            !competitiveDialogue && detail.pmcsRtnmEvlTrgtYn === "Y",
          ],
          ["stdCtrtMthdNm", "계약방법"],
          ["ctrtTyNm", "계약구분"],
          ["dmstcOvrsSeNm", "국제입찰구분"],
          ["grnteCrdrNm", "채권자명"],
          ["jintCtrtCmnMthoNm", "공동수급협정서 제출 및 구성방식"],
          ["wtoBidRsnNm", "국내/국제입찰사유"],
        ]),
        // 일반용역 자체조달 및 경쟁적대화의 면허 예외 안내를 표시한다.
        ...fields({ agreementNoticeText }, [[
          "agreementNoticeText", "공동수급협정서 작성시유의사항",
          competitiveDialogue ? Boolean(detail.agrtLcnsLmtExcpYn) && detail.agrtLcnsLmtExcpYn !== "N" : detail.prcmBsneSeCd === "03" && detail.prcmMthoSeCd === "조020002" && detail.agrtLcnsLmtExcpYn === "Y",
          "공동수급협정서 작성시유의사항",
        ]]),
        ...fields(detail, [
          ["rbidPrmsYnNm", "재입찰여부"],
          // 경쟁적대화는 동가 자동추첨 정보를 최종제안요청서 교부 후 표시한다.
          ["samePrceBidAtmtDrawYnNm", "동입찰낙찰자 자동추첨프로그램", !competitiveDialogue],
          ["rschDvlpItemYnNm", "연구개발물품 여부", competitiveDialogue || !services],
          // 경쟁적대화 원본에는 없는 납품·하자·현장설명 항목은 일반 화면에서만 표시한다.
          ["prttnDlvgdsPsbltyYnNm", "분할납품가능여부", !own && !competitiveDialogue],
          ["fctrRspbText", "하자담보기간", !own && !competitiveDialogue],
          ["fctrRspbRmrkCn", "하자담보비고내용", !own && !competitiveDialogue],
          ["pbancBfssPlacNm", "현장설명회장소", showBriefing && !competitiveDialogue],
          ["pbancBfssDt", "현장설명회일시", showBriefingDate && !competitiveDialogue],
        ]),
        // 일반용역 경쟁적대화의 공동면허 항목을 원본 표시 문구로 변환한다.
        ...fields({
          agrtLcnsLmtExcpYn: displayValue(detail.agrtLcnsLmtExcpYn) === undefined
            ? undefined
            : detail.agrtLcnsLmtExcpYn === "N"
              ? "면허보유여부 체크함"
              : "면허보유여부 체크안함",
          agrtLcnsIdntTrgtYn: displayValue(detail.agrtLcnsIdntTrgtYn) === undefined
            ? undefined
            : detail.agrtLcnsIdntTrgtYn === "Y"
              ? "사전확인"
              : "확인안함",
        }, [
          ["agrtLcnsLmtExcpYn", "공동수급협정서공동면허보유체크여부", competitiveDialogue && services],
          ["agrtLcnsIdntTrgtYn", "공동수급협정서면허사전확인여부", competitiveDialogue && services],
        ]),
        ...fields(detail, [
          ["bdngAntcEtpsCnt", "참여적격자수", competitiveDialogue],
          ["wtoItmltNm", "WTO 품목번호", services],
          ["sckrAplcnYnNm", "하도급지킴이 적용 여부", services && !competitiveDialogue],
        ]),
        // 원본 grpEtc는 표준공고문일 때만 표시
        ...fields(detail, [["pbancEtcCn", competitiveDialogue ? "공고 기타" : "공고일반기타", standard,
          competitiveDialogue ? "공고 기타" : "공고일반기타"]]),
      ],
    },
    {
      title: "공고안내",
      fields: fields(guide, [["bulkPbancGuidCn", undefined, standard]]),
    },
    {
      title: "입찰자격",
      fields: fields(detail, [
        ["prfmncLmtYnNm", "실적제한 여부"],
        ["mnftrItemLmtYnNm", "제조 여부", !services || !competitiveDialogue],
        ["bdngAmtRangLmtYnNm", "투찰금액상한 제한여부", !own],
        ["qttyAlotSeNm", "물량배정여부", !own],
        ["elpdtItemCertTyCdLstNm", "중소기업우선구매 대상여부", !own],
        ["smrlCmptItemYnNm", "중기간경쟁제품여부", !own],
        ["etpmDsgnCrfcNo", "우수제품지정번호", !own],
        ["dgtnBizYnNm", "정보화사업여부", !own],
        ["infoLeakPrhbTrgtYnNm", "정보누출금지 대상여부", !own],
        ["lrcoPtcpLmtExcpYnNm", "대기업SW사업자 참여제한 예외적용여부", !own],
        ["lrcoPtcpLmtExcpRsnNm", "예외적용사유", !own],
      ]),
    },
    {
      title: "투찰제한-일반",
      fields: [...fields(detail, [
        ["rgnLmtYnNm", "지역제한"],
        ["rgnLmtCn", "참가가능지역", regionLimited],
        ["rgnLmtGuidCn", " ", regionLimited],
        ["lcnsLmtYnNm", "업종제한"],
      ]),
      // 업종제한 안내와 허용업종 표, 업종별 지분율 표를 업종제한사항 위치에서 함께 펼친다.
      ...inlineRestrictionFields("업종제한사항", licenseLimited ? displayValue(detail.intpLmtCn) ?? "" : "", [
        getAllowedIndustriesTable(payload.dmLcnsLmtPrmsIntpList, licenseLimited, detail.stdPbancDocAplcnYn === "Y"),
        { ...licenseShares, guidanceLines: licenseSharesGuidance },
      ]),
      ...fields(detail, [
        ["bidPrcpLmtYnNm", "현장설명제한여부", showBriefing],
        ["itemClsfBdngLmtAtrbNm", "물품분류제한여부", !showBriefing],
        ["mnftrItemLmtCn", "물품등록구분", !services],
      ])],
    },
    {
      title: "입찰참가자격 및 참가자격등록 안내",
      fields: fields(guide, [["bulkBidPrqfGuidCn", undefined, standard, "입찰참가자격 및 참가자격등록 안내"]]),
    },
    {
      title: "입찰진행정보 기타",
      fields: fields(guide, [
        ["bulkBidPrgrsEtcCn", undefined, standard && goods, "입찰진행정보 기타"],
      ]),
    },
    {
      title: "제안발표순서",
      fields: [
        ...fields(detail, [["evlMaagSeNm", "제안서평가기관", negotiated]]),

        // 발표순서 확인
        ...(negotiated
          ? [
              {
                label: "발표순서 확인",
                value: "",
                items: [
                  ...(detail.blndEvlAplcnYn === "Y"
                    ? [
                        "계약담당공무원의 평가일정 안내 이 후 나라장터에서 제안발표 순서를 확인하시기 바랍니다.",
                      ]
                    : []),
                  detail.evlMaagSeCd === "주010007"
                    ? "자세한 사항은 입찰 집행관에게 문의하시기 바랍니다."
                    : "자세한 사항은 수요기관 담당자에게 문의하시기 바랍니다.",
                ],
              },
            ]
          : []),

        ...fields(detail, [["prplPrsntn", "제안서발표", negotiated]]),

        // 유의사항
        ...(showPresentationDetails
          ? [
              {
                label: "유의사항",
                value:
                  "사업관리자(발표자)는 평가일 이전까지 나라장터 회원 가입을 하여야 하며, 나라장터 회원 가입을 하지 않은 사업관리자(발표자)는 평가에 참여하실 수 없습니다.",
              },
            ]
          : []),

        ...fields(guide, [
          [
            "bulkPrplPrsntnEtcCn",
            "제안서발표순서 기타",
            standard && negotiated,
            "제안서발표순서 기타",
          ],
        ]),
      ],
    },
    {
      title: negotiated ? "협상에의한 계약" : "규격가격동시/2단계경쟁",
      fields: [
        ...fields(evaluation, [
          ["evlMaagSeNm", "평가기관", negotiated || staged],
          ["evlSysUtztnYnNm", "평가시스템이용여부", negotiated || staged],
          ["evlPlacNm", "제안서평가장소", negotiated || staged],
        ]),
        ...fields(detail, [
          ["blndEvlAplcnNm", "블라인드평가적용여부", negotiated],
        ]),
        ...fields(evaluation, [
          ["techAbltEvlRt", "기술능력평가비율(%)", negotiated],
          ["bidPrceEvlRt", "입찰가격평가비율(%)", negotiated],
          ["stbltCrtrScr", "적합기준점수", staged],
          ["rfpSbmsnDocTyNm", "제안서필수제출서류설정", negotiated || staged],
        ]),
      ],
    },
    {
      title: "복수견적(역경매)",
      fields:
        detail.scsbdMthdCd === "낙030030"
          ? fields(detail, [
              ["minReduRt", "최소인하비율(%)"],
              ["etpsMaxBdngNotm", "투찰제한횟수"],
              ["atmtExtsTmmn", "자동연장시각"],
              ["plrlEstmPrcpRegDdlnDt", "참가신청마감일시"],
            ])
          : [],
    },
    {
      title: "제출서류",
      fields: fields(guide, [["bulkSbmsnDocCn", undefined, standard]]),
    },
    {
      title: "가격",
      fields: [
        ...fields(detail, [
          ["pnprDcsnMthoNm", "예가방법"],
          ["bizAmt", "사업금액 (추정가격 + 부가세)"],
          ["alotBgtAmt", "배정예산"],
          ["prspPrce", "추정가격"],
          // 경쟁적대화 원본은 추정가격 다음에 부가가치세를 표시한다.
          ["vatAmt", "부가가치세", competitiveDialogue],
        ]),
        ...fields(guide, [
          ["bulkPbancEtcCn", "예정가격결정 및 입찰금액정보 기타", standard, "예정가격결정 및 입찰금액정보 기타"],
        ]),
      ],
    },
    {
      title: "기관담당자정보",
      fields: fields({ ...detail, officer }, [
        ["pbancInstUntyGrpNm", "공고기관"],
        ["officer", "공고담당자"],
        // 경쟁적대화는 기관과 공고담당자만 이 섹션에 표시한다.
        ["bidBlffNm", "집행관", !competitiveDialogue],
      ]),
    },
    {
      title: relatedNoticeSectionTitle,
      relatedNotices,
      fields: fields(
        {
          ...detail,
          oderPlanNo: getNoticeOrderPlanNumber(payload),
          bfSpecRegNo: getNoticePriorSpecNumber(payload) ?? detail.bfSpecRegNo,
        },
        [
          ["bfSpecRegNo", "사전규격등록번호"],
          ["bfSpecUndsRsnNm", "사전규격 미공개 사유"],
          ["oderPlanNo", "발주계획번호"],
        ],
      ),
    },
  ].filter((group) =>
    // 카탈로그는 보충 링크만 있어도 정해진 위치에 병합하고, 실제 표시 여부는 공통 상세에 맡긴다.
    group.title !== relatedNoticeSectionTitle ||
    catalog || group.fields.length > 0 || relatedNotices.length > 0 || hasContractLinks);

  // 일반 첨부파일과 공개 제안요청 문서를 서로 다른 데이터 원본에서 추린다.
  const attachments = documentRows(documents, competitiveDialogue);
  const proposal = visibleProposalRows(payload, documents);
  // 공개된 평가 자료만 있는 일반 공고도 제안요청정보를 구성한다.
  const proposalEvaluation = proposalEvaluationVisibility(proposalRfp(documents?.proposal));
  const showProposalEvaluation = usesGeneralProposalDisplay(documents) &&
    detail.scsbdMthdCd === "낙030005" && (proposalEvaluation.evaluationTable || proposalEvaluation.assignment);
  // 경쟁적대화 원본은 비공개일 때 기초금액 표와 공개시각을 비운다.
  // 카탈로그 화면은 예정가격 방식에 관계없이 원본의 기초금액 목록을 사용한다.
  const baseAmounts = competitiveDialogue && detail.bsamtRlsYn === "N" ? []
    : documents?.catalog ? noticeBaseAmountRows(payload) : noticeBaseAmountRows(payload, detail);
  // 공개시각은 표에 표시할 첫 행에서만 읽는다.
  const baseAmountPublishedAt = displayFieldValue("inptDt", record(baseAmounts[0]).inptDt);
  // 원본 순서의 표 후보를 구성하고 실제 본문 노출은 공통 상세에서 결정한다.
  const tables = [
    // 원본은 일반용역에서 가용금액 영역을 숨긴다.
    table("가용금액공개", competitiveDialogue && !services ? payload.dmItemUsefAmtList : undefined, [
      ["bidClsfNo", "입찰분류"],
      ["usefAmt", "가용금액(원)"],
    ]),
    // 전용 상세에서 원본 일정 순번만으로 유지하던 행을 보존한다.
    table("입찰진행정보", payload.dmItemList1, schedule, undefined, undefined, construction || technicalService ? "ord" : undefined),
    {
      // 품목 배열과 노출 조건을 유지한 채 대상 표의 열을 원본 위치에 고정한다.
      ...table(
        "구매대상물품",
        // 일반용역 자체조달 일반공고는 자체물품 사용 시에만 품목을 표시한다.
        services && own && (competitiveDialogue || !internalItems) ? undefined : internalItems && !competitiveDialogue ? payload.dmItrlItemItemList : payload.dmItemItemList,
        // 경쟁적대화 순서를 적용하고 일반 화면에는 기존 자체물품 열을 유지한다.
        competitiveDialogue ? competitiveDialogueItemColumns.map(([key, label]): Column =>
          // 경쟁적대화의 대상 표에서만 수량에 정수 형식을 사용한다.
          [key, label, key === "prchsDtlItemQty" && purchaseItemLayout ? "integer" : undefined]) : internalItems
          ? [
              ...itemColumns.slice(0, 3),
              ["iritemClsfNm", "자체물품명"],
              ...itemColumns.slice(3, 11),
              ["iritemClsfNo", "자체물품번호"],
              ...itemColumns.slice(11),
            ]
          : itemColumns,
        undefined, undefined, true, Boolean(purchaseItemLayout),
      ),
      // 공통 표가 품목을 두 행으로 표시할 때 참조하는 명시적인 병합 구성이다.
      layout: purchaseItemLayout,
    },
    // 기술용역 담당자 목록은 별도 응답 배열의 모든 행을 원래 순서대로 유지한다.
    table(
      "담당자정보 목록",
      technicalService ? payload.dmItemList2 : undefined,
      contactColumns, undefined, undefined, true,
    ),
    table(
      "수요기관담당자정보 목록",
      contacts,
      showEvaluator
        ? [...contactColumns, ["evlPicYn", "평가담당자여부"]]
        : contactColumns,
    ),
    {
      ...table(
        "기초금액공개",
        baseAmounts.map((row) => ({
              ...row,
              baseAmountDetail: "기초금액조회",
            })),
        [
          // 전용 상세 화면에는 입찰분류 열이 없다.
          ...(!construction && !technicalService ? [["bidClsfNo", "입찰분류"]] as const : []),
          ["baseAmt", "기초금액(원)"],
          ["rmrkCn", "비고"],
          ["baseAmountDetail", "상세보기"],
        ],
      ),
      // 공개된 첫 행에 공개시각이 있을 때 기존 표 안내로 표시한다.
      note: baseAmountPublishedAt ? `공개시각 ${baseAmountPublishedAt}` : undefined,
    },
    table(
      "지명업체",
      detail.stdCtrtMthdCd === "계030002" ? payload.dmEtpsGrpList : undefined,
      [
        ["bzmnRegNo", "사업자등록번호"],
        ["etpsUntyGrpNm", "업체명"],
        ["rprsvNm", "대표자명"],
      ], undefined, undefined, true,
    ),
    table(
      "입찰진행현황",
      payload.dlBidBasePgstL,
      [
        ["bidPbancNoOrd", "입찰공고번호"],
        ["bidPrgrsOrd", "재입찰번호"],
        ["bidPbancNm", "공고명"],
        ["onbsPrnmntDt", "개찰일시"],
        ["bidPgstNm", "진행현황"],
      ],
      (row) => {
        const query = openingResultQuery(row, detail);
        if (query) return openingResultPath(query);
      },
      "bidPgstNm",
      construction || technicalService ? true : undefined,
    ),
    table(
      "제안요청정보",
      proposal,
      [
        ["kind", "문서구분"],
        ["orgnlAtchFileNm", "파일명"],
      ],
      ({ fileNo, seq }) => {
        if (
          typeof fileNo !== "string" ||
          typeof seq !== "string" ||
          typeof detail.bidPbancNo !== "string" ||
          detail.bidPbancOrd == null
        )
          return;
        const params = new URLSearchParams({ fileNo, seq });
        return `/api/notices/${encodeURIComponent(detail.bidPbancNo)}/${encodeURIComponent(String(detail.bidPbancOrd).padStart(3, "0"))}/proposal-download?${params}`;
      },
    ),
    table(
      competitiveDialogue ? "경쟁적대화-첨부파일" : "파일첨부",
      attachments,
      [
        // 나라장터 원본 화면의 열 순서를 따른다.
        ["documentType", "문서구분"],
        ["orgnlAtchFileNm", "파일명"],
        // 변환된 크기를 표시한다.
        ["fileSizeText", "파일크기"],
      ],

      // 기존 다운로드 URL 생성 로직을 그대로 사용한다.
      (attachment) => attachmentDownloadUrl(detail, attachment),
    ),
  ].filter(({ title, rows }) =>
    // 문서 표의 조회 실패만으로 섹션이 생기거나 기초금액 공개시각만 남는 경우를 막는다.
    (title !== "파일첨부" && title !== "경쟁적대화-첨부파일" && title !== "제안요청정보" && title !== "기초금액공개") ||
    rows.length > 0 || (title === "제안요청정보" && showProposalEvaluation));

  // 카탈로그 원본은 공통 표와 노출 대상인 연관정보를 카탈로그 상세 순서에 맞춰 배치한다.
  if (catalog) {
    // 보충 링크의 병합 위치를 유지하도록 공통 연관정보 후보를 넘긴다.
    const relations = groups.find(({ title }) => title === relatedNoticeSectionTitle);
    return getCatalogNoticeSections(payload, { fields, table, record }, tables, relations);
  }
  // 외자 화면은 일반 섹션 정의 대신 검증한 전용 순서를 사용하고 첨부·제안요청 표를 재사용한다.
  if (relationType === "foreignGoods") {
    // 외자 전용 본문 뒤에 관계 후보를 넘기고 실제 위치는 표시할 섹션을 기준으로 정한다.
    return [
      ...getForeignGoodsNoticeSections(payload, { fields, table, record }, openingResultPath, tables),
      movedNoticeRelationSection(relatedNotices, getForeignGoodsRelationFields(payload)),
    ];
  }
  // 리스의 장소·금리·품목과 진행현황을 원본 상세 순서로 표시한다.
  if (relationType === "lease") {
    // 기존 첨부와 개찰 결과를 유지하고 관련공고는 연관정보 후보에 전달한다.
    return [
      ...getLeaseNoticeSections(payload, { fields, table, record }, openingResultPath, tables),
      movedNoticeRelationSection(relatedNotices),
    ];
  }
  // 비축 전용 본문과 별도로 관련공고를 연관정보 후보에 전달한다.
  if (relationType === "reserve") {
    return [
      ...getReserveNoticeSections(payload, { fields, table, record }, openingResultPath, tables, documents?.reserveAttachmentNotice),
      movedNoticeRelationSection(relatedNotices),
    ];
  }

  // 필드 섹션과 표 섹션을 제목으로 합쳐 최종 표시 순서를 적용한다.
  // 공사 화면도 일정·기초금액·지명업체·연관정보·개찰·기본 첨부는 공용 빌더를 재사용한다.
  const constructionSections = construction ? getConstructionNoticeSections(payload, documents, { fields, table, record, displayValue }) : [];
  // 기술용역의 전용 필드와 평가 섹션은 업무별 모델에서 구성한다.
  const technicalServiceSections = technicalService
    ? getTechnicalServiceSections(payload, { fields, table, record, displayValue }) : [];
  // 공용 필드와 표의 후보를 같은 순서 결정 과정에 전달한다.
  const sharedCandidates = [...groups, ...tables];
  // 전용 유형에서 제목이나 필드 순서가 달라지는 후보만 조정한다.
  const sharedSections = sharedCandidates.flatMap<(typeof sharedCandidates)[number]>((section) => {
    // 기술용역 원본의 담당자 섹션 제목을 적용한다.
    if (technicalService && section.title === "기관담당자정보") return [{ ...section, title: "담당자정보" }];
    // 공사와 기술용역 원본은 발주계획을 사전규격보다 먼저 표시한다.
    if ((construction || technicalService) && section.title === relatedNoticeSectionTitle &&
      "relatedNotices" in section && section.relatedNotices)
      return [{ ...section, fields: [...section.fields].sort((a, b) =>
        Number(b.label === "발주계획번호") - Number(a.label === "발주계획번호")) }];
    // 공용 표시값과 기존 링크를 유지한다.
    return [section];
  });
  // 전용 섹션이 제목을 덮어쓰면 그 섹션의 표시 조건을 사용한다.
  const competitiveDialogueSections = competitiveDialogue
    ? getCompetitiveDialogueSections(payload, detail, evaluation, licenseShares)
    : [];
  // 전용 섹션이 공용 섹션과 같은 제목을 사용하면 원본 전용 필드 구성을 적용한다.
  const byTitle = new Map([...sharedSections, ...constructionSections, ...technicalServiceSections, ...competitiveDialogueSections]
    .map((section) => [section.title, section]));
  // 경쟁적대화가 일반 조달 상세로 들어오면 경쟁적대화 원본 순서를 우선 적용한다.
  const order = competitiveDialogue ? competitiveDialogueSectionOrder
    : construction ? constructionSectionOrder : technicalService ? technicalServiceSectionOrder : sectionOrder;
  // 유형별 순서에 있는 후보를 반환하고 최종 본문 판정은 공통 상세에 맡긴다.
  return order.flatMap((title) => {
    // 공용 또는 전용 모델에서 구성한 후보를 제목으로 조회한다.
    const section = byTitle.get(title);
    // 유형별 모델에 정의되지 않은 섹션은 후보에 추가하지 않는다.
    return section ? [section] : [];
  });
}

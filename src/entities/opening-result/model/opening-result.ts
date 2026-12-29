import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { isLeaseBusinessCode, privateNoticeBusinessCodes } from "@/shared/lib/g2b/g2b-business";
import type { NoticeKey } from "@/entities/notice/model/types";

// 목록에 저장할 공고별 한 행의 원본과 상세 조회용 분류번호다.
export type OpeningListEntry = {
  // 나라장터 목록 행을 수정 없이 보존한다.
  raw: Record<string, unknown>;
  // 원본과 다른 분류번호로 상세를 수집할 때만 지정한다.
  detailClassification?: string;
  // 강원랜드 보정 실패로 이 행의 상세 조회를 보류했는지 표시한다.
  detailUnavailable?: true;
};

export type OpeningResultKey = {
  number: string;
  revision: string;
  openingRevision: string;
};
export type OpeningResultStatus = "유찰" | "입찰취소" | "재입찰" | "개찰완료";
export type OpeningResultEndpoint =
  | "selectOnbsRsltFbid"
  | "selectOnbsRsltRbid"
  | "selectOnbsRsltSbidGods"
  | "selectOnbsRsltSbidSrvc"
  | "selectOnbsRsltSbidCstn"
  | "selectOnbsRsltSbidFrcp"
  | "selectOnbsRsltSbidLase"
  | "selectOnbsRsltSbidRsrv";

/** 연계기관 개찰 조회와 공고 관계 저장에 각각 사용하는 공고 식별자다. */
export type LinkedOpeningIdentity = {
  // 외부 API가 요청받는 자체 공고번호와 원본 차수다.
  source: NoticeKey;
  // 저장소와 관계에서 사용하는 현재 수집 공고번호와 정규화된 차수다.
  storage: NoticeKey;
};

// status/endpoint는 이전에 저장된 유찰 query에는 없으므로 선택 필드로 둔다.
export type OpeningResultQuery = OpeningResultKey & {
  classification: string;
  businessCode: string;
  status?: OpeningResultStatus;
  endpoint?: OpeningResultEndpoint;
  // 연계기관 자체번호와 원본 차수로 외부 API를 조회하고 기본 키로 결과를 저장한다.
  linkedSource?: NoticeKey;
};

/** 개찰결과 화면 상단에 표시하는 공지사항 게시글. */
export type OpeningResultNotice = {
  bbsNo: string;
  pstNo: string;
  inptDt: string;
  pstNm: string;
};

/** 복수예비가격 및 예정가격 API 원본 응답. 화면 표시 여부와 무관하게 보존한다. */
export type OpeningResultPrice = {
  pbancInfo: Record<string, unknown>;
  bsisAmtInfo: Record<string, unknown> | null;
  pcspInfo: Record<string, unknown> | null;
  plrlRsvePrceCalcInfo: Record<string, unknown> | null;
  rsvePrceList: Record<string, unknown>[];
};

/** 적격심사 팝업의 공고와 업체별 판정 API 원본. 표시 모델은 별도로 구성한다. */
export type QualificationReview = {
  bidResponse: Record<string, unknown> & { bidPbanc: Record<string, unknown> };
  judgmentResponse: Record<string, unknown> & { qlemRsltJdgmntList: Record<string, unknown>[] };
};

/** 같은 개찰차수의 분류별 결과와 선택적으로 수집한 적격심사 자료. */
export type OpeningResultEntry = {
  query: OpeningResultQuery;
  detail: Record<string, unknown>;
  // 속성 없음은 미조회, null은 조회 불가 또는 0건이다.
  qualificationReview?: QualificationReview | null;
};

export type OpeningResult = OpeningResultKey & {
  collectedAt: string;
  // 기존 유찰 저장 자료의 { query, detail } 형태는 유지한다.
  results: OpeningResultEntry[];
  // undefined: 미조회, null: 조회 완료·공지 없음, 객체: 표시할 공지
  notice?: OpeningResultNotice | null;
  // undefined: 미조회. 조회 성공 시 원본 가격 응답을 보존한다.
  price?: OpeningResultPrice;
};

const statusByCode: Record<string, OpeningResultStatus> = {
  입160004: "개찰완료",
  입160010: "개찰완료",
  입160005: "유찰",
  입160006: "재입찰",
  입160012: "입찰취소",
};

function revision(value: unknown) {
  const text = String(value ?? "");
  return /^\d{1,3}$/.test(text) ? text.padStart(3, "0") : undefined;
}

/** 원본 개찰결과 JS의 fnInitView 분기에 대응하는 API를 선택한다. */
export function openingResultEndpoint(
  status: OpeningResultStatus,
  businessCode: string,
): OpeningResultEndpoint | undefined {
  if (status === "유찰" || status === "입찰취소") return "selectOnbsRsltFbid";
  if (status === "재입찰") return "selectOnbsRsltRbid";
  if (businessCode === "01" || businessCode === "03")
    return "selectOnbsRsltSbidGods";
  if (businessCode === "05") return "selectOnbsRsltSbidSrvc";
  if (businessCode === "07") return "selectOnbsRsltSbidCstn";
  if (businessCode === "02" || businessCode === "2" || businessCode === "04")
    return "selectOnbsRsltSbidFrcp";
  // 리스의 세 업무 코드는 같은 낙찰 개찰결과 API를 사용한다.
  if (isLeaseBusinessCode(businessCode))
    return "selectOnbsRsltSbidLase";
  if (businessCode === "12" || businessCode === "13")
    return "selectOnbsRsltSbidRsrv";
  return undefined;
}

/** 저장된 구형 유찰 query를 포함해 조회 API를 판정한다. */
export function resolveOpeningResultEndpoint(
  query: OpeningResultQuery,
): OpeningResultEndpoint | undefined {
  if (query.status)
    return openingResultEndpoint(query.status, query.businessCode);
  // 구형 데이터에는 status가 없으며 기존 모델은 유찰만 저장했다.
  return query.endpoint ?? "selectOnbsRsltFbid";
}

/**
 * 진행현황의 상태와 공고·개찰 식별자를 검증해 분류별 개찰 조회 조건을 만든다.
 * @param row 원본 진행현황을 공통 상태 필드에 맞춘 행.
 * @param notice 검증된 공고 식별자와 업무구분.
 * @param linkedIdentity 연계기관 조회에 사용하는 자체번호·원본 차수 및 저장 키.
 * @returns 기존 상태·식별자 조건을 충족하는 조회 조건 또는 undefined.
 */
export function openingResultQuery(
  row: Record<string, unknown>,
  notice: Record<string, unknown>,
  linkedIdentity?: LinkedOpeningIdentity,
): OpeningResultQuery | undefined {
  // 취소된 분류에는 개찰 상세 요청을 보내지 않는다.
  if (row.bidClsfYn === "Y") return;
  // 상태 코드가 기존 개찰 가능 상태 중 하나인지 확인한다.
  const status =
    typeof row.bidPgstCd === "string" ? statusByCode[row.bidPgstCd] : undefined;
  // 코드가 존재하는데 미지원이면 상태명으로 임의 대체하지 않는다.
  const resolvedStatus =
    status ??
    (row.bidPgstCd == null && row.bidPgstNm === "유찰" ? "유찰" : undefined);
  // 개찰 대상을 판정할 수 없는 행은 조회 조건에서 제외한다.
  if (!resolvedStatus) return;

  // 연계기관 자체번호에는 원본과의 일치 조건을 적용하고 일반 공고번호는 기존 형식대로 검증한다.
  const number = linkedIdentity ? linkedIdentity.source.number : g2bNumber(row.bidPbancNo);
  // 비교할 공고 차수와 조회에 사용할 개찰차수를 세 자리로 맞춘다.
  const noticeRevision = revision(row.bidPbancOrd);
  const openingRevision = revision(row.bidPrgrsOrd);
  // 분류와 업무구분을 요청 본문에 넣을 문자열로 준비한다.
  const classification = String(row.bidClsfNo ?? "");
  const businessCode = String(notice.prcmBsneSeCd ?? "");
  // 같은 공고의 행이며 공고·개찰차수, 분류번호와 업무코드가 유효할 때만 조회한다.
  if (
    !number ||
    (linkedIdentity ? row.bidPbancNo !== number : number !== notice.bidPbancNo) ||
    !noticeRevision ||
    noticeRevision !== revision(linkedIdentity?.source.revision ?? notice.bidPbancOrd) ||
    !openingRevision ||
    !/^\d+$/.test(classification) ||
    !/^\d{1,2}$/.test(businessCode)
  )
    return;
  // 화면과 기존 저장 자료의 상태별 API 구분을 유지하며 민간의 HTTP 요청은 별도로 선택한다.
  const endpoint = openingResultEndpoint(resolvedStatus, businessCode);
  // 민간 전용 API가 처리하는 상태도 기존 상태와 필수 필드 검증을 모두 거쳐야 한다.
  if (!endpoint && !privateNoticeBusinessCodes.has(businessCode)) return;
  // 개찰차수와 분류를 보존하고 연계기관의 조회 키와 저장 키를 함께 전달한다.
  return {
    number: linkedIdentity?.storage.number ?? number,
    revision: linkedIdentity?.storage.revision ?? noticeRevision,
    openingRevision,
    classification,
    businessCode,
    status: resolvedStatus,
    endpoint,
    ...(linkedIdentity ? { linkedSource: linkedIdentity.source } : {}),
  };
}

/**
 * 상세 응답 유형에 맞는 공고 맵과 진행현황 배열을 선택한다.
 * @param payload 검증된 공고 상세 응답.
 * @param workProgress 상세 대신 사용할 업무진행 행. 빈 배열도 우선한다.
 * @param linkedIdentity 연계기관의 원본 및 저장 식별자.
 * @returns 공고 식별 정보와 공통 검사에 사용할 진행현황.
 */
function openingProgress(
  payload: Record<string, unknown>,
  workProgress?: readonly unknown[],
  linkedIdentity?: LinkedOpeningIdentity,
) {
  // 연계기관은 통합 상세에서, 일반 및 나머지 전용 공고는 기존 상세 맵에서 비교할 업무코드와 식별값을 읽는다.
  const notice = (linkedIdentity ? payload.dlUntyBidPbancM : payload.dmItemMap ?? payload.dlBidPbancM) as Record<string, unknown> | undefined;
  // 리스 전용 응답은 외자와 달리 dlBidPgstL에 개찰대상 진행현황을 제공한다.
  const rows = workProgress ?? (!payload.dmItemMap && isLeaseBusinessCode(notice?.prcmBsneSeCd)
    ? payload.dlBidPgstL : payload.dlBidBasePgstL);
  // 누락되거나 형식이 다른 진행현황은 조회 후보가 없는 배열로 반환한다.
  return { notice, rows: Array.isArray(rows) ? rows : [] };
}

/**
 * 현재 공고에서 제외 표시된 유효한 개찰분류가 있는지 검사한다.
 * @param payload 업무별 공고 원본.
 * @param workProgress 상세 대신 사용할 업무진행 원본 행.
 * @param linkedIdentity 연계기관의 조회 및 저장 식별자.
 * @returns 현재 공고 소속의 유효한 Y 분류가 한 건이라도 있으면 참.
 */
export function hasExcludedOpeningClassification(
  payload: Record<string, unknown>,
  workProgress?: readonly unknown[],
  linkedIdentity?: LinkedOpeningIdentity,
): boolean {
  // 기존 상세 수집과 동일한 공고 및 진행현황 출처를 확인한다.
  const { notice, rows } = openingProgress(payload, workProgress, linkedIdentity);
  // 공고 식별을 검증할 수 없으면 목록을 요청하지 않는다.
  if (!notice) return false;
  // 유효한 대상 하나가 확인되면 이후 행은 확인할 필요가 없다.
  for (const row of rows) {
    // 형식이 잘못된 행과 개찰제외 표시가 없는 행은 건너뛴다.
    if (!row || typeof row !== "object" || Array.isArray(row) || row.bidClsfYn !== "Y") continue;
    // 업무진행에는 다른 업무의 행이 섞일 수 있어 현재 공고 업무와 비교한다.
    if (workProgress && row.prcmBsneSeCd !== notice.prcmBsneSeCd) continue;
    // 실제 결과 상태는 목록에서 판단하므로 유찰 코드로 공통 식별자 검사만 실행한다.
    if (openingResultQuery({ ...row, bidClsfYn: "N", bidPgstCd: "입160005" }, notice, linkedIdentity))
      return true;
  }
  // 현재 공고의 제외 분류가 없으므로 기존 상세 조회 경로를 사용한다.
  return false;
}

/**
 * 공고의 진행현황 행에서 업무별 상세 맵을 사용해 개찰 조회 조건을 구성한다.
 * @param payload 공고의 식별자와 상세 진행현황을 담은 원본.
 * @param workProgress 상세 진행현황 대신 재사용할 업무진행 행. 빈 배열은 조회 대상이 없음을 뜻한다.
 * @param linkedIdentity 전용 상세 검증을 통과한 연계기관 자체번호·원본 차수와 현재 공고의 저장 키.
 * @param listed 공통 목록에서 검증한 행. 진행현황에서 조회 조건을 만들지 못한 분류를 보완한다.
 * @returns 개찰차수와 분류 기준으로 중복을 제거한 조회 조건.
 */
export function openingResultQueries(
  payload: Record<string, unknown>,
  workProgress?: readonly unknown[],
  linkedIdentity?: LinkedOpeningIdentity,
  listed?: ReadonlyMap<string, OpeningListEntry>,
) {
  // 업무별 원본에서 공고 식별 정보와 진행행을 같은 기준으로 읽는다.
  const { notice, rows } = openingProgress(payload, workProgress, linkedIdentity);
  // 같은 개찰차수와 분류가 반복될 때 한 번만 조회할 수 있게 조건을 모은다.
  const queries = new Map<string, OpeningResultQuery>();
  // 비교할 공고 정보가 없으면 진행현황과 목록의 공고 일치를 검증할 수 없다.
  if (!notice) return [];
  // 진행 목록의 각 행에서 현재 공고에 속한 유효한 개찰 조회 조건만 수집한다.
  for (const row of rows) {
    // 진행 행 형식이 잘못된 자료는 필드 검증에 넘기지 않는다.
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    // 재사용하는 업무진행 행의 업무구분과 상태코드를 확인한 뒤 공통 조회 조건에 적용한다.
    const progress = row as Record<string, unknown>;
    if (workProgress && (progress.prcmBsneSeCd !== notice.prcmBsneSeCd ||
        typeof progress.bidPgst !== "string" || !/^입160\d{3}$/.test(progress.bidPgst))) continue;
    // 원본을 보존하면서 상태 필드 이름만 기존 상세 진행현황 형식에 맞춘다.
    const normalized = workProgress ? { ...progress, bidPgstCd: progress.bidPgst } : progress;
    // 검증된 기존 조회 조건을 차수와 분류별로 먼저 보존한다.
    const query = openingResultQuery(normalized, notice, linkedIdentity);
    if (query)
      queries.set(`${query.openingRevision}/${query.classification}`, query);
  }
  // 제외된 행과 진행현황에 아예 없던 분류를 검증된 개찰 목록에서 보완한다.
  for (const { raw } of listed?.values() ?? []) {
    // 다른 업무구분의 목록 행은 현재 공고의 상세에 연결하지 않는다.
    if (raw.prcmBsneSeCd !== notice.prcmBsneSeCd) continue;
    // 목록의 상태명을 상세 조회가 지원하는 상태 코드로 변환한다.
    const code = Object.keys(statusByCode).find((key) => statusByCode[key] === raw.bidPgstCd);
    // 지원하지 않는 상태는 목록에만 보존한다.
    if (!code) continue;
    // 목록 원본을 보존하면서 공통 함수로 공고·개찰차수와 분류를 다시 검증한다.
    const query = openingResultQuery({ ...raw, bidClsfYn: "N", bidPgstCd: code }, notice, linkedIdentity);
    // 유효한 공고와 분류만 기존 조회 조건에 합친다.
    if (!query) continue;
    // 이미 상세 조회가 예정된 차수·분류에는 기존 진행현황 조건을 사용한다.
    const id = `${query.openingRevision}/${query.classification}`;
    if (!queries.has(id)) queries.set(id, query);
  }
  // 차수별 개찰 조회를 시작할 수 있도록 중복 제거가 끝난 조건을 반환한다.
  return [...queries.values()];
}

/** 개찰차수별로 조회 조건을 묶는다. */
export function groupOpeningResultQueries(queries: OpeningResultQuery[]) {
  const groups = new Map<string, OpeningResultQuery[]>();
  for (const query of queries) {
    const group = groups.get(query.openingRevision);
    if (group) group.push(query);
    else groups.set(query.openingRevision, [query]);
  }
  return groups;
}

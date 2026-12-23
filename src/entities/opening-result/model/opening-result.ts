import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { isLeaseBusinessCode } from "@/shared/lib/g2b/g2b-business";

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

// status/endpoint는 이전에 저장된 유찰 query에는 없으므로 선택 필드로 둔다.
export type OpeningResultQuery = OpeningResultKey & {
  classification: string;
  businessCode: string;
  status?: OpeningResultStatus;
  endpoint?: OpeningResultEndpoint;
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

/** 입찰진행현황 한 행에서 조회 가능한 개찰결과 조건을 추출한다. */
export function openingResultQuery(
  row: Record<string, unknown>,
  notice: Record<string, unknown>,
): OpeningResultQuery | undefined {
  if (row.bidClsfYn === "Y") return;
  const status =
    typeof row.bidPgstCd === "string" ? statusByCode[row.bidPgstCd] : undefined;
  // 코드가 존재하는데 미지원이면 상태명으로 임의 대체하지 않는다.
  const resolvedStatus =
    status ??
    (row.bidPgstCd == null && row.bidPgstNm === "유찰" ? "유찰" : undefined);
  if (!resolvedStatus) return;

  const number = g2bNumber(row.bidPbancNo);
  const noticeRevision = revision(row.bidPbancOrd);
  const openingRevision = revision(row.bidPrgrsOrd);
  const classification = String(row.bidClsfNo ?? "");
  const businessCode = String(notice.prcmBsneSeCd ?? "");
  if (
    !number ||
    number !== notice.bidPbancNo ||
    !noticeRevision ||
    noticeRevision !== revision(notice.bidPbancOrd) ||
    !openingRevision ||
    !/^\d+$/.test(classification) ||
    !/^\d{1,2}$/.test(businessCode)
  )
    return;
  const endpoint = openingResultEndpoint(resolvedStatus, businessCode);
  if (!endpoint) return;
  return {
    number,
    revision: noticeRevision,
    openingRevision,
    classification,
    businessCode,
    status: resolvedStatus,
    endpoint,
  };
}

/**
 * 공고의 진행현황 행에서 업무별 상세 맵을 사용해 개찰 조회 조건을 구성한다.
 * @param payload 공고의 식별자와 상세 진행현황을 담은 원본.
 * @param catalogProgress 카탈로그 수집에서 이미 확보한 업무진행 행. 빈 배열은 조회 대상이 없음을 뜻한다.
 * @returns 개찰차수와 분류 기준으로 중복을 제거한 조회 조건.
 */
export function openingResultQueries(payload: Record<string, unknown>, catalogProgress?: readonly unknown[]) {
  // 전용 상세는 일반 맵 대신 dlBidPbancM에 공고의 식별값을 제공한다.
  const notice = (payload.dmItemMap ?? payload.dlBidPbancM) as Record<string, unknown> | undefined;
  // 리스 전용 응답은 외자와 달리 dlBidPgstL에 개찰대상 진행현황을 제공한다.
  const rows = catalogProgress ?? (!payload.dmItemMap && isLeaseBusinessCode(notice?.prcmBsneSeCd)
    ? payload.dlBidPgstL : payload.dlBidBasePgstL);
  const queries = new Map<string, OpeningResultQuery>();
  if (!notice || !Array.isArray(rows)) return [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    // 카탈로그 업무진행 행의 업무구분과 상태코드를 확인한 뒤 공통 조회 조건에 적용한다.
    const progress = row as Record<string, unknown>;
    if (catalogProgress && (progress.prcmBsneSeCd !== notice.prcmBsneSeCd ||
        typeof progress.bidPgst !== "string" || !/^입160\d{3}$/.test(progress.bidPgst))) continue;
    // 원본을 보존하면서 상태 필드 이름만 기존 상세 진행현황 형식에 맞춘다.
    const query = openingResultQuery(catalogProgress ? { ...progress, bidPgstCd: progress.bidPgst } : progress, notice);
    if (query)
      queries.set(`${query.openingRevision}/${query.classification}`, query);
  }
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

import { validateFilters } from "@/shared/ui/list-controls/model";
import type { ListFilter, ListFilterValues, ListOption } from "@/shared/ui/list-controls/model";
import type { CollectionListQuery, CollectionSearchParams } from "@/shared/model/g2b/collection-list-query";

export type NoticeSearchParams = CollectionSearchParams;

// 목록 카드와 조회 컨트롤에서 공고 유형에 관계없이 같은 금액 명칭을 사용한다.
export const noticeAmountLabel = "금액";

// 원본 또는 URL에 통화가 없을 때 적용하는 기본 통화다.
export const defaultNoticeCurrency = "KRW";

export const noticeSearchFields = [
  { value: "title", label: "공고명" },
  { value: "number", label: "공고번호" },
  { value: "agency", label: "수요기관" },
];

const sortFields = [
  ["posted", "공고게시일", "최신순", "오래된순"],
  ["submission", "입찰서 제출일", "최신순", "오래된순"],
  ["deadline", "입찰서 제출 종료일", "최신순", "오래된순"],
  ["title", "공고명", "내림차순", "오름차순"],
  ["budget", noticeAmountLabel, "내림차순", "오름차순"],
] as const;

export const noticeSortOptions = sortFields.flatMap(([field, label, desc, asc]) => [
  { value: `${field}-desc`, label: `${label} ${desc}` },
  { value: `${field}-asc`, label: `${label} ${asc}` },
]);

export type NoticeListQuery = CollectionListQuery;

/**
 * 서버가 제공한 참가가능지역·업무구분과 검색에 필요한 날짜·금액 범위를 필터로 정의한다.
 * @param regions 선택 가능한 참가가능지역과 상위 시·도 이름.
 * @param businesses 선택 가능한 공고 업무구분.
 * @returns 공고 목록의 필터 배치와 검증에 사용하는 정의 목록.
 */
export function noticeFilterDefinitions(regions: readonly string[], businesses: readonly ListOption[]): ListFilter[] {
  return [
    { id: "business", type: "multi-select", label: "업무구분", options: businesses },
    { id: "posted", type: "date-range", label: "공고게시일" },
    { id: "submission", type: "date-range", label: "입찰서 제출일(시작일)" },
    { id: "budget", type: "number-range", label: noticeAmountLabel },
    { id: "region", type: "multi-select", label: "참가 가능 지역", options: regions.map((region) => ({ value: region, label: region })) },
  ];
}

/**
 * 목록에서 선택한 통화 한 건을 읽고 값이 없으면 원화를 적용한다.
 * @param filters URL 또는 화면에서 구성한 공고 목록 필터.
 * @returns 통화 비교와 선택 표시에 사용하는 코드.
 */
export function selectedNoticeCurrency(filters: ListFilterValues): string {
  // 목록 필터 값의 배열 형식으로 전달된 단일 선택만 사용한다.
  return Array.isArray(filters.currency) ? filters.currency[0] ?? defaultNoticeCurrency : defaultNoticeCurrency;
}

/**
 * URL에서 지원하는 검색·필터·정렬만 읽고 잘못된 조건은 제외한다.
 * @param params 반복 파라미터를 포함한 목록 URL 조건.
 * @param regions 목록에서 선택할 수 있는 지역.
 * @param businesses 목록에서 선택할 수 있는 업무구분.
 * @param currencies 같은 공개 범위에서 선택할 수 있는 저장 통화. 생략하면 원화만 사용한다.
 * @returns 페이지 이동과 저장소 조회에 쓰는 검증된 조건.
 */
export function parseNoticeListQuery(params: NoticeSearchParams, regions: readonly string[], businesses: readonly ListOption[], currencies: readonly string[] = [defaultNoticeCurrency]): NoticeListQuery {
  const single = (key: string) => typeof params[key] === "string" ? params[key] as string : undefined;
  const field = single("field");
  const sort = single("sort");
  const status = single("status");
  const page = Number(single("page"));
  const region = params.region;
  const business = params.business;
  // 금액 조건이 없어도 선택 가능한 코드는 보존해 이후 정렬과 범위 적용에 사용한다.
  const currency = single("currency");
  const { values } = validateFilters(noticeFilterDefinitions(regions, businesses), {
    business: Array.isArray(business) ? business : business ? [business] : [],
    posted: { from: single("postedFrom"), to: single("postedTo") },
    submission: { from: single("submissionFrom"), to: single("submissionTo") },
    budget: { from: single("budgetFrom"), to: single("budgetTo") },
    region: Array.isArray(region) ? region : region ? [region] : [],
  });
  return {
    status: status === "collected" || status === "uncollected" ? status : "total",
    search: { field: noticeSearchFields.some((item) => item.value === field) ? field : "title", query: single("q")?.trim() ?? "" },
    // 원화는 기본값으로 복원할 수 있어 필터 상태에서 생략한다.
    filters: currency && currency !== defaultNoticeCurrency && currencies.includes(currency)
      ? { ...values, currency: [currency] } : values,
    sort: noticeSortOptions.some((item) => item.value === sort) ? sort : "posted-desc",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

/**
 * 목록 이동에서 적용된 조건을 유지하도록 URL을 만들고 기본 조건은 생략한다.
 * @param path 공고 목록 경로.
 * @param query 현재 목록의 검증된 검색·필터·정렬·페이지 조건.
 * @returns 목록 경로와 기본값을 제외한 쿼리 문자열.
 */
export function noticeListHref(path: string, query: NoticeListQuery): string {
  const params = new URLSearchParams();
  if (query.status !== "total") params.set("status", query.status);
  if (query.search.field !== "title") params.set("field", query.search.field);
  if (query.search.query) params.set("q", query.search.query);
  for (const id of ["posted", "submission", "budget"]) {
    const range = query.filters[id];
    if (!range || !("from" in range || "to" in range)) continue;
    if (range.from !== undefined) params.set(`${id}From`, String(range.from));
    if (range.to !== undefined) params.set(`${id}To`, String(range.to));
  }
  for (const id of ["business", "region"]) {
    const selected = query.filters[id];
    if (Array.isArray(selected)) for (const value of selected) params.append(id, value);
  }
  // 금액 범위와 별도로 통화 선택을 직렬화하여 목록 이동과 상세 복귀 시에도 유지한다.
  const currency = selectedNoticeCurrency(query.filters);
  // 원화는 URL을 생략해도 동일한 조건으로 복원한다.
  if (currency !== defaultNoticeCurrency) params.set("currency", currency);
  if (query.sort !== "posted-desc") params.set("sort", query.sort);
  if (query.page > 1) params.set("page", String(query.page));
  const serialized = params.toString();
  return serialized ? `${path}?${serialized}` : path;
}

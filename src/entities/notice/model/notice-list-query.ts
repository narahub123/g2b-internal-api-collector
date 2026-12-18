import { validateFilters } from "@/shared/ui/list-controls/model";
import type { ListFilter, ListFilterValues, ListOption } from "@/shared/ui/list-controls/model";
import type { CollectionListQuery, CollectionSearchParams } from "@/shared/model/g2b/collection-list-query";

export type NoticeSearchParams = CollectionSearchParams;

// 금액 필터와 정렬에서 공고 유형에 관계없이 같은 명칭을 사용한다.
export const noticeAmountLabel = "금액";

// 원본 또는 기존 저장값에 통화가 없을 때 적용하는 통화다.
export const defaultNoticeCurrency = "KRW";

// 선택하지 않은 정렬이나 사용할 수 없는 금액 정렬 대신 기본 게시일 최신순을 사용한다.
export const defaultNoticeSort = "posted-desc";

// 특정 통화가 있어야 사용할 수 있는 정렬 옵션이다.
export const noticeAmountSorts: readonly string[] = ["budget-asc", "budget-desc"];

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
 * 목록에서 선택한 통화 한 건을 읽어 전체 조회와 구분한다.
 * @param filters URL 또는 화면에서 구성한 공고 목록 필터.
 * @returns 선택된 통화 코드. 모든 통화 조회에는 undefined를 반환한다.
 */
export function selectedNoticeCurrency(filters: ListFilterValues): string | undefined {
  // 목록 필터 값의 배열 형식으로 전달된 단일 선택만 사용한다.
  return Array.isArray(filters.currency) ? filters.currency[0] : undefined;
}

/**
 * 통화 간 금액을 함께 비교하지 않도록 모든 통화에서 금액순을 기본 정렬로 바꾼다.
 * @param sort 현재 정렬 또는 사용자가 선택한 정렬.
 * @param currency 선택한 통화 코드. 모든 통화이면 undefined다.
 * @returns 해당 통화 조건에서 사용할 정렬.
 */
export function noticeSortForCurrency(sort: string, currency?: string): string {
  // 특정 통화가 있거나 금액과 관계없는 정렬이면 기존 정렬을 유지한다.
  return !currency && noticeAmountSorts.includes(sort) ? defaultNoticeSort : sort;
}

/**
 * 통화가 변경되면 이전 통화에서 적용한 금액 범위를 버리고 첫 페이지 조건을 구성한다.
 * @param query 현재 검색·필터·정렬을 담은 공고 목록 조건.
 * @param currency 다음 통화 코드. 모든 통화로 전환할 때는 생략한다.
 * @returns 기존 검색과 금액 외 필터를 유지하고 통화·정렬·페이지를 갱신한 조건.
 */
export function changeNoticeListCurrency(query: NoticeListQuery, currency?: string): NoticeListQuery {
  // 적용된 금액 범위와 이전 통화를 제외한 조건을 다음 조회에 전달한다.
  const { budget: _budget, currency: _currency, ...filters } = query.filters;
  // 특정 통화에서는 정렬을 유지하고 모든 통화에서는 금액순을 기본 정렬로 바꾼다.
  return { ...query, filters: currency ? { ...filters, currency: [currency] } : filters,
    sort: noticeSortForCurrency(query.sort, currency), page: 1 };
}

/**
 * URL에서 지원하는 검색·필터·정렬만 읽고 잘못된 조건은 제외한다.
 * @param params 반복 파라미터를 포함한 목록 URL 조건.
 * @param regions 목록에서 선택할 수 있는 지역.
 * @param businesses 목록에서 선택할 수 있는 업무구분.
 * @param currencies 같은 공개 범위에서 선택할 수 있는 저장 통화. 생략하면 원화만 선택할 수 있다.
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
  // 현재 공개 범위의 통화만 독립 필터로 적용하며 URL에 값이 없거나 잘못되면 모든 통화를 조회한다.
  const requestedCurrency = single("currency");
  // 명시적으로 선택한 원화도 다른 통화와 동일하게 상태에 기록한다.
  const currency = requestedCurrency && currencies.includes(requestedCurrency) ? requestedCurrency : undefined;
  const { values } = validateFilters(noticeFilterDefinitions(regions, businesses), {
    business: Array.isArray(business) ? business : business ? [business] : [],
    posted: { from: single("postedFrom"), to: single("postedTo") },
    submission: { from: single("submissionFrom"), to: single("submissionTo") },
    // 모든 통화에서는 URL에 남아 있는 금액 경계를 무시한다.
    ...(currency && { budget: { from: single("budgetFrom"), to: single("budgetTo") } }),
    region: Array.isArray(region) ? region : region ? [region] : [],
  });
  return {
    status: status === "collected" || status === "uncollected" ? status : "total",
    search: { field: noticeSearchFields.some((item) => item.value === field) ? field : "title", query: single("q")?.trim() ?? "" },
    // 모든 통화는 선택 조건을 생략하며 금액순은 특정 통화에서만 유지한다.
    filters: currency ? { ...values, currency: [currency] } : values,
    sort: noticeSortForCurrency(noticeSortOptions.some((item) => item.value === sort) ? sort : defaultNoticeSort, currency),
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
  // 날짜 범위는 통화와 독립적으로 유지하고 금액 범위는 특정 통화에서만 기록한다.
  const currency = selectedNoticeCurrency(query.filters);
  for (const id of ["posted", "submission", "budget"]) {
    // 통화를 해제하면서 이전 금액 조건이 URL에 남지 않도록 한다.
    if (id === "budget" && !currency) continue;
    const range = query.filters[id];
    if (!range || !("from" in range || "to" in range)) continue;
    if (range.from !== undefined) params.set(`${id}From`, String(range.from));
    if (range.to !== undefined) params.set(`${id}To`, String(range.to));
  }
  for (const id of ["business", "region"]) {
    const selected = query.filters[id];
    if (Array.isArray(selected)) for (const value of selected) params.append(id, value);
  }
  // 금액 범위와 별도로 통화를 기록하여 원화 선택과 모든 통화 조회를 구분한다.
  if (currency) params.set("currency", currency);
  // 모든 통화에 적용할 수 없는 금액순과 기본 정렬은 URL에서 생략한다.
  const sort = noticeSortForCurrency(query.sort, currency);
  if (sort !== defaultNoticeSort) params.set("sort", sort);
  if (query.page > 1) params.set("page", String(query.page));
  const serialized = params.toString();
  return serialized ? `${path}?${serialized}` : path;
}

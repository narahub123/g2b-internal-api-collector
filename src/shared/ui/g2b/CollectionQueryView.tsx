"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import type { ListFilterValues, ListOption } from "@/shared/ui/list-controls/model";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import {
  contractRequestFilters,
  contractRequestListHref,
  contractRequestSearchFields,
  contractRequestSortOptions,
} from "@/entities/contract-request/model/contract-request-list-query";
import { orderPlanFilters, orderPlanListHref, orderPlanSearchFields, orderPlanSortOptions } from "@/entities/order-plan/model/order-plan-list-query";
import {
  noticeFilterDefinitions,
  noticeListHref,
  noticeSearchFields,
  noticeSortOptions,
  changeNoticeListCurrency,
  noticeAmountSorts,
  selectedNoticeCurrency,
} from "@/entities/notice/model/notice-list-query";
import { collectionListHref, type CollectionListQuery } from "@/shared/model/g2b/collection-list-query";
import { priorSpecListControls } from "@/entities/prior-spec/model/prior-spec-list-query";
import { openingResultListControls } from "@/entities/opening-result/model/opening-result-list-query";
import { contractListControls } from "@/entities/contract/model/contract-list-query";
import { ListView } from "@/shared/ui/list-controls/ListView";

// 각 업무의 검색 항목과 필터 정의는 해당 업무 모듈이 소유한다.
const listControls = {
  "prior-specs": priorSpecListControls,
  "opening-results": openingResultListControls,
  contracts: contractListControls,
};

// Select에서 모든 통화를 실제 저장 통화 코드와 구분하는 값이다.
const allCurrencies = "all-currencies";

/**
 * 업무별 조회 조건을 URL로 이동시키고 공통 목록에 서버에서 조회한 결과를 표시한다.
 * @param props 공통 목록의 조회 조건, 페이지 정보와 업무별 필터 선택지.
 * @param props.persistentParams 탭 선택처럼 조건 변경, 페이지 이동, 전체 초기화에도 유지할 URL 값.
 * @returns 현재 URL 조건과 서버 조회 결과가 연결된 공통 목록.
 */
export function CollectionQueryView({ path, query, totalPages, persistentParams, children, ...options }: {
  path: string;
  query: CollectionListQuery;
  totalPages: number;
  persistentParams?: Record<string, string>;
  children: ReactNode;
} & ({ section: "notices"; regions: string[]; currencies: string[] } | { section: "order-plans" | "contract-requests" | keyof typeof listControls }) & { businesses: ListOption[] }) {
  const router = useRouter();
  const config = options.section === "notices"
    ? { href: noticeListHref, fields: noticeSearchFields, sort: noticeSortOptions, filters: noticeFilterDefinitions(options.regions, options.businesses) }
    : options.section === "contract-requests"
      ? { href: contractRequestListHref, fields: contractRequestSearchFields, sort: contractRequestSortOptions, filters: contractRequestFilters(options.businesses) }
      : options.section === "order-plans"
        ? { href: orderPlanListHref, fields: orderPlanSearchFields, sort: orderPlanSortOptions, filters: orderPlanFilters(options.businesses) }
        : { href: collectionListHref, ...listControls[options.section](options.businesses) };
  const href = (nextQuery?: CollectionListQuery) => {
    const listHref = nextQuery ? config.href(path, nextQuery) : path;
    if (!persistentParams) return listHref;

    const params = new URLSearchParams(listHref.split("?")[1]);
    for (const [key, value] of Object.entries(persistentParams)) params.set(key, value);
    return `${path}?${params}`;
  };
  const apply = (changes: Partial<CollectionListQuery>) => {
    router.push(href({ ...query, ...changes, page: 1 }));
  };
  // 통화는 숫자 범위 폼 바깥에서 즉시 적용하며 폼에는 검증할 필터만 넘긴다.
  const { currency: currencyFilter, ...noticeRangeFilters } = query.filters;
  // 특정 통화가 있을 때만 같은 통화 안에서 금액을 비교할 수 있다.
  const activeCurrency = selectedNoticeCurrency(query.filters);
  // 입찰공고에서만 통화를 제공하며 선택할 때 적용된 금액 범위를 지우고 첫 페이지로 이동한다.
  const currencyControl = options.section === "notices" ? (
    <Select value={activeCurrency ?? allCurrencies} onValueChange={(currency) => {
      // 모든 통화는 URL에서 생략하며 개별 통화는 명시적으로 전달한다.
      apply(changeNoticeListCurrency(query, currency === allCurrencies ? undefined : currency));
    }}>
      {/* 입력 경계가 어느 통화에 적용되는지 표시하고 키보드로 통화를 선택할 수 있게 한다. */}
      <SelectTrigger aria-label="금액 통화"><SelectValue /></SelectTrigger>
      {/* 같은 공개 범위에서 조회한 통화만 옵션에 넣는다. */}
      <SelectContent>
        {/* 통화 조건을 해제하는 기본 옵션을 맨 위에 둔다. */}
        <SelectItem value={allCurrencies}>모든 통화</SelectItem>
        {options.currencies.map((currency) => <SelectItem key={currency} value={currency}>{currency}</SelectItem>)}
      </SelectContent>
    </Select>
  ) : undefined;
  /**
   * 범위와 다른 필터를 적용하면서 입찰공고에서 별도로 선택한 통화를 유지한다.
   * @param filters 폼에서 검증한 필터 조건.
   */
  function applyFilters(filters: ListFilterValues) {
    // 금액 입력값은 그대로 전달하고 현재 통화가 지정된 공고 목록에서만 통화를 합친다.
    apply({ filters: options.section === "notices" && currencyFilter ? { ...filters, currency: currencyFilter } : filters });
  }

  return (
    <ListView
      controlsLabel="검색·필터·정렬"
      onReset={() => router.push(href())}
      search={{ fields: config.fields, defaultField: "title", value: query.search, onSubmit: (search) => apply({ search }) }}
      filters={{
        filters: config.filters,
        value: options.section === "notices" ? noticeRangeFilters : query.filters,
        onApply: applyFilters,
        // 통화 변경 때 편집 중인 금액 경계도 지우고 모든 통화에서는 금액 입력을 비활성화한다.
        ...(options.section === "notices" && {
          numberRangeControl: { id: "budget", scope: activeCurrency ?? allCurrencies, disabled: !activeCurrency, content: currencyControl },
          // 필터만 지우며 검색과 비금액 정렬은 유지하고 금액순만 기본 정렬로 되돌린다.
          onReset: () => apply(changeNoticeListCurrency({ ...query, filters: {} })),
        }),
      }}
      sort={{
        options: config.sort, value: query.sort, onChange: (sort) => apply({ sort }),
        // 다른 업무의 정렬 옵션은 기존 동작을 유지한다.
        disabledValues: options.section === "notices" && !activeCurrency ? noticeAmountSorts : undefined,
      }}
      pagination={{ page: query.page, totalPages, hrefForPage: (page) => href({ ...query, page }) }}
    >
      {children}
    </ListView>
  );
}

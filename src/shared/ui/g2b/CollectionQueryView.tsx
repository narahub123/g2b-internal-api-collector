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
  defaultNoticeCurrency,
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
  // 통화만 바뀌면 범위 입력의 폼 키가 유지되어 편집 중인 최소·최대 금액도 보존된다.
  const { currency: currencyFilter, ...noticeRangeFilters } = query.filters;
  // 입찰공고에서만 통화 선택을 제공하며, 변경 즉시 기존 범위를 유지한 채 첫 페이지를 조회한다.
  const currencyControl = options.section === "notices" ? (
    <Select value={selectedNoticeCurrency(query.filters)} onValueChange={(currency) => {
      // 기본값은 URL에서 생략하고 선택한 외화만 별도의 조회 조건으로 전달한다.
      apply({ filters: currency === defaultNoticeCurrency ? noticeRangeFilters : { ...noticeRangeFilters, currency: [currency] } });
    }}>
      {/* 입력 경계가 어느 통화에 적용되는지 표시하고 키보드로 통화를 선택할 수 있게 한다. */}
      <SelectTrigger aria-label="금액 통화"><SelectValue /></SelectTrigger>
      {/* 같은 공개 범위에서 조회한 통화만 옵션에 넣는다. */}
      <SelectContent>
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
        // 금액 입력과 한 줄에 통화를 표시하고 필터 초기화 때 기본 통화로 돌아간다.
        ...(options.section === "notices" && { numberRangeControls: { budget: currencyControl }, onReset: () => apply({ filters: {} }) }),
      }}
      sort={{ options: config.sort, value: query.sort, onChange: (sort) => apply({ sort }) }}
      pagination={{ page: query.page, totalPages, hrefForPage: (page) => href({ ...query, page }) }}
    >
      {children}
    </ListView>
  );
}

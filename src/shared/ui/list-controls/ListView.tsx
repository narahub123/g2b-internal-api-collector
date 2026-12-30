"use client";

import { useId, useState, useRef, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/shared/ui/accordion";
import { Button } from "@/shared/ui/button";
import { ListFilters } from "./ListFilters";
import { ListCursorPagination, ListPagination } from "./ListPagination";
import { ListSearch } from "./ListSearch";
import { ListSort } from "./ListSort";

type ListViewProps = {
  search?: ComponentProps<typeof ListSearch>;
  filters?: Omit<ComponentProps<typeof ListFilters>, "formId">;
  sort?: ComponentProps<typeof ListSort>;
  pagination?: ComponentProps<typeof ListPagination> | (ComponentProps<typeof ListCursorPagination> & { mode: "cursor" });
  controlsLabel?: string;
  onReset?: () => void;
  fillHeight?: boolean;
  scrollResetKey?: number;
  children: ReactNode;
};

/**
 * 검색·정렬, 필터, 결과, 페이지 이동 순서로 목록의 공통 배치를 적용한다.
 * 좁은 화면에서는 조작부가 줄바꿈되며, 설정이 없거나 옵션이 빈 조작부는 공간을 차지하지 않는다.
 * @param props.children 업무별 결과 목록과 빈 결과·로딩 등 목록 상태를 표시할 영역.
 * @param props.pagination 호출부에서 조회한 페이지 정보와 이동 링크 생성 함수 또는 화면 내 이동 콜백.
 * @param props.controlsLabel 지정하면 검색·필터·정렬을 처음에는 닫힌 아코디언에 표시한다.
 * @param props.onReset 전체 조회 조건을 기본값으로 되돌리는 콜백. 편집 중인 입력도 함께 지운다.
 */
export function ListView({ search, filters, sort, pagination, controlsLabel, onReset, fillHeight, scrollResetKey, children }: ListViewProps) {
  const [resetVersion, setResetVersion] = useState(0);
  const filterFormId = useId();
  const showSearch = search && search.fields.length > 0;
  const showSort = sort && sort.options.length > 0;
  const contentRef = useRef<HTMLDivElement>(null);

  // 표시 페이지가 변경되면 본문 내부 스크롤을 초기화한다.
  useLayoutEffect(() => {
    if (!fillHeight || scrollResetKey === undefined) return;

    contentRef.current?.scrollTo({ top: 0, behavior: "instant" });
  }, [fillHeight, scrollResetKey]);
  const showFilters = filters && filters.filters.length > 0;

  const controls = (showSearch || showSort || showFilters || onReset) && (
    <div className="grid min-w-0 gap-4">
      {(showSearch || showSort) && (
        <div className="flex flex-wrap items-center gap-2">
          {showSearch && <div className="min-w-0 grow"><ListSearch key={resetVersion} {...search} /></div>}
          {showSort && <div className="ml-auto"><ListSort {...sort} /></div>}
        </div>
      )}
      {showFilters && <ListFilters key={resetVersion} {...filters} formId={filterFormId} />}
      {(showFilters || onReset) && (
        <div className="flex flex-wrap justify-end gap-2">
          {showFilters && (
            <>
              <Button type="submit" form={filterFormId}>적용</Button>
              <Button type="reset" variant="outline" form={filterFormId}>
                {filters.resetLabel ?? (onReset ? "필터 초기화" : "초기화")}
              </Button>
            </>
          )}
          {onReset && (
            <Button type="button" variant="outline" onClick={() => {
              // URL이 이미 기본 상태인 경우에도 검색·필터의 미적용 입력을 폐기한다.
              setResetVersion((version) => version + 1);
              onReset();
            }}>전체 초기화</Button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className={`grid min-w-0 gap-4${fillHeight ? " min-h-0 grid-rows-[minmax(0,1fr)_auto]" : ""}`}>
      {controls &&
        (controlsLabel ? (
          <Accordion
            type="single"
            collapsible
            className="min-w-0 rounded-xl border bg-card px-4"
          >
            <AccordionItem value="controls">
              <AccordionTrigger heading="h2" className="hover:no-underline cursor-pointer">
                {controlsLabel}
              </AccordionTrigger>
              <AccordionContent>{controls}</AccordionContent>
            </AccordionItem>
          </Accordion>
        ) : (
          controls
        ))}
      <div ref={contentRef} className={`min-w-0${fillHeight ? " min-h-0 overflow-auto" : ""}`}>{children}</div>
      {pagination && ("mode" in pagination
        ? <ListCursorPagination {...pagination} />
        : <ListPagination {...pagination} />)}
    </div>
  );
}

"use client";

import { useId, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { ko } from "react-day-picker/locale";
import { Button } from "@/shared/ui/button";
import { Calendar } from "@/shared/ui/calendar";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { validateFilters } from "./model";
import type { ListFilter, ListFilterValues } from "./model";

type ListFiltersProps = {
  filters: readonly ListFilter[];
  value?: ListFilterValues;
  onApply: (value: ListFilterValues) => void;
  resetLabel?: string;
  formId?: string;
  // 숫자 범위 입력 옆에서 범위의 활성화와 초기화 시점을 제어하는 선택적 보조 컨트롤이다.
  numberRangeControl?: {
    // 보조 컨트롤을 붙일 숫자 범위 필드 ID.
    id: string;
    // 이 값이 바뀌면 해당 범위의 편집값과 검증 오류를 현재 적용값으로 교체한다.
    scope: string;
    // 보조 선택을 유지하면서 범위 입력만 비활성화한다.
    disabled: boolean;
    // 범위 입력 앞에 표시할 선택 UI.
    content: ReactNode;
  };
  // 범위 밖에서 관리하는 조건도 함께 초기화해야 하는 화면에서 사용한다.
  onReset?: () => void;
};

const emptyValues: ListFilterValues = {};

/**
 * 설정에 따라 날짜 범위, 숫자 범위와 다중 선택을 구성한다.
 * @param props.filters 각 필터의 고유 ID와 라벨, 다중 선택 옵션 또는 숫자 단위를 지정한다.
 * @param props.onApply 적용 시 검증된 조건을 전달한다. 초기화 시에는 빈 객체를 전달한다.
 * @param props.formId 외부 버튼에서 적용·초기화를 실행할 때 연결할 폼 ID. 지정하면 내부 버튼을 생략한다.
 * @param props.numberRangeControl 숫자 범위 입력과 함께 표시할 선택적 보조 컨트롤.
 * @param props.onReset 지정하면 기본 초기화 대신 호출하여 화면에서 관리하는 조건도 초기화한다.
 * @returns 필터가 설정되어 있으면 연결된 입력 폼을, 없으면 null을 반환한다.
 */
export function ListFilters({ filters, value = emptyValues, onApply, resetLabel = "초기화", formId, numberRangeControl, onReset }: ListFiltersProps) {
  if (!filters.length) return null;

  // 관리하는 범위는 폼 내부에서 별도로 초기화하여 다른 필터의 편집값을 유지한다.
  const formKey = JSON.stringify(value, (key, field) => key === numberRangeControl?.id ? undefined : field);
  // 다른 적용값이 바뀌는 조회에서는 기존 방식대로 폼 전체를 다시 구성한다.
  return <FilterForm key={formKey} filters={filters} value={value} onApply={onApply} resetLabel={resetLabel}
    formId={formId} numberRangeControl={numberRangeControl} onReset={onReset} />;
}

/**
 * 필터 입력을 임시 보관하고 유효한 값만 적용하며 초기화 시 입력과 오류를 지운다.
 * @param props 필터 정의, 적용값, 폼 연결 정보와 적용·초기화 동작.
 * @returns 목록 필터 입력과 화면에서 추가한 숫자 범위 컨트롤을 담은 폼.
 */
function FilterForm({ filters, value, onApply, resetLabel, formId, numberRangeControl, onReset }: ListFiltersProps & {
  // 폼을 열 때 적용 상태를 초기 입력값으로 사용한다.
  value: ListFilterValues;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Parameters<typeof validateFilters>[1]>(value);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // 보조 선택과 적용된 경계를 함께 기억하여 범위 입력만 현재 조회 상태와 동기화한다.
  const rangeKey = numberRangeControl && JSON.stringify([numberRangeControl.scope, value[numberRangeControl.id]]);
  // 이전 렌더에서 사용한 범위 조건이다.
  const [previousRangeKey, setPreviousRangeKey] = useState(rangeKey);
  // 보조 선택이나 적용 범위가 바뀌면 해당 범위만 초기화하고 다른 편집값은 보존한다.
  if (numberRangeControl && previousRangeKey !== rangeKey) {
    // 갱신한 조건과 서버에서 적용한 범위를 다음 렌더에 사용한다.
    setPreviousRangeKey(rangeKey);
    update(numberRangeControl.id, value[numberRangeControl.id] ?? {});
  }

  /**
   * 해당 필터의 편집값을 교체하고 그 필터의 이전 오류를 지운다.
   * @param filterId 변경할 필터의 고유 ID.
   * @param value 화면에서 바꾼 편집값 또는 서버에서 적용한 값.
   */
  function update(filterId: string, value: typeof draft[string]) {
    setDraft((current) => ({ ...current, [filterId]: value }));
    setErrors((current) => {
      if (!Object.hasOwn(current, filterId)) return current;
      const next = { ...current };
      delete next[filterId];
      return next;
    });
  }

  return (
    <form
      id={formId}
      aria-label="목록 필터"
      className="grid min-w-0 gap-3"
      onReset={(event) => {
        event.preventDefault();
        setDraft({});
        setErrors({});
        // 추가 상태가 있는 화면은 해당 상태까지 초기화하고 기존 화면은 빈 필터를 적용한다.
        if (onReset) onReset();
        else onApply({});
      }}
      onSubmit={(event) => {
        event.preventDefault();
        // 입력이 비활성화된 숫자 범위는 포커스나 제출 진입점에 관계없이 검증 대상에서 제외한다.
        const activeFilters = numberRangeControl?.disabled
          ? filters.filter(({ id }) => id !== numberRangeControl.id) : filters;
        // 활성 필터만 검증하여 목록 조회에 전달한다.
        const result = validateFilters(activeFilters, draft);
        setErrors(result.errors);
        if (!Object.keys(result.errors).length) onApply(result.values);
      }}
    >
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        {filters.map((filter, index) => {
          const fieldId = `${id}-${index}`;
          const error = Object.hasOwn(errors, filter.id) ? errors[filter.id] : undefined;
          const errorId = error ? `${fieldId}-error` : undefined;
          const value = Object.hasOwn(draft, filter.id) ? draft[filter.id] : undefined;
          const range = value && !("length" in value) ? value : {};
          // 해당 숫자 범위에 연결된 보조 컨트롤과 입력 활성화 상태를 가져온다.
          const control = numberRangeControl?.id === filter.id ? numberRangeControl : undefined;

          return (
            <fieldset key={filter.id} className="grid min-w-0 gap-1.5" aria-describedby={errorId}>
              <legend className="mb-1.5 text-sm font-medium">{filter.label}</legend>
              {filter.type === "multi-select" ? (
                <MultiSelectFilter filter={filter} selected={Array.isArray(value) ? value : []} onChange={(next) => update(filter.id, next)} />
              ) : filter.type === "date-range" ? (
                <div className="flex flex-wrap gap-2">
                  <DateBoundary label={`${filter.label} 시작일`} placeholder="시작일" value={String(range.from ?? "")} errorId={errorId} onChange={(from) => update(filter.id, { ...range, from })} />
                  <DateBoundary label={`${filter.label} 종료일`} placeholder="종료일" value={String(range.to ?? "")} errorId={errorId} onChange={(to) => update(filter.id, { ...range, to })} />
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {/* 화면에 등록된 보조 컨트롤을 해당 숫자 범위 앞에 표시한다. */}
                  {control?.content}
                  {/* 보조 선택에 따라 두 경계를 사용하거나 비활성화한다. */}
                  <Input disabled={control?.disabled} type="text" inputMode="decimal" className="w-24" placeholder="최솟값" aria-label={`${filter.label} 최솟값`} aria-invalid={error ? true : undefined} aria-describedby={errorId} value={range.from ?? ""} onChange={(event) => update(filter.id, { ...range, from: event.target.value })} />
                  <Input disabled={control?.disabled} type="text" inputMode="decimal" className="w-24" placeholder="최댓값" aria-label={`${filter.label} 최댓값`} aria-invalid={error ? true : undefined} aria-describedby={errorId} value={range.to ?? ""} onChange={(event) => update(filter.id, { ...range, to: event.target.value })} />
                  {filter.unit && <span className="text-sm text-muted-foreground">{filter.unit}</span>}
                </div>
              )}
              {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error}</p>}
            </fieldset>
          );
        })}
      </div>
      {!formId && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="submit">적용</Button>
          <Button type="reset" variant="outline">{resetLabel}</Button>
        </div>
      )}
    </form>
  );
}

/** 시작일과 종료일을 독립적으로 선택하거나 해제해 한쪽 날짜만으로도 필터를 구성한다. */
function DateBoundary({ label, placeholder, value, errorId, onChange }: {
  label: string;
  placeholder: string;
  value: string;
  errorId?: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // 달력의 날짜를 현지 시각으로 읽어 UTC 변환으로 날짜가 바뀌지 않게 한다.
  const selected = value ? new Date(`${value}T00:00:00`) : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" aria-label={value ? `${label} ${value}` : label} aria-invalid={errorId ? true : undefined} aria-describedby={errorId}>
          <CalendarDays aria-hidden="true" />
          {value || placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={label} className="w-auto p-2">
        <Calendar
          mode="single"
          locale={ko}
          autoFocus
          selected={selected}
          defaultMonth={selected}
          onSelect={(date) => {
            const formatted = date
              ? [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-")
              : "";
            onChange(formatted);
            setOpen(false);
          }}
        />
        {value && <Button type="button" variant="ghost" size="sm" onClick={() => {
          onChange("");
          setOpen(false);
        }}>선택 해제</Button>}
      </PopoverContent>
    </Popover>
  );
}

/** 선택 목록을 펼친 상태에서 여러 값을 토글하고 버튼에는 현재 선택 개수를 표시한다. */
function MultiSelectFilter({ filter, selected, onChange }: {
  filter: Extract<ListFilter, { type: "multi-select" }>;
  selected: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const label = selected.length ? `${filter.label} ${selected.length}개 선택` : filter.label;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={!filter.options.length}>
          {label}
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={filter.label} className="max-h-[min(16rem,var(--radix-popover-content-available-height))] p-2">
        {filter.options.map(({ value, label }) => (
          <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md p-2 text-sm hover:bg-accent">
            <Checkbox
              checked={selected.includes(value)}
              onCheckedChange={(checked) => onChange(checked === true
                ? [...selected, value]
                : selected.filter((item) => item !== value))}
            />
            <span className="min-w-0 wrap-anywhere">{label}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

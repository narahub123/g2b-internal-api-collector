"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import type { ListOption } from "./model";

/**
 * 호출부가 제공한 정렬 기준과 방향을 한 옵션으로 표시하고, 선택 즉시 옵션 ID를 전달한다.
 * @param props.value 현재 적용된 정렬 옵션 ID. options에 포함된 값을 지정한다.
 * @param props.disabledValues 현재 목록 조건에서 선택할 수 없는 정렬 옵션 ID.
 */
export function ListSort({ options, value, onChange, disabledValues }: {
  options: readonly ListOption[];
  value: string;
  onChange: (value: string) => void;
  // 호출 화면이 지정할 때만 개별 옵션을 비활성화한다.
  disabledValues?: readonly string[];
}) {
  if (!options.length) return null;
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label="정렬"><SelectValue placeholder="정렬 선택" /></SelectTrigger>
      <SelectContent>
        {/* 현재 조건에서 사용할 수 없는 정렬도 선택지에 남겨 비활성 상태로 표시한다. */}
        {options.map(({ value, label }) => <SelectItem key={value} value={value} disabled={disabledValues?.includes(value)}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

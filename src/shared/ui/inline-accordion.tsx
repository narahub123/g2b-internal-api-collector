import type { ReactNode } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "./accordion";

// 상위 섹션과 별개로 열리는 한 개의 인라인 항목을 식별한다.
const inlineItemValue = "details";

/**
 * 필드 본문에서 짧은 제목으로 세부 내용을 펼치거나 접는다.
 * @param props 이미 표시용으로 변환된 제목 텍스트와 세부 본문.
 * @returns 초기 열림 설정을 적용하고 본문을 보존하는 독립 아코디언.
 */
export function InlineAccordion({
  title,
  children,
  defaultOpen = false,
}: {
  /** 기존 필드와 같은 크기로 표시할 펼침 제목이다. */
  title: string;
  /** 펼쳤을 때 제목 바로 아래에 배치할 내용이다. */
  children: ReactNode;
  /** 처음 표시할 때 펼치는 경우에만 활성화한다. */
  defaultOpen?: boolean;
}) {
  // 닫힌 상태에서는 본문을 화면에서 숨기되 기존 상세처럼 DOM에 유지한다.
  return (
    <Accordion
      type="single"
      collapsible
      defaultValue={defaultOpen ? inlineItemValue : undefined}
      className="[&>[data-slot=accordion-item]>[data-slot=accordion-content][data-state=closed]]:hidden"
    >
      {/* 필드 안에서 상위 아코디언의 여백과 구분선을 사용하지 않는다. */}
      <AccordionItem value={inlineItemValue} className="border-0">
        {/* 기존 필드의 글자 크기와 줄 높이를 유지하며 클릭 영역과 호버 배경을 제공한다. */}
        <AccordionTrigger
          heading="h4"
          className="w-full min-w-0 cursor-pointer items-center justify-between gap-4 p-2 text-sm font-normal leading-5 wrap-anywhere hover:bg-accent hover:no-underline"
        >
          {title}
        </AccordionTrigger>
        {/* 기존 펼침 본문과 같은 위쪽 간격을 적용한다. */}
        <AccordionContent forceMount className="pt-2 px-4 pb-0">
          {children}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

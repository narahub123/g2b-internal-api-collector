"use client";

import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { Accordion } from "@/shared/ui/accordion";
import { Button } from "@/shared/ui/button";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";

/** 진행현황 표의 조회 버튼과 개찰결과 아코디언을 연결하는 상태다. */
type OpeningResultDisclosureState = {
  // 조회 버튼이 제어하는 아코디언 영역의 접근성 식별자다.
  id: string;
  // 개찰결과 본문이 화면에 펼쳐져 있는지 나타낸다.
  open: boolean;
  // 표에서 개찰결과 본문을 열 때 호출한다.
  show: () => void;
};

// 한 공고의 조회 버튼들이 바로 아래 개찰결과의 열림 상태만 참조하게 한다.
const OpeningResultContext = createContext<OpeningResultDisclosureState | null>(null);

/**
 * 공고 상세의 현재 위치에서 진행현황 표와 개찰결과 아코디언을 연결한다.
 * @param props.children 조회 버튼을 포함하는 기존 입찰진행현황 표. 표가 없으면 생략한다.
 * @param props.panel 저장된 개찰결과 목록과 실패 안내를 포함한 결과 본문.
 * @returns 처음에는 개찰결과가 접힌 진행현황 영역.
 */
export function OpeningResultDisclosure({ children, panel }: { children?: ReactNode; panel: ReactNode }) {
  // 여러 공고 영역이 표시돼도 같은 문서에서 각 버튼의 제어 대상을 구분한다.
  const id = useId();
  // 제목과 표의 조회 버튼이 한 상태를 공유하도록 개찰결과의 열림을 관리한다.
  const [open, setOpen] = useState(false);

  /** 표의 버튼에서 개찰결과를 열고 네이티브 비활성화 상태를 적용한다. */
  function show() {
    // 열려 있는 본문을 다시 닫는 동작은 아코디언 제목이 담당한다.
    setOpen(true);
  }

  /**
   * 아코디언 제목이 변경한 열림 상태를 표의 버튼에도 반영한다.
   * @param value 열린 항목의 값. 접으면 빈 문자열이다.
   */
  function changeSection(value: string) {
    // 개찰결과 항목이 선택됐는지에 따라 본문 표시와 버튼 비활성화를 갱신한다.
    setOpen(value === "opening-results");
  }

  // 서버에서 전달한 표와 결과 본문을 기존 순서대로 배치한다.
  return (
    <OpeningResultContext.Provider value={{ id, open, show }}>
      {/* 표가 없는 공고에서는 이 자리 없이 개찰결과 제목만 표시한다. */}
      {children}
      {/* 별도의 단일 아코디언은 상위 공고 섹션의 열림 상태와 독립적으로 동작한다. */}
      <Accordion id={id} type="single" collapsible value={open ? "opening-results" : ""}
        onValueChange={changeSection} className={children ? "mt-4 border-t" : undefined}>
        {/* 제목을 동작 가능하게 유지해 사용자가 목록을 다시 접을 수 있게 한다. */}
        <DetailAccordionSection title="개찰결과" value="opening-results" heading={children ? "h3" : "h2"}>
          {panel}
        </DetailAccordionSection>
      </Accordion>
    </OpeningResultContext.Provider>
  );
}

/**
 * 진행현황 열에 개찰결과 영역을 여는 공용 버튼을 표시한다.
 * @returns 닫힌 개찰결과만 열 수 있는 버튼. 제어할 영역이 없으면 표시하지 않는다.
 */
export function OpeningResultDisclosureButton() {
  // 같은 진행현황 영역의 아코디언 상태와 열기 동작을 읽는다.
  const disclosure = useContext(OpeningResultContext);
  // 열 수 있는 영역 없이 렌더링된 경우 빈 동작을 노출하지 않는다.
  if (!disclosure) return null;
  // 펼쳐진 상태에서는 버튼만 잠그고 아코디언 제목의 접기 동작은 계속 제공한다.
  return (
    <Button type="button" variant="outline" size="sm" aria-expanded={disclosure.open}
      aria-controls={disclosure.id} disabled={disclosure.open} onClick={disclosure.show}>
      상세조회
    </Button>
  );
}

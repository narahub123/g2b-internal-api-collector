// 일반·공사·기술용역의 공동이행 면허 예외 안내에 쓰는 원문이다.
export const agreementNoticeText = "※ 본 건은 나라장터에 등록하지 않은 면허로도 공동이행 방식의 협정이 가능하나, 해당 협정서에 대한 유효성 여부는 공고 담당자가 직접 판정하므로\n협정서 작성 시 협정 면허에 대해서 공고 담당자에게 반드시 확인하여 입찰에 불이익을 당하지 않도록 유의하시기 바랍니다.";

// 인라인 업종제한 본문에 포함하는 공통 표의 표시 데이터다.
export type InlineNoticeTable = {
  /** 유형의 펼침 제목과 표의 접근성 이름이다. */
  title: string;
  /** 데이터 셀에 대응하는 열 제목이다. */
  columns: string[];
  /** 기존 표시 정책을 통과한 데이터 행과 대체 행이다. */
  rows: { value?: string; href?: string; colSpan?: number }[][];
  /** 이 제한 유형의 표 앞에 표시할 안내 문구다. */
  note?: string;
};

/**
 * 기존 업종제한사항 위치에 안내와 대응 표를 함께 표시할 필드를 만든다.
 * @param label 공고 유형에서 사용하던 업종제한사항 라벨.
 * @param summary 여러 유형에 공통으로 적용되는 기존 제한 안내.
 * @param tables 화면 조건을 적용한 제한 유형별 표와 별도 안내.
 * @returns 기존 필드 하나와 그 안에 표시할 유형별 표.
 */
export function inlineRestrictionFields(label: string, summary: string, tables: InlineNoticeTable[]) {
  // 대체 행을 포함해 실제 표시할 행이 있는 유형만 접이식 표로 사용한다.
  const inlineTables = tables.filter(({ rows }) => rows.length > 0);
  // 모든 유형을 한 필드에 두고 표가 없으면 기존 공통 안내를 접어서 표시한다.
  return [{ label, value: summary, accordionTitle: label, inlineTables }];
}

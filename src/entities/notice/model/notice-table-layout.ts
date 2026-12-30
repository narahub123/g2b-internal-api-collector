/** 두 행으로 표시하는 표의 첫 데이터 행에 적용할 셀 병합 정보다. */
export type NoticeTableLayout = {
  /** 순번을 제외한 첫 행의 열을 왼쪽부터 정의하며, 나머지 열은 둘째 행에 표시한다. */
  firstRow: readonly {
    /** 셀이 가로로 차지할 칸 수다. 생략하면 한 칸을 차지한다. */
    colSpan?: number;
    /** 두 행에서 같은 값을 공유하는 셀의 세로 병합 길이다. */
    rowSpan?: 2;
  }[];
};

// 일반물품은 분류를 세로로, 수요기관과 세부품명을 각각 세 칸씩 가로로 병합한다.
export const regularPurchaseItemLayout: NoticeTableLayout = {
  firstRow: [{ rowSpan: 2 }, { colSpan: 3 }, { colSpan: 3 }, {}, {}],
};

// 자체물품명은 세부품명과 납품일수 사이에 한 칸을 추가한다.
export const internalPurchaseItemLayout: NoticeTableLayout = {
  firstRow: [...regularPurchaseItemLayout.firstRow.slice(0, 3), {}, ...regularPurchaseItemLayout.firstRow.slice(3)],
};

// 경쟁적대화와 카탈로그는 수요기관·세부품명·납품장소를 첫 행에 표시한다.
export const dialogueAndCatalogPurchaseItemLayout: NoticeTableLayout = {
  firstRow: [{ colSpan: 3 }, { colSpan: 3 }, {}],
};

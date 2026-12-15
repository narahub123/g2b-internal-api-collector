// 저장 공고에서 안내 원문과 동적 표시값을 연결하는 판정 결과다.
export type NoticeGuidanceEntry =
  | { id: "private-tender" | "paper-company" | "kangwon-land" | "construction-check" | "construction-forfeiture" }
  | { id: "concern-items"; items: string[] }
  | { id: "safety-inspection"; organization: string };

// 부가 조회 실패를 정상 미표시 판정과 구분해 저장한다.
export type NoticeGuidanceResult = {
  /** 수집 시점에 표시 조건을 충족한 안내와 해당 본문 값이다. */
  entries: NoticeGuidanceEntry[];
  /** 판정 또는 입력값 확인에 실패한 조회 단계다. */
  failures: ("first-publication" | "concern-items" | "construction-check" | "safety-inspection")[];
};

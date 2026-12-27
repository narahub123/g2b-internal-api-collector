/** 응답 행의 원본 속성을 표시 변환 전까지 보존한다. */
export type EvaluationRow = Record<string, unknown>;

// 등록 건수 API의 네 유형을 공고 상세의 표시 순서로 정의한다.
export const noticeEvaluationKinds = [
  ["평010001", "정량적평가"],
  ["평010002", "정성적평가"],
  ["평010012", "가감점평가"],
  ["평010009", "주안점평가"],
] as const;

// 경쟁적대화 평가표는 정량과 정성 유형만 공개한다.
export const competitiveEvaluationKinds = noticeEvaluationKinds.filter(([code]) => code === "평010001" || code === "평010002");

/**
 * 경쟁적대화 원본의 단계별 평가표 공개 조건을 수집과 상세에서 같은 방식으로 적용한다.
 * @param step 확인할 평가단계.
 * @param basic 기본제안서 평가 단계의 원본 맵.
 * @param final 최종제안요청서 교부 원본 맵.
 * @returns 해당 단계의 평가시스템이 사용 중이고 최종 단계는 교부일시도 확인되면 참.
 */
export function competitiveEvaluationEnabled(step: "1" | "2", basic: EvaluationRow, final: EvaluationRow) {
  // 기본제안서의 평가표는 교부 여부와 독립적으로 공개한다.
  if (step === "1") return basic.evlSysUtztnYn === "Y";
  // 최종 평가표는 실제 교부와 해당 단계의 평가시스템 이용 조건을 모두 충족해야 한다.
  return final.evlSysUtztnYn === "Y" && typeof final.rfpDtbnDt === "string" && Boolean(final.rfpDtbnDt.trim());
}

/** 공고에 저장하는 단계별 평가표와 공고 차수 단위 공개 평가결과다. */
export type NoticeEvaluation = {
  // 낙찰방법 변경 후 이전 평가표가 섞이지 않도록 평가구분을 저장한다.
  category: string;
  // 조회 대상 단계의 등록 건수와 유형별 원본을 저장한다.
  stages: {
    // 원본 요청의 평가단계값이다.
    step: "1" | "2";
    // 단계별 평가결과 공개 조건을 통과한 경우에만 참이다.
    publicResult: boolean;
    // 각 유형의 등록 건수와 확인된 상세 원본이다.
    sheets: {
      // 원본 평가유형코드다.
      code: string;
      // 등록 건수다. 조회 실패 시 이전 건수로 보완할 수 있다.
      count?: number;
      // 상세 조회가 성공한 경우의 원본 응답이다.
      detail?: EvaluationRow;
      // 부분 실패를 정상 0건과 구분한다.
      failed?: true;
    }[];
  }[];
  // 한 공고번호·차수에 한 번 조회한 결과 원본이다.
  result?: EvaluationRow;
  // 현재 공개 조건에서 결과 요청이 실패했는지 나타낸다.
  resultFailed?: true;
};

/**
 * 실패한 평가 항목에만 동일 공고의 직전 성공 원본을 연결한다.
 * @param current 이번 요청의 대상 단계와 성공·실패 상태.
 * @param previous 같은 공고번호와 차수에 저장된 이전 원본.
 */
export function mergeNoticeEvaluation(current: NoticeEvaluation, previous: NoticeEvaluation | undefined) {
  // 낙찰방법의 평가구분이 일치하는 경우에만 이전 자료를 조회한다.
  if (!previous || current.category !== previous.category) return;

  // 이번에 조회 대상이 된 단계 안에서 실패한 유형만 복구한다.
  for (const stage of current.stages) {
    // 동일 단계로 수집한 원본을 찾는다.
    const saved = previous.stages.find(({ step }) => step === stage.step);
    // 성공한 0건이나 빈 상세에는 이전 값을 넣지 않는다.
    for (const sheet of stage.sheets) {
      // 실패한 유형 코드와 일치하는 데이터만 찾는다.
      const prior = sheet.failed ? saved?.sheets.find(({ code }) => code === sheet.code) : undefined;
      // 이번 건수가 확인되었으면 유지하고 실패한 상세만 이전 원본으로 보완한다.
      if (prior) {
        // 건수 조회가 실패했을 때만 이전 등록 건수를 사용한다.
        sheet.count ??= prior.count;
        // 확인된 이전 상세를 표시할 수 있도록 연결한다.
        sheet.detail = prior.detail;
      }
    }
  }

  // 공개 조건을 통과한 결과 요청에서 실패한 경우에만 이전 결과를 보완한다.
  if (current.resultFailed) current.result = previous.result;
}

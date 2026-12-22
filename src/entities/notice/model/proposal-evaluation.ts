import type { Notice } from "./types";

// 원본 배열은 분류 코드와 명칭을 모두 보존하며 저장 경로에서 공유한다.
export const assignmentResultKey = "evaluationCommitteeAssignments";

/**
 * 제안요청 상세 순서와 평가 자료 공개 조건에 사용하는 원본 맵을 읽는다.
 * @param proposal 기존 제안요청 상세 응답.
 * @returns 상세 응답의 제안요청 맵 또는 빈 맵.
 */
export function proposalRfp(proposal: NonNullable<Notice["documents"]>["proposal"]) {
  const value = proposal?.dlRfpM;
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

/**
 * 원본의 계약집행담당자 조건과 평가 자료별 공개 조건을 확인한다.
 * @param rfp 제안요청 상세의 원본 맵.
 * @returns 평가표와 평가위원 배정요청의 공개 여부.
 */
export function proposalEvaluationVisibility(rfp: Record<string, unknown>) {
  // 미지정 값도 원본 화면과 동일하게 담당자 조건을 통과한다.
  const eligible = rfp.ctrtImplPicYn == null || rfp.ctrtImplPicYn === "" || rfp.ctrtImplPicYn === "Y";
  return {
    evaluationTable: eligible && rfp.evstRlsYn === "Y",
    assignment: eligible && rfp.elmbAlotDmndWrtYn === "Y" && rfp.elmbAlotRlsYn === "Y",
  };
}

/**
 * 일반 공고 경로에서만 새 제안요청 표시 규칙을 적용한다.
 * @param documents 저장된 공고 상세의 문서 출처.
 * @returns 별도 상세 화면을 사용하는 유형을 제외한 일반 공고 여부.
 */
export function usesGeneralProposalDisplay(documents: Notice["documents"]) {
  return !documents?.foreignGoods && !documents?.lease && !documents?.reserve &&
    !documents?.technicalService && !documents?.construction && !documents?.linkedInstitution;
}

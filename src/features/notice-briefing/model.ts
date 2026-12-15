// 원본에서 등록 확인 시 보여주는 필드와 표시 순서를 유지한다.
const applicantLabels = {
  jbttlNm: "참가자 직책",
  prntNm: "참가자 성명",
  techQlfcCn: "참가자 기술자격",
  rprsvNm: "대표자명",
  etpsNm: "업체명",
} as const;

// 업무 오류 없이 응답을 받은 경우 Dialog에 표시하는 상태별 문구다.
export const briefingStatusLabel = {
  preparing: "설명회 참가업체 등록작업 중(공개 이전)",
  registered: "설명회 참가업체 등록 확인",
  unavailable: "표시할 참가조회 결과가 없습니다.",
} as const;

/** 현재 사용자의 등록 업체 선택지다. */
export type BriefingBusiness = {
  /** 하이픈 없이 보관한 사업자등록번호다. */
  number: string;
  /** 저장된 업체명이며 업체명이 확인되지 않으면 null이다. */
  name: string | null;
};

/** Dialog에 필요한 참가조회 표시 데이터다. */
export type BriefingResult = {
  /** 등록 공개 상태 또는 표시할 결과가 없는 상태다. */
  status: keyof typeof briefingStatusLabel;
  /** 원본에 값이 있는 업체신청정보의 표시 순서와 값이다. */
  fields: Array<{
    /** 업체신청정보 항목명이다. */
    label: string;
    /** 원본 문자열에서 바깥 공백을 정리한 표시값이다. */
    value: string;
  }>;
};

/**
 * 정상 업무 응답에서 등록 상태를 읽고 등록 확인 시에만 업체신청정보를 구성한다.
 * @param result 정상 업무 코드 검증을 통과한 응답의 결과 맵.
 * @returns 표시 상태와 실제 응답에 값이 있는 신청정보.
 */
export function toBriefingResult(result: unknown): BriefingResult {
  // 결과 맵 누락과 비정상 맵은 표시 가능한 결과가 없는 경우로 처리한다.
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { status: "unavailable", fields: [] };
  }

  // 응답 코드가 문자열이나 숫자로 제공되는 경우를 같은 상태로 처리한다.
  const detail = result as Record<string, unknown>;
  if (detail.table === 1 || detail.table === "1") return { status: "preparing", fields: [] };
  if (detail.table !== 3 && detail.table !== "3") return { status: "unavailable", fields: [] };

  // 등록 확인에서는 이름이 지정된 항목만 골라 값이 있는 순서대로 제공한다.
  const fields = Object.entries(applicantLabels).flatMap(([key, label]) => {
    // 누락된 값이나 공백만 있는 값은 항목 전체를 생략한다.
    const value = detail[key];
    return typeof value === "string" && value.trim() ? [{ label, value: value.trim() }] : [];
  });
  // 투찰제한 관련 원본 필드는 화면에 전달하지 않는다.
  return { status: "registered", fields };
}

import { decodeHTMLStrict } from "entities";
import type { NoticeKey } from "@/entities/notice";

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
  unregistered: "미등록",
  unconfirmed: "이 공고의 현장설명회 참가 등록 여부를 확인할 수 없습니다.",
  unavailable: "표시할 참가조회 결과가 없습니다.",
} as const;

// 제공된 나라장터 응답에서 의미를 확인한 문장과 공고문 확인 안내다.
const unrestrictedNotice = "이 공고 건은 설명회 참가여부로 투찰제한을 하지 않습니다";
const checkNotice = "현장설명회 참가 여부에 따른 투찰제한은 공고문을 확인해 주세요.";

/** 조회 대상의 업체를 특정하지 못했거나 반환 식별자가 다른 경우의 화면용 오류다. */
export class BriefingLookupError extends Error {
  /**
   * 원본 응답을 노출하지 않고 조회 실패의 종류와 사용자 안내를 전달한다.
   * @param status 업체 없음 또는 결과 검증 실패를 나타내는 HTTP 상태.
   * @param message 화면에 표시해도 되는 정제된 오류 안내.
   */
  constructor(readonly status: 404 | 502, message: string) {
    super(message);
  }
}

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
  /** 결과에서 확인된 투찰제한 안내 또는 공고문 확인 안내다. */
  bidRestrictionNotice?: string;
  /** 원본에 값이 있는 업체신청정보의 표시 순서와 값이다. */
  fields: Array<{
    /** 업체신청정보 항목명이다. */
    label: string;
    /** 원본 문자열에서 바깥 공백을 정리한 표시값이다. */
    value: string;
  }>;
};

/** 참가조회 응답이 동일한 공고와 업체의 자료인지 검사할 요청 식별자다. */
type BriefingLookupTarget = NoticeKey & {
  /** 업체 조회에서 확인해 참가조회 요청에 전달한 통합단체번호다. */
  groupNumber: string;
};

/**
 * 정상 업무 응답에서 등록 상태를 읽고 등록 확인 시에만 업체신청정보를 구성한다.
 * @param result 정상 업무 코드 검증을 통과한 응답의 결과 맵.
 * @param target 참가조회 요청에 사용한 공고번호, 차수와 통합단체번호.
 * @returns 표시 상태와 실제 응답에 값이 있는 신청정보.
 * @throws 반환 식별자가 요청한 공고나 업체와 일치하지 않는 경우.
 */
export function toBriefingResult(result: unknown, target: BriefingLookupTarget): BriefingResult {
  // 결과 맵 누락과 비정상 맵은 표시 가능한 결과가 없는 경우로 처리한다.
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { status: "unavailable", fields: [] };
  }

  // 응답 코드가 문자열이나 숫자로 제공되는 경우를 같은 상태로 처리한다.
  const detail = result as Record<string, unknown>;
  const preparing = detail.table === 1 || detail.table === "1";
  if (!preparing && detail.table !== 3 && detail.table !== "3") return { status: "unavailable", fields: [] };

  // 원본 메시지에서 확인된 문장만 판별하며 원문과 등록 여부 문구는 전달하지 않는다.
  const sentences = typeof detail.msg === "string" ? decodeHTMLStrict(detail.msg).split(/[.!?]/) : [];
  const bidRestrictionNotice = sentences.some((sentence) => sentence.trim() === unrestrictedNotice)
    ? `${unrestrictedNotice}.`
    : checkNotice;
  // 공개 이전에는 기존 상태를 유지하고 투찰제한 안내만 더한다.
  if (preparing) return { status: "preparing", fields: [], bidRestrictionNotice };

  // 차수의 앞자리 0을 유지한 채 요청과 응답 식별자를 비교한다.
  const returned = [detail.bidPbancNo, detail.bidPbancOrd, detail.etpsUntyGrpNo];
  const expected = [target.number, target.revision, target.groupNumber];
  // 누락된 식별자는 아래에서 따로 판정하고, 값이 있는 불일치는 오류로 처리한다.
  const supplied = returned.map((value) => value != null && (typeof value !== "string" || value.trim() !== ""));
  if (returned.some((value, index) => supplied[index] && value !== expected[index])) {
    throw new BriefingLookupError(502, "요청한 공고 및 업체와 일치하는 참가조회 결과를 받지 못했습니다. 다시 시도해 주세요.");
  }
  // 등록 확인에서는 이름이 지정된 항목만 골라 값이 있는 순서대로 제공한다.
  const fields = Object.entries(applicantLabels).flatMap(([key, label]) => {
    // 엔티티를 일반 텍스트로 디코딩한 뒤 공백만 남는 항목을 제외한다.
    const raw = detail[key];
    const value = typeof raw === "string" ? decodeHTMLStrict(raw).trim() : "";
    return value ? [{ label, value }] : [];
  });
  // 미등록 사례는 공고·업체 식별자와 업체신청정보가 모두 없는 형태로 한정한다.
  if (!supplied.some(Boolean) && !fields.length) return { status: "unregistered", fields: [], bidRestrictionNotice };
  // 부분 응답으로는 등록을 확인할 수 없으므로 신청정보도 함께 숨긴다.
  if (!supplied.every(Boolean) || !fields.length) return { status: "unconfirmed", fields: [], bidRestrictionNotice };
  // 일치한 공고와 업체의 신청정보만 등록 상태와 함께 전달한다.
  return { status: "registered", fields, bidRestrictionNotice };
}

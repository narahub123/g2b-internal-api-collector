import { NOTICE_ATTACHMENT_KIND_CODES } from "./attachment-kind-codes";
import { htmlAttachment, supportedFormats } from "./attachment-extraction";
import { proposalKinds } from "./proposal-attachment-kinds";

// 공고와 제안요청 문서의 원본 코드를 중복 없이 제공한다.
export const attachmentDocumentKinds = new Map<string, string>([
  ...proposalKinds,
  ...NOTICE_ATTACHMENT_KIND_CODES.map(({ code, name }) => [code, name] as const),
]);

// 문서 추출 형식과 원본 보관 형식을 설정에서 함께 선택할 수 있다.
export const attachmentFileFormats: readonly string[] = [...supportedFormats, htmlAttachment.format];

// 공용 설정에서 첨부파일 정책을 식별하는 키다.
export const attachmentExtractionKey = "attachment-extraction";

// 관리자에게 표시하는 공고서 쌍의 우선순위다.
export const noticeFilePreferenceLabels = {
  original: "원본 우선", pdf: "PDF 변환본 우선", smallest: "작은 파일 우선",
} as const;

/** 공고서 원본과 PDF 변환본 사이에서 선택할 수 있는 정책이다. */
export type NoticeFilePreference = keyof typeof noticeFilePreferenceLabels;

/** 자동 등록 조건과 공고서 쌍의 선택 정책이다. */
export type AttachmentExtractionSettingsValue = {
  /** 자동 등록을 실행할지 나타낸다. */
  enabled: boolean;
  /** 자동 등록을 허용한 문서 코드다. */
  documentKinds: string[];
  /** 자동 등록을 허용한 지원 확장자다. */
  fileFormats: string[];
  /** 기존 설정에 값이 없으면 원본을 우선한다. */
  noticeFilePreference: NoticeFilePreference;
};

/**
 * 제출하거나 저장한 우선순위가 지원되는지 확인한다.
 * @param value 폼 또는 설정에서 읽은 값.
 * @returns 지원되는 정책이면 참.
 */
export function isNoticeFilePreference(value: unknown): value is NoticeFilePreference {
  return typeof value === "string" && Object.hasOwn(noticeFilePreferenceLabels, value);
}

/**
 * 관리자 입력과 저장된 설정을 검사하고 중복 항목을 정리한다.
 * @param enabled 자동 등록 활성 여부.
 * @param documentKinds 원본 문서 코드 목록.
 * @param fileFormats 지원 확장자 목록.
 * @param noticeFilePreference 공고서 쌍의 정책이며 누락된 이전 설정에는 원본 우선을 적용한다.
 * @returns 유효한 설정 또는 유효하지 않을 때 undefined.
 */
export function parseAttachmentExtractionSettings(
  enabled: unknown, documentKinds: unknown, fileFormats: unknown, noticeFilePreference: unknown = "original",
): AttachmentExtractionSettingsValue | undefined {
  // 등록되지 않은 코드와 형식은 저장하거나 자동 판별에 사용하지 않는다.
  if (typeof enabled !== "boolean" || !Array.isArray(documentKinds) || !Array.isArray(fileFormats)
    || !documentKinds.every((code) => typeof code === "string" && attachmentDocumentKinds.has(code))
    || !fileFormats.every((format) => typeof format === "string" && attachmentFileFormats.includes(format))
    || !isNoticeFilePreference(noticeFilePreference)) {
    return undefined;
  }
  // 같은 항목을 여러 번 제출해도 한 번만 저장한다.
  return { enabled, documentKinds: [...new Set<string>(documentKinds)], fileFormats: [...new Set<string>(fileFormats)], noticeFilePreference };
}

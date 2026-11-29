import { NOTICE_ATTACHMENT_KIND_CODES } from "./attachment-kind-codes";
import { supportedFormats } from "./attachment-extraction";
import { proposalKinds } from "./proposal-attachment-kinds";

// 공고와 제안요청 문서의 원본 코드를 중복 없이 제공한다.
export const attachmentDocumentKinds = new Map<string, string>([
  ...proposalKinds,
  ...NOTICE_ATTACHMENT_KIND_CODES.map(({ code, name }) => [code, name] as const),
]);

// 기존 추출기가 지원하는 확장자만 설정에 제공한다.
export const attachmentFileFormats: readonly string[] = supportedFormats;

// 공용 설정에서 첨부파일 정책을 식별하는 키다.
export const attachmentExtractionKey = "attachment-extraction";

/** 자동 등록 활성 상태와 두 선택 목록이다. */
export type AttachmentExtractionSettingsValue = {
  /** 자동 등록을 실행할지 나타낸다. */
  enabled: boolean;
  /** 자동 등록을 허용한 문서 코드다. */
  documentKinds: string[];
  /** 자동 등록을 허용한 지원 확장자다. */
  fileFormats: string[];
};

/**
 * 관리자 입력과 저장된 설정을 검사하고 중복 항목을 정리한다.
 * @param enabled 자동 등록 활성 여부.
 * @param documentKinds 원본 문서 코드 목록.
 * @param fileFormats 지원 확장자 목록.
 * @returns 유효한 설정 또는 유효하지 않을 때 undefined.
 */
export function parseAttachmentExtractionSettings(
  enabled: unknown, documentKinds: unknown, fileFormats: unknown,
): AttachmentExtractionSettingsValue | undefined {
  // 등록되지 않은 코드와 형식은 저장하거나 자동 판별에 사용하지 않는다.
  if (typeof enabled !== "boolean" || !Array.isArray(documentKinds) || !Array.isArray(fileFormats)
    || !documentKinds.every((code) => typeof code === "string" && attachmentDocumentKinds.has(code))
    || !fileFormats.every((format) => typeof format === "string" && attachmentFileFormats.includes(format))) {
    return undefined;
  }
  // 같은 항목을 여러 번 제출해도 한 번만 저장한다.
  return { enabled, documentKinds: [...new Set<string>(documentKinds)], fileFormats: [...new Set<string>(fileFormats)] };
}

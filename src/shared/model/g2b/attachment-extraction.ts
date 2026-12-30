import { decodeHTMLStrict } from "entities";
import type { AttachmentDocument } from "./attachment-document";

/** 큐와 워커가 공유하는 형식 식별자, 결과 버전, 격리 실행 설정이다. */
export type AttachmentExtractor = {
  format: string;
  version: string;
  // 자식 진입점은 임시 원본 경로를 받아 IPC로 결과 또는 실패를 보낸다.
  entrypoint: string;
  // 활성화하면 --worker 모드로 실행하고 파일 경로와 요청 식별자를 IPC로 전달한다.
  reuseProcess?: boolean;
  maxBytes: number;
  timeoutMs: number;
  maxOldSpaceMiB: number;
};

/** 추출 자식 프로세스가 워커에 전달하는 IPC 결과다. */
export type AttachmentExtraction = {
  // 페이지 또는 문서 단위와 스키마 버전을 함께 전달한다.
  document: AttachmentDocument;
};

/** 상세 화면에서 저장 결과를 한 단위씩 조회하는 데 필요한 정보다. */
export type AttachmentPreview = { resultId: number; unitCount: number; signature: string; format: string };

/** 첨부 출처와 그룹 내 순번으로 저장 결과를 찾는다. */
export type AttachmentPreviewLookup = (
  source: string, group: string | undefined, seq: string,
) => AttachmentPreview | undefined;

// 원본 HTML 저장에 적용하는 형식, 재사용 버전과 최대 바이트 수다.
export const htmlAttachment = { format: "html", version: "original-1", maxBytes: 5 * 1024 * 1024 } as const;

/**
 * HTML 원본으로 처리할 파일인지 기존 확장자 판별 규칙으로 확인한다.
 * @param filename 첨부 목록에서 확인한 파일명.
 * @returns HTML 또는 HTM 확장자이면 참.
 */
export function isHtmlAttachment(filename: string) {
  // 대소문자를 정규화한 확장자에 두 표기를 허용한다.
  return ["html", "htm"].includes(attachmentNameParts(filename).extension);
}

// 동일 진입점을 사용해도 캐시와 화면에서는 원본 확장자를 구분한다.
export const supportedFormats: readonly string[] = [
  "pdf", "hwp", "hwpx", "hml", "hwpml", "xls", "xlsx", "docx", "pptx",
  "png", "jpg", "jpeg", "webp", "tif", "tiff", "gif", "bmp", "avif", "heic", "heif", "pcx", "dcx",
];
// 모든 Kordoc 지원 형식에 같은 자식 실행 경로와 자원 제한을 적용한다.
const extractors = new Map<string, AttachmentExtractor>(supportedFormats.map((format) => [format, {
  format,
  // 파서 또는 출력 방식이 바뀌면 저장 결과 재사용을 분리하도록 버전을 갱신한다.
  version: "kordoc/4.25.2 / document-v1",
  entrypoint: "scripts/attachment-kordoc-extract.cjs",
  // 여러 파일이 한 프로세스의 OCR 엔진을 재사용하도록 설정한다.
  reuseProcess: true,
  // 다운로드 단계에서 원본 크기를 50 MiB로 제한한다.
  maxBytes: 50 * 1024 * 1024,
  // 파싱이 끝나지 않으면 300초 뒤 자식 실행을 중단한다.
  timeoutMs: 300_000,
  maxOldSpaceMiB: 512,
}]));

/** 나라장터 표시 인코딩을 해제하고 파일명의 마지막 확장자만 소문자로 정규화한다. */
export function attachmentNameParts(filename: string) {
  const name = decodeHTMLStrict(filename);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot + 1).toLowerCase() }
    : { stem: name, extension: "" };
}

/** 첨부의 확장자에 등록된 추출기를 찾는다. 미등록 형식은 해시 확인만 수행한다. */
export function findAttachmentExtractor(filename: string) {
  return extractors.get(attachmentNameParts(filename).extension);
}

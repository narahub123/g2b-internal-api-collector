import { ATTACHMENT_DOWNLOAD_TIMEOUT_MS, ATTACHMENT_LEASE_RENEWAL_MS } from "@/shared/config/g2b-attachment-worker";
import { findAttachmentExtractor, supportedFormats } from "@/shared/model/g2b/attachment-extraction";

// 선점하기 전에는 파일 형식을 알 수 없으므로 지원 형식 중 가장 긴 제한을 반영한다.
const maximumExtractionMs = Math.max(0, ...supportedFormats.map((format) => findAttachmentExtractor(`file.${format}`)?.timeoutMs ?? 0));

/**
 * 파일 하나를 새로 선점할 수 있는 최소 Actions 잔여 시간을 계산한다.
 * @param observedCleanupMs 현재 실행에서 관측한 결과 저장과 정리의 최대 경과 시간.
 * @returns 다운로드·추출 제한과 정리 여유를 합한 밀리초.
 */
export function attachmentAdmissionBudgetMs(observedCleanupMs: number) {
  // 첫 파일 전에는 기존 실행권 갱신 주기를 사용하고 느린 정리가 관측되면 여유를 늘린다.
  return ATTACHMENT_DOWNLOAD_TIMEOUT_MS + maximumExtractionMs + Math.max(ATTACHMENT_LEASE_RENEWAL_MS, observedCleanupMs);
}

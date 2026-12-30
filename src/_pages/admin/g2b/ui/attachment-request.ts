"use server";

import { createHash, timingSafeEqual } from "node:crypto";
import { getG2bDatabase } from "@/server/g2b/repository";
import { dispatchPendingAttachments } from "@/features/download-g2b-attachment/server/attachment-actions";
import { openAttachmentQueue, type AttachmentOwner } from "@/server/g2b/repository/attachment-queue";
import { attachmentSelections, listAttachmentJobs } from "@/features/download-g2b-attachment/server/attachment-catalog";
import { readAttachmentExtractionSettings } from "@/server/g2b/repository/attachment-extraction-settings";
import { noticeFilePreferenceLabels } from "@/shared/model/g2b/attachment-extraction-settings";
import { decodeHTMLStrict } from "entities";
import { checkAdminAction } from "@/server/auth/business-access";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/** 관리자 토큰을 확인해 작업을 저장하고, 원격 모드에서는 대기 작업의 실행을 요청한다. */
export async function requestAttachment(owner: AttachmentOwner, id: string, _previous: string, form: FormData) {
  // 관리자 권한이 확인된 뒤에만 기존 수동 처리 토큰을 검사한다.
  const failure = await checkAdminAction();
  if (failure) return failure;
  const token = process.env.ATTACHMENT_MANUAL_TOKEN?.trim();
  const submitted = form.get("token");
  if (!token || typeof submitted !== "string" || !timingSafeEqual(digest(token), digest(submitted))) {
    return "관리자 토큰을 확인하세요.";
  }
  if (!["notices", "order-plans", "prior-specs"].includes(owner.section) || !/^[a-f0-9]{64}$/.test(id)) {
    return "첨부 요청 정보가 올바르지 않습니다.";
  }
  try {
    const files = await listAttachmentJobs(owner);
    if (!files.some((candidate) => candidate.id === id)) return "현재 다운로드 가능한 첨부를 찾을 수 없습니다.";
    // 비교 쌍이 있을 때만 설정을 읽고 화면과 같은 정책으로 수동 요청을 확인한다.
    const db = getG2bDatabase();
    const selections = await attachmentSelections(files, () => readAttachmentExtractionSettings(db));
    const selected = selections.find(({ file }) => file.id === id);
    if (!selected) return "현재 다운로드 가능한 첨부를 찾을 수 없습니다.";
    const { file, alternatives, preference, pairUnavailable } = selected;
    // 직접 호출도 화면과 같은 조건을 적용해 실행할 수 없는 파일을 등록하지 않는다.
    if (pairUnavailable) return "공고서 원본과 PDF 변환본 모두 추출할 수 없습니다.";
    if (alternatives.length) {
      const names = alternatives.map((alternative) => decodeHTMLStrict(alternative.filename)).join(", ");
      return preference ? `${noticeFilePreferenceLabels[preference]} 설정에 따라 ${names} 파일을 선택하세요.`
        : `대응 PDF를 선택하세요. ${names}`;
    }
    // 수동 요청은 자동 등록용 문서 코드와 주소 조회 함수를 저장하지 않는다.
    const { documentKind, resolve, ...jobInput } = file;
    const result = await openAttachmentQueue(db).enqueue(preference
      ? { ...jobInput, noticePreferenceResolved: true } : jobInput, true);
    const job = result?.job;
    // 원본 보관 결과는 문서 추출과 별도의 완료 상태로 알려준다.
    if (job?.resultId != null) return job.format === "html" ? "HTML 원본 저장 완료"
      : job.characterCount === 0 ? "텍스트 없음" : "추출 완료";
    if (job?.status === "succeeded") return `다운로드·해시 확인 완료 ${job.hash}`;
    if (job?.status === "running") return job.mode === "extract" ? "추출 요청 반영 · 처리 중" : "다운로드 처리 중";
    if (result?.shouldDispatch && process.env.ATTACHMENT_WORKER_MODE === "github-actions") {
      try {
        await dispatchPendingAttachments();
      } catch (error) {
        // 접수는 이미 확정됐다. 호출에 실패한 작업은 다음 예약 실행에서 처리한다.
        console.error("[첨부 워커 실행 요청]", error);
      }
    }
    return "수동 처리 대기";
  } catch (error) {
    console.error("[첨부 수동 등록]", error);
    return "첨부 작업을 등록하지 못했습니다.";
  }
}

import type { Notice } from "@/entities/notice";
import {
  listNoticeAttachmentCandidates,
  selectAttachmentRegistrationCandidates,
  type ListedFile,
} from "@/features/download-g2b-attachment/server/attachment-catalog";
import type { AttachmentRegistrationCandidate } from "@/server/g2b/repository/attachment-auto-registration";
import { attachmentNameParts } from "@/shared/model/g2b/attachment-extraction";
import { noticePairs } from "@/shared/model/g2b/notice-attachment-preference";
import { logNoticeQueueError } from "./notice-queue-diagnostics";

/** PDF 우선 판정에 참여하는 기존 큐의 공고 첨부 출처다. */
export type NoticeAttachmentPart = "body" | "proposal" | "posts" | "private-posts" | "base-posts" | "adjustment";

/** 이미 확보한 출처의 원본만 후보 구성기에 전달할 수 있게 한다. */
type AttachmentFragment = Partial<Pick<Notice, "documents" | "posts" | "privatePosts" | "baseAmount">>;

/**
 * 공고의 독립적인 첨부 출처 진행을 모아 PDF와 비PDF를 각각 등록한다.
 * @param notice 파일 ID와 공개 링크의 기준이 되는 검증된 공고 상세.
 * @param parts 이 공고에 적용되는 첨부 출처들.
 * @param publish 현재 실행권으로 후보를 DB에 등록하는 함수.
 * @returns 출처별 파일 전달, 완료 표시 및 등록 완료 대기 함수.
 */
export function createNoticeAttachmentProgress(notice: Notice, parts: readonly NoticeAttachmentPart[],
  publish: (files: readonly AttachmentRegistrationCandidate[]) => Promise<void>) {
  // 출처가 끝나기 전에도 수집한 파일은 ID별로 보관하며 분류 없는 PDF도 비교에 포함한다.
  const pending = new Set(parts);
  const candidates = new Map<string, ListedFile>();
  // 한 공고의 등록을 직렬화하고 DB 오류와 별개로 원본 수집을 이어간다.
  let writing = Promise.resolve();
  let incomplete = false;

  /**
   * 새로 판정된 첨부 후보를 직렬로 등록한다.
   * @param files 현재 단계에서 등록 가능한 첨부 후보.
   */
  function enqueue(files: readonly AttachmentRegistrationCandidate[]) {
    // 빈 목록에서는 DB 접근을 추가하지 않는다.
    if (!files.length) return;
    writing = writing.then(() => publish(files)).catch((error: unknown) => {
      // 공고 완료 경로에서 기존 후보 등록을 다시 시도할 수 있게 수집 성공 여부와 분리한다.
      logNoticeQueueError("register-early-attachments", error);
    });
  }

  return {
    /**
     * 출처에서 확보한 원본을 기존 후보 규칙에 적용하고 새 PDF를 즉시 넘긴다.
     * @param fragment 이미 조회한 첨부 원본만 포함하는 공고 일부.
     */
    report(fragment: AttachmentFragment) {
      try {
        // 최종 저장 경로와 같은 후보 구성으로 기존 식별자와 다운로드 조건을 보존한다.
        const files = listNoticeAttachmentCandidates({ ...notice, ...fragment,
          documents: { ...notice.documents, ...fragment.documents } });
        // 공고서 쌍은 본문 응답에서 한 번에 확보되므로 원본과 변환본을 함께 전달한다.
        const pairs = noticePairs(files);
        const ready = files.filter((file) => !candidates.has(file.id) &&
          (pairs.has(file.id) || attachmentNameParts(file.filename).extension === "pdf"));
        // 다음 단계에서 비PDF를 판정할 때는 완료한 출처의 전체 후보가 필요하다.
        for (const file of files) candidates.set(file.id, file);
        enqueue(selectAttachmentRegistrationCandidates(ready, true));
      } catch (error) {
        // 후보 구성 오류가 이후 비PDF 판단이나 원본 저장을 잘못 바꾸지 않게 한다.
        incomplete = true;
        logNoticeQueueError("build-early-attachments", error);
      }
    },
    /**
     * 더 이상 해당 출처에서 첨부가 나오지 않는다고 표시한다.
     * @param part 완료된 첨부 출처.
     * @param complete 조회가 정상 완료됐거나 파일이 없다고 확인했는지 여부.
     */
    finish(part: NoticeAttachmentPart, complete: boolean) {
      // 이미 처리한 출처의 중복 완료는 다른 출처의 순서에 영향을 주지 않는다.
      if (!pending.delete(part)) return;
      incomplete ||= !complete;
      // 조회 실패가 하나라도 있으면 비PDF는 기존 최종 등록 경로에 맡긴다.
      if (!pending.size && !incomplete) {
        const files = selectAttachmentRegistrationCandidates([...candidates.values()], true);
        enqueue(files.filter(({ format, noticePairId }) => format !== "pdf" && !noticePairId));
      }
    },
    /**
     * 독립 목록 조회의 성공·실패를 기록하면서 기존 호출자의 반환값을 보존한다.
     * @param part 조회 중인 출처.
     * @param request 현재 진행 중인 목록 조회.
     * @param fragment 성공한 목록을 기존 후보 구성용 원본 일부로 바꾸는 함수.
     * @returns 원래 목록 조회 결과.
     * @throws 원래 목록 조회가 실패한 경우.
     */
    async observe<T>(part: NoticeAttachmentPart, request: T | Promise<T>, fragment?: (value: T) => AttachmentFragment) {
      try {
        // 성공한 빈 결과도 완료로 처리하며, 필요한 경우 원본을 먼저 게시한다.
        const value = await request;
        if (fragment) this.report(fragment(value));
        this.finish(part, true);
        return value;
      } catch (error) {
        // 수집의 기존 오류 정책을 그대로 적용할 수 있도록 원래 오류를 전달한다.
        this.finish(part, false);
        throw error;
      }
    },
    /**
     * 실행권을 반환하기 전에 시작된 조기 등록을 마친다.
     * @returns 등록 성공 또는 오류 기록이 끝나면 완료되는 Promise.
     */
    flush() {
      return writing;
    },
  };
}

/** 공고의 첨부 출처별 진행 보고를 실행하는 핸들이다. */
export type NoticeAttachmentProgress = ReturnType<typeof createNoticeAttachmentProgress>;

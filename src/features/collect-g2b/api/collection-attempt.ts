import { AsyncLocalStorage } from "node:async_hooks";
import { getG2bRepository } from "@/server/g2b/repository";
import type { CollectionTarget } from "@/server/g2b/repository/collection-attempts";
import type { NoticeAttemptCompletion } from "@/server/g2b/repository/notice-queue-types";
import type { CollectionSaveEvidence } from "@/server/g2b/repository/collection-attempt-retention";
import type { AttachmentRegistrationCandidate } from "@/server/g2b/repository/attachment-auto-registration";
import { reportCollectionMaintenance } from "./notice-queue-diagnostics";
import { findMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { collectionError, collectionAsyncStep, collectionStep, describeCollectionError } from "@/shared/api/g2b/collection-diagnostic";

const activeAttempts = new Set<number>();
// 공고의 병렬 부가 수집도 같은 워커 Job에 연결한다.
const activeNoticeJob = new AsyncLocalStorage<{ id: number; attempts: NoticeAttemptCompletion[] }>();

/** 공고 실행 전체와 부가 수집을 같은 작업에 연결하고 종료 기록을 완료 트랜잭션에 전달한다. */
export function withNoticeAttemptCompletions<T>(id: number, attempts: NoticeAttemptCompletion[], execute: () => Promise<T>) {
  return activeNoticeJob.run({ id, attempts }, execute);
}

/**
 * 실제 외부 조회부터 저장까지 한 번의 시도로 기록한다.
 * @param target 수집 시도를 기록할 업무와 번호.
 * @param collect 원본을 저장하고 부가 조회 실패, 성공 저장 근거, 첨부 후보를 콜백으로 전달한다.
 * @param job 공고 워커의 작업 ID와 부분 실패 통지. 내부에서 실행하는 업무별 시도에도 ID를 전달한다.
 * @throws 수집 작업의 원래 오류 또는 수집 이력을 기록하지 못한 경우.
 */
export async function trackCollectionAttempt<Result>(
  target: CollectionTarget,
  collect: (recordFailure: (error: unknown) => void, recordSave: (evidence: CollectionSaveEvidence) => void,
    recordAttachments: (candidates: readonly AttachmentRegistrationCandidate[]) => void,
    recordWarning: (error: unknown) => void) => Promise<Result>,
  job?: { id: number; onPartialFailure: (error: unknown) => void },
) {
  let history: ReturnType<typeof getG2bRepository>["collectionAttempts"];
  let id: number;
  const context = activeNoticeJob.getStore();
  try {
    history = getG2bRepository().collectionAttempts;
    id = await history.start(target, context?.id ?? job?.id);
  } catch (error) {
    console.error("[수집 이력 시작 실패]", target.section, target.number,
      describeCollectionError(collectionError(error, { step: "저장소 수집 이력 시작" })));
    throw error;
  }
  activeAttempts.add(id);
  const partial: unknown[] = [];
  // 공고 완료 상태에 영향을 주지 않는 부가 실패를 별도로 보관한다.
  const warnings: unknown[] = [];
  // 실제 저장을 마친 수집 경로에서만 성공 정리 근거를 전달한다.
  let saved: CollectionSaveEvidence | undefined;
  // 성공 시도에서만 완료 처리로 전달할 첨부 후보를 보관한다.
  let attachmentCandidates: readonly AttachmentRegistrationCandidate[] | undefined;
  /**
   * 확정된 첨부 후보를 시도 종료까지 메모리에 보관한다.
   * @param candidates 수집 원본에서 구성한 자동 등록 후보.
   */
  const recordAttachments = (candidates: readonly AttachmentRegistrationCandidate[]) => {
    // 한 시도의 최종 원본에서 만든 목록을 사용한다.
    attachmentCandidates = candidates;
  };
  /**
   * 저장 호출이 성공했을 때 원본 키와 수집 시각을 종료 처리에 전달한다.
   * @param evidence 저장에 실제로 사용한 키와 시각.
   */
  const recordSave = (evidence: CollectionSaveEvidence) => {
    // 일부 자료라도 실패하면 종료 처리에서 성공 근거를 사용하지 않는다.
    saved = evidence;
  };
  /**
   * 기존 부분 실패로 처리할 부가 조회 오류를 기록한다.
   * @param error 조회 실패의 원인.
   */
  const recordFailure = (error: unknown) => {
    partial.push(error);
  };
  /**
   * 성공 종료에도 진단으로 남길 부가 조회 오류를 기록한다.
   * @param error 공고 저장과 완료 상태에 영향을 주지 않는 오류.
   */
  const recordWarning = (error: unknown) => {
    warnings.push(error);
  };
  /**
   * 워커는 종료 근거를 완료 트랜잭션에 넘기고 일반 경로는 즉시 기록한다.
   * @param status 시도에서 확정한 종료 상태.
   * @param error 사용자에게 표시할 실패 또는 보류 사유.
   * @param diagnostics 실패 분석에 필요한 구조화된 정보.
   * @param attachmentNumber 발주계획의 요청 번호와 실제 저장 번호가 다를 때 사용하는 원본 번호.
   * @throws 일반 종료 경로에서 상태 기록이나 정리가 실패한 경우.
   */
  const finish = async (status: NoticeAttemptCompletion["status"], error: string | null = null,
    diagnostics?: NoticeAttemptCompletion["diagnostics"], attachmentNumber?: string) => {
    // 부분 실패와 보류는 파일 등록으로 이어지지 않는다.
    const candidates = status === "succeeded" ? attachmentCandidates : undefined;
    if (context) {
      // 워커는 완료 트랜잭션에서 시도의 저장 근거를 함께 기록한다.
      context.attempts.push({ id, status, finishedAt: new Date().toISOString(), error, diagnostics, attachmentNumber, saved,
        attachmentCandidates: candidates });
    } else {
      // 일반 수집은 현재 종료 경로에서 원본과 시도 결과를 대조한다.
      await history.finish(id, status, error, diagnostics, attachmentNumber, saved, candidates);
    }
  };
  const finishFailure = async (error: unknown, errors: unknown[], status: "failed" | "deferred") => {
    if (!job && activeNoticeJob.getStore() === undefined) await reportCollectionMaintenance(error);
    const diagnostics = describeCollectionError(errors.length
      ? new AggregateError([...errors, error], "나라장터 수집 중 여러 작업이 실패했습니다.")
      : error);
    try {
      await finish(status, (findMaintenance(error)?.message ?? diagnostics.message)?.slice(0, 300), diagnostics);
    } catch (writeError) {
      console.error("[수집 실패 및 이력 저장 실패]", target.section, target.number, id, diagnostics,
        describeCollectionError(collectionError(writeError, { step: "저장소 수집 이력 종료" })));
    }
  };
  try {
    let result: Result;
    try {
      // 저장 결과를 수집 결과와 별도로 받아 기존 호출자 반환 형식을 유지한다.
      result = await collect(recordFailure, recordSave, recordAttachments, recordWarning);
    } catch (error) {
      await finishFailure(error, [...partial, ...warnings], findMaintenance(error) ? "deferred" : "failed");
      throw error;
    }
    if (partial.length) {
      const error = new AggregateError(partial, "일부 나라장터 자료를 수집하지 못했습니다.");
      await finishFailure(error, warnings, "failed");
      job?.onPartialFailure(error);
    } else {
      // 공고와 연결된 발주계획은 요청 번호 대신 나라장터가 응답한 번호로 저장될 수 있다.
      const attachmentNumber = target.section === "order-plans" && result && typeof result === "object" &&
        "number" in result && typeof result.number === "string" ? result.number : undefined;
      // 원본 저장 근거와 함께 경고 진단을 남기되 성공 완료 및 첨부 등록은 그대로 진행한다.
      const diagnostics = warnings.length ? describeCollectionError(warnings.length === 1 ? warnings[0] :
        new AggregateError(warnings, "일부 부가 자료를 조회하지 못했습니다.")) : undefined;
      await finish("succeeded", null, diagnostics, attachmentNumber);
    }
    return result;
  } finally {
    activeAttempts.delete(id);
  }
}

/**
 * 기존 자료 조회에 실패한 경우에만 시도 이력을 만들고 실패한 저장소 작업을 남긴다.
 * @throws 저장소 조회에서 발생한 원래 예외.
 */
export async function trackCollectionLookup<T>(target: CollectionTarget, label: string, read: () => Promise<T>, jobId?: number): Promise<T> {
  try {
    return await collectionAsyncStep(`저장소 ${label} 조회`, read);
  } catch (error) {
    try {
      await trackCollectionAttempt(target, async () => { throw error; }, jobId === undefined ? undefined : { id: jobId, onPartialFailure: () => {} });
    } catch (historyError) {
      if (historyError !== error) {
        console.error("[조회 실패 및 이력 기록 실패]", target.section, target.number,
          describeCollectionError(error), describeCollectionError(historyError));
      }
    }
    throw error;
  }
}

/**
 * 현재 프로세스가 실행 중인 시도를 확인해 재수집 요청의 중복 실행을 방지한다.
 */
export function isCollectionAttemptActive(id: number): boolean {
  return activeAttempts.has(id);
}

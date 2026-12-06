import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { getG2bDatabase } from "@/server/g2b/repository";
import { readAttachmentExtractionSettings } from "@/server/g2b/repository/attachment-extraction-settings";
import { openAttachmentQueue } from "@/server/g2b/repository/attachment-queue";
import { openAttachmentDispatch } from "@/server/g2b/repository/attachment-dispatch";
import { openNoticeAttachmentRuns } from "@/server/g2b/repository/notice-attachment-runs";
import { attachmentAdmissionBudgetMs } from "./attachment-cycle-budget";
import {
  ATTACHMENT_ADMISSION_TIMEOUT_MS,
  ATTACHMENT_DOWNLOAD_TIMEOUT_MS,
  ATTACHMENT_IDLE_POLL_MS,
  ATTACHMENT_LEASE_RENEWAL_MS,
} from "@/shared/config/g2b-attachment-worker";
import { listAttachmentJobs, preferredPdfFiles, resolveAttachmentJobDownload } from "./attachment-catalog";
import { findAttachmentExtractor, type AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { cleanAbandonedAttachments, runExtractionProcess, PermanentExtractionError, removeTemporaryAttachment, temporaryAttachmentPath } from "./extraction-process";

type Queue = ReturnType<typeof openAttachmentQueue>;
type Claim = NonNullable<Awaited<ReturnType<Queue["claim"]>>>;

class PermanentDownloadError extends Error {}

/**
 * 응답을 한 번 읽어 원본 전체의 SHA-256을 계산하고, 추출이 필요한 첨부만 임시 파일에 쓴다.
 * @param signal 다운로드 중단 신호. 중단 시 스트림과 파일 핸들을 닫는다.
 * @param expectedBytes 목록에 저장된 크기. 값이 있으면 잘린 응답을 거부한다.
 * @param temporary 추출기의 크기 제한과 임시 경로. 호출자가 작업 종료 후 파일을 제거한다.
 * @throws 중단, 읽기·쓰기 실패 또는 파일 크기 검증 실패를 전달한다.
 */
export async function hashAttachmentBody(body: ReadableStream<Uint8Array>, signal: AbortSignal,
  expectedBytes?: number, temporary?: { path: string; extractor: AttachmentExtractor }) {
  const hash = createHash("sha256");
  const reader = body.getReader();
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  let bytes = 0;
  let temporaryFile: Awaited<ReturnType<typeof open>> | undefined;
  try {
    signal.throwIfAborted();
    if (temporary) temporaryFile = await open(temporary.path, "wx", 0o600);
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (temporary && bytes > temporary.extractor.maxBytes) throw sizeLimitError(temporary.extractor);
      hash.update(value);
      if (temporaryFile) await temporaryFile.writeFile(value);
    }
    if (expectedBytes !== undefined && bytes !== expectedBytes) throw new Error("첨부 원본 크기가 목록과 다릅니다.");
    return hash.digest("hex");
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    await temporaryFile?.close();
  }
}

function sizeLimitError(extractor: AttachmentExtractor) {
  const limitMiB = extractor.maxBytes / (1024 * 1024);
  return new PermanentExtractionError(extractor.format.toUpperCase() + "가 " + limitMiB + " MiB 제한을 초과했습니다.");
}

async function processClaim(queue: Queue, claim: Claim, stopping: AbortSignal, resolveExtractor: typeof findAttachmentExtractor) {
  // 결과 기록과 임시 파일 정리 구간의 시작을 추출 구간과 분리한다.
  let cleanupStarted = 0;
  const heartbeat = new AbortController();
  const lost = new AbortController();
  // 다운로드 제한은 네트워크 단계에만 적용하고 자식 추출은 자체 제한을 적용한다.
  const lifecycle = AbortSignal.any([stopping, lost.signal]);
  const signal = AbortSignal.any([lifecycle, AbortSignal.timeout(ATTACHMENT_DOWNLOAD_TIMEOUT_MS)]);
  let temporaryPath: string | undefined;
  const renewal = (async () => {
    try {
      while (!heartbeat.signal.aborted) {
        await delay(ATTACHMENT_LEASE_RENEWAL_MS, undefined, { signal: heartbeat.signal });
        if (!await queue.renew(claim)) throw new Error("첨부 작업 실행권을 잃었습니다.");
      }
    } catch (error) {
      if (!heartbeat.signal.aborted) {
        lost.abort(error);
        console.error("[첨부 실행권 갱신 실패]", claim.file.id, error);
      }
    }
  })();
  try {
    let outcome: Parameters<Queue["finish"]>[1];
    try {
      // 조기 등록 작업은 아직 공고 원본이 없을 수 있어 확정된 공개 목록 정보를 사용한다.
      const files = claim.file.download ? undefined : await listAttachmentJobs(claim.file.owner);
      const original = files?.find(({ id }) => id === claim.file.id);
      const file = files ? original : claim.file;
      if (!file || (files && preferredPdfFiles(file, files).length))
        throw new PermanentDownloadError("현재 처리 가능한 첨부가 아닙니다.");
      const extractor = claim.mode === "extract" ? resolveExtractor(file.filename) : undefined;
      if (claim.mode === "extract" && !extractor) throw new PermanentExtractionError("등록된 첨부 추출기가 없습니다.");
      if (extractor) {
        if (file.bytes !== undefined && file.bytes > extractor.maxBytes) throw sizeLimitError(extractor);
        temporaryPath = temporaryAttachmentPath();
      }
      signal.throwIfAborted();
      // 기존 작업은 조회한 최신 원본의 다운로드 함수를 그대로 실행한다.
      const url = original ? await original.resolve(signal) : await resolveAttachmentJobDownload(file, signal);
      signal.throwIfAborted();
      if (!url || url.origin !== "https://www.g2b.go.kr") throw new PermanentDownloadError("다운로드 주소를 확인할 수 없습니다.");
      const response = await fetch(url, { signal, redirect: "error", cache: "no-store" });
      const htmlError = /^text\/html\b/i.test(response.headers.get("content-type") ?? "") &&
        !/\.html?$/i.test(file.filename);
      if (!response.ok || !response.body || htmlError) {
        await response.body?.cancel();
        if ([401, 403, 404, 410].includes(response.status)) throw new PermanentDownloadError("첨부 다운로드가 허용되지 않습니다.");
        throw new Error(`첨부 원본 응답을 확인할 수 없습니다 (HTTP ${response.status}).`);
      }
      const temporary = extractor && temporaryPath ? { path: temporaryPath, extractor } : undefined;
      const hash = await hashAttachmentBody(response.body, signal, file.bytes, temporary);
      if (temporary) {
        lifecycle.throwIfAborted();
        // 원본 해시가 같아도 형식과 추출 버전이 일치할 때만 재사용한다.
        const { format, version } = temporary.extractor;
        const result = await queue.hasExtraction(hash, temporary.extractor) ? undefined
          : await runExtractionProcess(temporary.extractor, temporary.path, lifecycle);
        lifecycle.throwIfAborted();
        outcome = { hash, extraction: { format, version, result } };
      } else {
        outcome = { hash };
      }
    } catch (error) {
      outcome = {
        error: error instanceof Error ? error.message.slice(0, 300) : "첨부 처리 실패",
        retry: !(error instanceof PermanentDownloadError || error instanceof PermanentExtractionError),
      };
    }
    // 처리 결과 커밋과 임시 파일 삭제에 걸린 시간을 다음 선점 예산에 반영한다.
    cleanupStarted = performance.now();
    if (!lost.signal.aborted) {
      try {
        await queue.finish(claim, outcome);
      } catch (error) {
        if (!lost.signal.aborted) await queue.finish(claim, { error: "첨부 결과 저장 실패", retry: true });
        console.error("[첨부 결과 저장]", claim.file.id, error);
      }
    }
  } finally {
    heartbeat.abort();
    await renewal;
    if (temporaryPath) await removeTemporaryAttachment(temporaryPath);
  }
  // 현재 파일의 정리 시간을 공고 연동 워커에 전달한다.
  return performance.now() - cleanupStarted;
}

/**
 * 다른 워커의 처리 또는 예약이 끝나면 공용 큐 실행권을 인계받는다.
 * @param db 공고와 첨부 상태를 공유하는 PostgreSQL 연결.
 * @param stopping 워커 중단 신호.
 * @param canStart 새 파일을 선점할 시간 여유 검사.
 * @returns 획득한 첨부 실행권 또는 큐가 끝났거나 안전 한도에 닿으면 undefined.
 * @throws DB 조회나 실행권 획득 실패.
 */
async function acquireCycleLease(db: ReturnType<typeof getG2bDatabase>, stopping: AbortSignal, canStart: () => boolean) {
  // 진행 중인 공고 또는 파일이 있을 때만 예약·실행권 만료를 기다린다.
  const state = openNoticeAttachmentRuns(db);
  const dispatch = openAttachmentDispatch(db);
  while (!stopping.aborted && canStart() && await state.hasWork()) {
    // 기존 공용 실행권으로 수동·복구 워커와 동시에 파일을 선점하지 않도록 한다.
    const lease = await dispatch.acquireWorker();
    if (lease) return lease;
    // 다른 워커가 선점한 동안에는 쓰기 경쟁을 줄이기 위해 대기한다.
    await delay(ATTACHMENT_IDLE_POLL_MS, undefined, { signal: stopping }).catch(() => {});
  }
}

/**
 * 수집 완료 이벤트와 첨부 큐를 독립적으로 처리한다.
 * 중단 시 신규 선점을 멈추고 진행 중인 다운로드·추출 및 임시 원본 정리를 마친다.
 * @param options 예약 실행은 전달된 토큰을 소비하며 일회 실행은 큐가 비면 종료한다. cycleDeadline은 공고 연동 실행의 Actions 종료 시각이다.
 * @throws 실행권 갱신이나 큐 접근에 실패한 경우.
 */
export async function runAttachmentWorker(stopping: AbortSignal, options: {
  once?: boolean; reservation?: string; resolveExtractor?: typeof findAttachmentExtractor; cycleDeadline?: number;
} = {}) {
  if (stopping.aborted) return;
  const db = getG2bDatabase();
  // 공고 연동 실행에서만 파일 정리 관측값으로 안전 한도를 갱신한다.
  let maximumCleanupMs = 0;
  const cycleDeadline = options.cycleDeadline;
  /** @returns Actions 종료 전에도 한 파일을 새로 처리할 여유가 있는지 여부. */
  const canStartCycle = () => cycleDeadline === undefined ||
    cycleDeadline - Date.now() > attachmentAdmissionBudgetMs(maximumCleanupMs);
  // 공고 연동 실행은 기존 워커가 먼저 종료하더라도 필요한 작업을 인계받는다.
  const lease = cycleDeadline === undefined
    ? await openAttachmentDispatch(db).acquireWorker(options.reservation)
    : await acquireCycleLease(db, stopping, canStartCycle);
  if (!lease) return;
  const heartbeat = new AbortController();
  const lost = new AbortController();
  // 파일이 없거나 목록을 확인 중일 때도 워커 전체 실행권을 유지한다.
  const renewal = (async () => {
    try {
      while (!heartbeat.signal.aborted) {
        await delay(ATTACHMENT_LEASE_RENEWAL_MS, undefined, { signal: heartbeat.signal });
        if (!await lease.renew()) throw new Error("첨부 워커 실행권을 잃었습니다.");
      }
    } catch (error) {
      if (!heartbeat.signal.aborted) lost.abort(error);
    }
  })();
  try {
    await cleanAbandonedAttachments();
    const resolveExtractor = options.resolveExtractor ?? findAttachmentExtractor;
    // 공고 연동 실행은 작업 상태를 우선하고 Actions 종료 시각만 예외 한도로 적용한다.
    await drainAttachmentQueue(openAttachmentQueue(db, lease.token, resolveExtractor),
      AbortSignal.any([stopping, lost.signal]), Boolean(options.once), resolveExtractor, db, cycleDeadline === undefined
        ? undefined : {
          canStart: canStartCycle,
          state: openNoticeAttachmentRuns(db),
          /** @param elapsed 결과 저장과 임시 파일 삭제에 소요된 밀리초. */
          recordCleanup(elapsed: number) {
            maximumCleanupMs = Math.max(maximumCleanupMs, elapsed);
            console.log("[첨부 결과 저장 및 정리 ms]", Math.round(elapsed));
          },
        });
    lost.signal.throwIfAborted();
  } finally {
    heartbeat.abort();
    await renewal;
    await lease.release();
  }
}

/**
 * 신규 자동 등록 이벤트를 처리하고 공통 큐에서 선점한 작업을 실행한다.
 * @param queue 현재 실행권으로 접근하는 첨부 큐.
 * @param stopping 신규 선점을 중단할 신호.
 * @param once 유휴 상태 또는 실행 한도에서 종료할지 여부.
 * @param resolveExtractor 선점 작업의 추출기 조회 함수.
 * @param db 자동 등록 시 최신 설정을 읽을 DB 연결.
 * @param cycle 공고 등록 상태와 Actions 선점 안전 한도를 제공하는 연동 옵션.
 * @throws 일회 실행에서 큐 접근이나 실패 기록을 완료하지 못한 경우.
 */
async function drainAttachmentQueue(queue: Queue, stopping: AbortSignal, once: boolean,
  resolveExtractor: typeof findAttachmentExtractor, db: ReturnType<typeof getG2bDatabase>, cycle?: {
    canStart: () => boolean;
    state: ReturnType<typeof openNoticeAttachmentRuns>;
    recordCleanup: (elapsed: number) => void;
  }) {
  // 시간 한도는 새 작업을 받는 데만 적용한다. 다운로드·추출의 취소 신호와 분리한다.
  const deadline = once ? performance.now() + ATTACHMENT_ADMISSION_TIMEOUT_MS : Infinity;
  /** @returns 워커가 중단되지 않았고 신규 작업을 처리할 시간이 남았는지 여부. */
  const canStart = () => !stopping.aborted && performance.now() < deadline && (cycle?.canStart() ?? true);
  // 첫 선점 시각은 이미지 준비 로그와 대조할 수 있도록 한 번만 기록한다.
  let firstClaim = true;
  while (canStart()) {
    try {
      // PostgreSQL은 수집 완료 시 파일을 직접 등록한다. SQLite의 기존 경로만 이벤트를 처리한다.
      const event = db.dialect === "postgres" ? undefined : await queue.event();
      let eventAdvanced = Boolean(event);
      if (event) {
        try {
          const files = await listAttachmentJobs({ section: event.section, number: event.number, revision: event.revision });
          // 설정 저장과 신규 접수의 순서를 보장하도록 조회와 접수를 같은 쓰기 트랜잭션에 묶는다.
          await db.transaction(async () => {
            // 이벤트별로 최신 설정을 읽고 비활성화 상태에서는 빈 목록으로 소비한다.
            const settings = await readAttachmentExtractionSettings(db);
            const eligible = settings.enabled ? files.filter((file) => {
              // 기존 추출기 조회를 사용해 확장자를 같은 규칙으로 정규화한다.
              const extractor = findAttachmentExtractor(file.filename);
              // 두 선택과 전체 후보에 대한 PDF 우선 규칙을 모두 만족해야 한다.
              return file.documentKind !== undefined && settings.documentKinds.includes(file.documentKind)
                && extractor !== undefined && settings.fileFormats.includes(extractor.format)
                && !preferredPdfFiles(file, files).length;
            }) : [];
            // 분류와 다운로드 함수는 기존 작업 페이로드에 저장하지 않는다.
            await queue.consume(event, eligible.map(({ documentKind, resolve, ...job }) => job));
          });
        } catch (error) {
          // 자동 인계 오류가 이미 등록된 수동 작업을 막지 않게 한다.
          const message = error instanceof Error ? error.message : String(error);
          try {
            const result = await queue.failEvent(event, message);
            if (result) console.error("[첨부 자동 등록]", {
              id: event.id, section: event.section, number: event.number, revision: event.revision,
              failures: result.failures, ...(!result.failedAt ? { retryAt: result.retryAt } : { failedAt: result.failedAt }),
              error: message.slice(0, 300),
            });
          } catch (writeError) {
            if (once) throw writeError;
            console.error("[첨부 자동 등록 실패 기록]", event.id, writeError);
            // DB가 실패 상태를 기록할 수 없으면 같은 이벤트의 즉시 재조회를 피한다.
            eventAdvanced = false;
          }
        }
      }
      if (!canStart()) return;
      const claim = await queue.claim();
      if (claim) {
        // 이미지 준비와 첫 파일 선점 사이의 지연을 Actions 로그에서 확인한다.
        if (cycle && firstClaim) {
          console.log("[첨부 첫 작업 선점]", new Date().toISOString());
          firstClaim = false;
        }
        // 현재 파일은 신규 선점 한도와 분리해 처리한다.
        const cleanupElapsed = await processClaim(queue, claim, stopping, resolveExtractor);
        cycle?.recordCleanup(cleanupElapsed);
        continue;
      }
      if (eventAdvanced) continue;
    } catch (error) {
      if (once || cycle) throw error;
      console.error("[첨부 워커]", error);
    }
    // 수집이나 미래 재시도가 남아 있으면 현재 선점할 파일이 없어도 기다린다.
    if (once || (cycle && !await cycle.state.hasWork())) return;
    await delay(ATTACHMENT_IDLE_POLL_MS, undefined, { signal: stopping }).catch(() => {});
  }
}

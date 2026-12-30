import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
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
import { listAttachmentJobs, preferredPdfFiles, resolveAttachmentJobDownload, selectAttachmentRegistrationCandidates } from "./attachment-catalog";
import { selectAutomaticAttachmentCandidates } from "@/server/g2b/repository/attachment-auto-registration";
import { findAttachmentExtractor, htmlAttachment, isHtmlAttachment, type AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { cleanAbandonedAttachments, createAttachmentExtractionRunner, PermanentExtractionError, removeTemporaryAttachment, temporaryAttachmentPath } from "./extraction-process";

type Queue = ReturnType<typeof openAttachmentQueue>;
type Claim = NonNullable<Awaited<ReturnType<Queue["claim"]>>>;

/** 한 워커 실행 동안 파일별 추출과 자식 종료를 담당하는 실행기다. */
type ExtractionRunner = ReturnType<typeof createAttachmentExtractionRunner>;

class PermanentDownloadError extends Error {}

/**
 * 응답을 한 번 읽어 원본 전체의 SHA-256을 계산하고, 추출이 필요한 첨부만 임시 파일에 쓴다.
 * @param signal 다운로드 중단 신호. 중단 시 스트림과 파일 핸들을 닫는다.
 * @param expectedBytes 목록에 저장된 크기. 값이 있으면 잘린 응답을 거부한다.
 * @param temporary 추출기의 크기 제한과 임시 경로. 호출자가 작업 종료 후 파일을 제거한다.
 * @throws 중단, 읽기·쓰기 실패 또는 파일 크기 검증 실패를 전달한다.
 */
export async function hashAttachmentBody(body: ReadableStream<Uint8Array>, signal: AbortSignal,
  expectedBytes?: number, temporary?: { path: string; extractor: Pick<AttachmentExtractor, "format" | "maxBytes"> }) {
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

/**
 * 알려진 크기나 다운로드 중 읽은 크기가 제한을 넘으면 영구 실패로 분류한다.
 * @param extractor 제한과 오류에 표시할 형식.
 * @returns 재시도를 요청하지 않는 용량 제한 오류.
 */
function sizeLimitError(extractor: Pick<AttachmentExtractor, "format" | "maxBytes">) {
  // 관리자가 확인할 수 있도록 제한을 MiB 단위로 표시한다.
  const limitMiB = extractor.maxBytes / (1024 * 1024);
  return new PermanentExtractionError(extractor.format.toUpperCase() + "가 " + limitMiB + " MiB 제한을 초과했습니다.");
}

/**
 * 선점한 파일을 다운로드하고 필요한 경우 워커의 파서로 추출한 뒤 결과를 기록하고 임시 원본을 제거한다.
 * @param queue 파일 선점 갱신, 기존 결과 확인 및 결과 저장에 사용하는 큐다.
 * @param claim 워커가 처리할 파일과 선점 정보.
 * @param stopping 워커 중단 신호. 현재 다운로드와 추출도 중단한다.
 * @param resolveExtractor 파일명에 해당하는 추출기를 찾는 함수.
 * @param extractionRunner 현재 워커에서 순차 추출 요청을 받는 실행기.
 * @returns 결과 저장과 정리에 걸린 시간(밀리초).
 * @throws 실패 기록을 저장할 수 없거나 임시 원본 정리에 실패한 경우.
 */
async function processClaim(queue: Queue, claim: Claim, stopping: AbortSignal, resolveExtractor: typeof findAttachmentExtractor,
  extractionRunner: ExtractionRunner) {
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
      if (!file || (files && !claim.file.noticePreferenceResolved && preferredPdfFiles(file, files).length))
        throw new PermanentDownloadError("현재 처리 가능한 첨부가 아닙니다.");
      const extractor = claim.mode === "extract" ? resolveExtractor(file.filename) : undefined;
      if (claim.mode === "extract" && !extractor) throw new PermanentExtractionError("등록된 첨부 추출기가 없습니다.");
      // HTML 원본도 기존 제한·해시·임시 파일 정리 경로로 다운로드한다.
      const originalHtml = claim.mode === "store_original" && isHtmlAttachment(file.filename);
      // 등록 상태와 원본 파일 형식이 달라지면 잘못된 형식으로 저장하지 않는다.
      if (claim.mode === "store_original" && !originalHtml)
        throw new PermanentDownloadError("HTML 원본 보관 대상이 아닙니다.");
      // 원본 보관 또는 추출에 사용할 형식별 다운로드 제한을 적용한다.
      const handler = originalHtml ? htmlAttachment : extractor;
      if (handler) {
        if (file.bytes !== undefined && file.bytes > handler.maxBytes) throw sizeLimitError(handler);
        temporaryPath = temporaryAttachmentPath();
      }
      signal.throwIfAborted();
      // 기존 작업은 조회한 최신 원본의 다운로드 함수를 그대로 실행한다.
      const url = original ? await original.resolve(signal) : await resolveAttachmentJobDownload(file, signal);
      signal.throwIfAborted();
      if (!url || url.origin !== "https://www.g2b.go.kr") throw new PermanentDownloadError("다운로드 주소를 확인할 수 없습니다.");
      const response = await fetch(url, { signal, redirect: "error", cache: "no-store" });
      const htmlError = /^text\/html\b/i.test(response.headers.get("content-type") ?? "") &&
        !isHtmlAttachment(file.filename);
      if (!response.ok || !response.body || htmlError) {
        await response.body?.cancel();
        if ([401, 403, 404, 410].includes(response.status)) throw new PermanentDownloadError("첨부 다운로드가 허용되지 않습니다.");
        throw new Error(`첨부 원본 응답을 확인할 수 없습니다 (HTTP ${response.status}).`);
      }
      // 원본과 추출 입력에는 동일한 스트리밍 크기 검사와 해시 계산을 적용한다.
      const temporary = handler && temporaryPath ? { path: temporaryPath, extractor: handler } : undefined;
      const hash = await hashAttachmentBody(response.body, signal, file.bytes, temporary);
      if (originalHtml && temporary) {
        // 파일 내용이 이미 보관되어 있으면 본문을 메모리로 읽지 않고 저장 결과를 연결한다.
        const resultId = await queue.findExtractionId(hash, htmlAttachment);
        // 응답이 지정한 문자 인코딩은 원본과 별도로 저장하여 미리보기에서만 사용한다.
        const charset = /\bcharset\s*=\s*["']?([\w-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1];
        // 실행권을 잃으면 원본 읽기와 완료 저장을 함께 중단한다.
        lifecycle.throwIfAborted();
        outcome = { hash, extraction: resultId !== undefined
          ? { ...htmlAttachment, resultId }
          : { ...htmlAttachment, original: { body: await readFile(temporary.path, { signal: lifecycle }), charset } } };
      } else if (temporary && extractor) {
        lifecycle.throwIfAborted();
        // 원본 해시가 같아도 형식과 추출 버전이 일치할 때만 재사용한다.
        const { format, version } = extractor;
        // 저장된 결과 ID를 조회해 완료 처리에서 같은 캐시 키를 다시 조회하는 왕복을 줄인다.
        const resultId = await queue.findExtractionId(hash, extractor);
        // 저장 결과가 있으면 ID를 전달하고, 없으면 워커의 자식 프로세스에서 문서를 추출한다.
        outcome = resultId !== undefined
          ? { hash, extraction: { format, version, resultId } }
          : { hash, extraction: { format, version, result: await extractionRunner.extract(extractor, temporary.path, lifecycle) } };
        // 조회나 추출이 끝나는 동안 작업 실행권을 잃었으면 저장을 중단한다.
        lifecycle.throwIfAborted();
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
 * 파서 자식까지 정리한 뒤 워커 실행권을 반환한다.
 * @param stopping 워커 실행을 중단할 신호.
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
  // 실행권을 얻은 워커가 파서 수명을 소유한다. 자식은 실제 추출 요청에서 시작한다.
  const extractionRunner = createAttachmentExtractionRunner();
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
      AbortSignal.any([stopping, lost.signal]), Boolean(options.once), resolveExtractor, db, extractionRunner, cycleDeadline === undefined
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
    try {
      // 새 워커에 실행권이 넘어가기 전에 현재 워커의 파서를 정리한다.
      await extractionRunner.close();
    } finally {
      // 파서 정리 중 문제가 발생해도 실행권 갱신을 멈추고 실행권을 반환한다.
      heartbeat.abort();
      await renewal;
      await lease.release();
    }
  }
}

/**
 * 신규 자동 등록 이벤트를 처리하고 공통 큐에서 선점한 작업을 실행한다.
 * @param queue 현재 실행권으로 접근하는 첨부 큐.
 * @param stopping 신규 선점을 중단할 신호.
 * @param once 유휴 상태 또는 실행 한도에서 종료할지 여부.
 * @param resolveExtractor 선점 작업의 추출기 조회 함수.
 * @param db 자동 등록 시 최신 설정을 읽을 DB 연결.
 * @param extractionRunner 워커 수명 동안 파일별로 재사용하는 추출 실행기.
 * @param cycle 공고 등록 상태와 Actions 선점 안전 한도를 제공하는 연동 옵션.
 * @throws 일회 실행에서 큐 접근이나 실패 기록을 완료하지 못한 경우.
 */
async function drainAttachmentQueue(queue: Queue, stopping: AbortSignal, once: boolean,
  resolveExtractor: typeof findAttachmentExtractor, db: ReturnType<typeof getG2bDatabase>,
  extractionRunner: ExtractionRunner, cycle?: {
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
            // 이벤트를 소비하기 전 PostgreSQL 등록과 같은 순서로 정책을 적용한다.
            const eligible = selectAutomaticAttachmentCandidates(selectAttachmentRegistrationCandidates(files, true), settings);
            await queue.consume(event, eligible.map(({ file }) => file));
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
        const cleanupElapsed = await processClaim(queue, claim, stopping, resolveExtractor, extractionRunner);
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

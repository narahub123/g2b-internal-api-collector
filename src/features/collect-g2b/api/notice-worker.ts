import { setTimeout as delay } from "node:timers/promises";
import { buildLegalDistrictLookup, type LegalDistrictLookup } from "@/entities/notice/model/duty-legal-districts";
import { fetchG2bRegions } from "@/shared/api/g2b/g2b-region-lookup";
import { getG2bDatabase, getG2bRepository, withNoticeConnectionWarmup } from "@/server/g2b/repository";
import { acquireNoticeWorkerLease } from "@/server/g2b/repository/notice-worker-lease";
import { openNoticeAttachmentRuns, type NoticeAttachmentRun } from "@/server/g2b/repository/notice-attachment-runs";
import { NoticeWorkerLeaseLostError, withNoticeWorkerToken } from "@/server/g2b/repository/database";
import { noticeRetryDelayMs } from "@/server/g2b/repository/notice-queue-types";
import type { NoticeAttemptCompletion, NoticeJobOutcome, NoticeQueue, NoticeRunOutcome } from "@/server/g2b/repository/notice-queue-types";
import { withNoticeAttemptCompletions } from "./collection-attempt";
import { findMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { executeNoticeJob } from "./collect-and-save-notice";
import { checkNoticeQueueMaintenance, logNoticeQueueError } from "./notice-queue-service";
import { listNoticePeriodTargets } from "./notice-period";

// 대기 중 새로 접수된 수동 작업도 다음 조회에서 선점한다.
const queuePollMs = 1000;

/**
 * 큐를 반복 처리하기 전에 나라장터 지역을 조회해 지역의무공동도급 보완용 조회표로 변환한다.
 * 조회 또는 검증에 실패하면 진단을 한 번 기록하고 원본 정보로 수집을 계속한다.
 * @returns 존재하는 지역의 양방향 조회표. 확보에 실패하면 비어 있는 조회표.
 */
async function loadWorkerLegalDistricts(): Promise<LegalDistrictLookup> {
  try {
    // 개별 공고를 선점하기 전에 검증된 지역 목록을 한 번 확보한다.
    const regions = await fetchG2bRegions();
    // 나라장터의 사용 상태를 기존 지역 보완 규칙에서 쓰는 상태로 변환한다.
    return buildLegalDistrictLookup(regions.map(
      /**
       * 나라장터 지역 행을 공고의 양방향 조회표 입력으로 변환한다.
       * @param region 나라장터가 제공하는 검증된 지역 정보.
       * @returns 코드, 전체 이름 및 조회표 등록 여부를 결정하는 상태.
       */
      function toLookupRow({ code, name, active }) {
        // 사용 중인 지역만 기존 조회표에 등록되도록 상태를 전달한다.
        return { code, name, status: active ? "존재" : "폐지" };
      },
    ));
  } catch (error) {
    // 표준 수집 오류 진단으로 남기고 사전 오류를 개별 공고 재시도로 전파하지 않는다.
    logNoticeQueueError("load-legal-districts", error);
    // 원본의 코드와 이름을 그대로 활용하도록 빈 조회표를 전달한다.
    return buildLegalDistrictLookup([]);
  }
}

async function discoverRun(
  queue: NoticeQueue,
  run: NonNullable<Awaited<ReturnType<NoticeQueue["claimRun"]>>>,
  signal: AbortSignal,
  discover: typeof listNoticePeriodTargets,
  failureLimit: number,
) {
  let outcome: NoticeRunOutcome;
  try {
    outcome = { kind: "targets", targets: await discover(run.startMinute, run.endMinute) };
  } catch (error) {
    const maintenance = findMaintenance(error);
    if (!maintenance) logNoticeQueueError("discover-run", error, run.id);
    outcome = maintenance ? { kind: "maintenance", error: maintenance.message } :
      { kind: "failure", error: "기간 내 공고 목록을 확정하지 못했습니다. 같은 기간으로 다시 시도해 주세요." };
  }
  // 결과 기록만 재시도해 일시적인 SQLite 장애가 있어도 외부 목록을 다시 호출하지 않는다.
  for (let failures = 0; !signal.aborted; failures++) {
    try {
      await queue.finishRun(run.id, outcome);
      return;
    } catch (error) {
      if (error instanceof NoticeWorkerLeaseLostError || failures + 1 >= failureLimit) throw error;
      logNoticeQueueError("finish-run", error, run.id);
      await delay(1000);
    }
  }
}

/**
 * 단일 워커 실행권을 얻은 뒤 큐를 복구하고 순차 실행한다.
 * 종료 신호가 오면 현재 결과 기록을 마친 뒤 실행권을 반환한다.
 * 단건 실행 예외는 작업 상태에 반영한 뒤 다음 작업을 처리한다.
 * @throws 실행권 획득·갱신이나 큐 DB 접근을 계속할 수 없는 경우.
 * @param execute 선점한 공고의 단건 실행기. 기본값은 실제 수집을 수행한다.
 * @param discover 기간 실행의 최초 대상 탐색기. 기본값은 나라장터 목록을 조회한다.
 * @param options once 모드는 한 재시도 간격까지 대기한다. attachmentRun은 실행권을 공동 등록 상태에 연결한다. onCollected는 성공 커밋 뒤 실행한다.
 */
export async function runNoticeWorker(
  signal: AbortSignal, execute = executeNoticeJob, discover = listNoticePeriodTargets,
  { once = false, onCollected, attachmentRun }: {
    once?: boolean; onCollected?: () => Promise<unknown>; attachmentRun?: NoticeAttachmentRun;
  } = {},
) {
  if (signal.aborted) return;
  const lease = await acquireNoticeWorkerLease(getG2bDatabase());
  if (!lease) return;

  const heartbeat = new AbortController();
  const lost = new AbortController();
  const stopped = AbortSignal.any([signal, lost.signal]);
  let heartbeatFailure: unknown;
  let pendingDispatch: Promise<void> | undefined;
  function notifyCollected() {
    // 공고 완료 기록과 분리하고 이전 호출이 진행 중이면 새 네트워크 요청을 만들지 않는다.
    if (!onCollected || pendingDispatch) return;
    pendingDispatch = Promise.resolve().then(onCollected).then(() => {}, (error) => {
      logNoticeQueueError("dispatch-attachments", error);
    }).finally(() => { pendingDispatch = undefined; });
  }
  // 외부 API 응답을 기다리는 동안에도 실행권을 갱신한다.
  const renew = (async () => {
    while (!heartbeat.signal.aborted) {
      try {
        await delay(30_000, undefined, { signal: heartbeat.signal });
        if (!await lease.renew()) {
          lost.abort();
          return;
        }
      } catch (error) {
        if (!heartbeat.signal.aborted) {
          heartbeatFailure = error;
          logNoticeQueueError("renew-worker-lease", error);
          lost.abort();
        }
        return;
      }
    }
  })();

  try {
    // 초기화가 완료된 Actions 실행만 등록 생산자로 시작한다.
    if (attachmentRun && !await openNoticeAttachmentRuns(getG2bDatabase()).start(attachmentRun, lease.token)) {
      throw new Error("공고 수집 실행 초기화를 확인할 수 없습니다.");
    }
    // 실행권을 가진 워커 안에서만 보조 풀 연결을 준비할 수 있게 한다.
    await withNoticeWorkerToken(lease.token, () => withNoticeConnectionWarmup(
      () => drainQueue(stopped, execute, discover, once, notifyCollected, lease.token),
    ));
  } catch (error) {
    if (once || !(error instanceof NoticeWorkerLeaseLostError)) throw error;
  } finally {
    heartbeat.abort();
    await renew;
    try {
      await lease.release();
    } finally {
      await pendingDispatch;
    }
  }
  if (heartbeatFailure) throw heartbeatFailure;
  if (once && lost.signal.aborted) throw new NoticeWorkerLeaseLostError();
}

/**
 * 공고 큐를 선점하고 수집 결과를 저장한다. 첨부 조기 등록은 동일한 공고 실행권을 사용한다.
 * @param signal 실행권 상실 또는 작업 중단을 전달하는 신호.
 * @param execute 선점한 공고의 실행 함수.
 * @param discover 기간 공고 대상 조회 함수.
 * @param once 현재 작업을 마친 뒤 종료하는 모드.
 * @param notifyCollected 성공한 공고 커밋 뒤 호출할 후속 처리.
 * @param attachmentToken 조기 등록 시 검증할 현재 공고 실행권 토큰.
 * @throws 큐 조회나 저장을 계속할 수 없거나 실행권이 만료된 경우.
 */
async function drainQueue(signal: AbortSignal, execute: typeof executeNoticeJob, discover: typeof listNoticePeriodTargets,
  once: boolean, notifyCollected: () => void, attachmentToken: string) {
  const queue = getG2bRepository().noticeQueue;
  // 단발 워커의 예약 해제를 최초 복구와 같은 트랜잭션에서 처리한다.
  await queue.recover(once);
  // 큐 선점 전에 준비하고 같은 워커가 처리하는 모든 공고에 공유한다.
  const legalDistricts = await loadWorkerLegalDistricts();
  let nextMaintenanceCheck = 0;
  let preferRun = true;
  let claimFailures = 0;
  let idleDeadline: number | undefined;
  const failureLimit = once ? 5 : Infinity;
  while (!signal.aborted) {
    let job;
    let run;
    // 선점 결과가 불확실한 경우 다음 반복에서 고아 실행을 복구한 뒤 다시 선점한다.
    try {
      const now = Date.now();
      const scheduledCheck = await queue.automatic.tick(now);
      if (scheduledCheck) {
        await checkNoticeQueueMaintenance(scheduledCheck);
      } else if (now >= nextMaintenanceCheck && await queue.needsManualMaintenanceCheck()) {
        await checkNoticeQueueMaintenance();
        nextMaintenanceCheck = Date.now() + 60_000;
      }
      const next = await queue.claimNext(now, preferRun);
      if (next?.kind === "run") run = next.run;
      if (next?.kind === "job") job = next.job;
      claimFailures = 0;
    } catch (error) {
      if (error instanceof NoticeWorkerLeaseLostError || ++claimFailures >= failureLimit) throw error;
      logNoticeQueueError("claim", error);
      try {
        await queue.recover();
      } catch (recoveryError) {
        logNoticeQueueError("recover-after-claim", recoveryError);
        throw recoveryError;
      }
      await delay(1000);
      continue;
    }
    if (run) {
      idleDeadline = undefined;
      preferRun = false;
      await discoverRun(queue, run, signal, discover, failureLimit);
      continue;
    }
    if (!job) {
      if (once) {
        const retryAt = await queue.nextRetryAt();
        // 예약 시각이 멀거나 대기 중 연장되면 작업을 큐에 보존하고 다음 정기 호출에 넘긴다.
        // 단조 시계로 대기 한도를 계산해 시스템 시계가 바뀌어도 실행권을 오래 점유하지 않게 한다.
        const elapsedClock = performance.now();
        idleDeadline ??= elapsedClock + noticeRetryDelayMs + queuePollMs;
        if (retryAt === null || retryAt - Date.now() > noticeRetryDelayMs || elapsedClock >= idleDeadline) return;
      }
      await delay(queuePollMs);
      continue;
    }
    idleDeadline = undefined;
    preferRun = true;

    let outcome: NoticeJobOutcome;
    const attempts: NoticeAttemptCompletion[] = [];
    try {
      /** 현재 공고 이력과 조기 등록에 같은 워커 실행권을 전달한다. */
      outcome = await withNoticeAttemptCompletions(job.id, attempts, () => execute(job, attachmentToken, legalDistricts));
    } catch (error) {
      const maintenance = findMaintenance(error);
      if (maintenance) {
        outcome = { kind: "maintenance", error: maintenance.message };
      } else {
        logNoticeQueueError("execute-job", error, job.id);
        outcome = {
          kind: "internal_error",
          error: "공고 수집 중 내부 오류가 발생했습니다. 다시 수집해 주세요.",
        };
      }
    }
    const completedAt = Date.now();
    for (let failures = 0; ; failures++) {
      try {
        // 결과를 쓰는 트랜잭션에서 선점 회차를 검증한 뒤, 실제 성공 커밋만 알린다.
        const committed = await queue.finish(job.id, outcome, completedAt, attempts, job.executions);
        if (committed && outcome.kind === "success") notifyCollected();
        break;
      } catch (error) {
        if (error instanceof NoticeWorkerLeaseLostError || failures + 1 >= failureLimit) throw error;
        logNoticeQueueError("finish", error, job.id);
        if (signal.aborted) return;
        await delay(1000);
      }
    }
  }
}

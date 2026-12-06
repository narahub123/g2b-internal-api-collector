import type { G2bDatabase } from "./repository/database";
import { openNoticeAttachmentRuns, type NoticeAttachmentRun } from "./repository/notice-attachment-runs";

// GitHub가 실행 중이거나 배정을 기다린다고 확인한 추출 Job 상태만 예약 보류 근거로 삼는다.
const activeExtractionStatuses = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);

/**
 * 초기화됐지만 실행권을 받지 못한 공고 Job 하나를 확인한다.
 * @param db 진행 행을 관리할 DB 연결.
 * @param repository 토큰이 조회할 대상 저장소.
 * @param credential 해당 저장소의 Actions 조회 토큰.
 * @returns 대기 또는 진행 중으로 확인한 추출 실행의 키. 확인 대상이 없거나 활성 상태가 아니면 undefined.
 * @throws GitHub 상태 조회 또는 DB 정리가 실패한 경우.
 */
export async function reconcileNoticeAttachmentRun(db: G2bDatabase, repository?: string, credential?: string): Promise<NoticeAttachmentRun | undefined> {
  // 기존 로컬 워커나 GitHub 설정이 없는 환경에서는 상태 조회를 생략한다.
  if (db.dialect !== "postgres" || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !credential) return;
  // 복구 한 번당 대기 시도 하나만 조회해 웹 요청에 드는 시간을 제한한다.
  const state = openNoticeAttachmentRuns(db);
  const run = await state.nextRecovery(repository);
  if (!run) return;

  // 정확한 재실행 시도의 Job 상태를 읽어 추출 Job이 기다리는 중에도 공고 종료 여부를 판단한다.
  const path = `https://api.github.com/repos/${repository}/actions/runs/${encodeURIComponent(run.runId)}/attempts/${run.attempt}`;
  const signal = AbortSignal.timeout(4_000);
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${credential}`,
    "X-GitHub-Api-Version": "2026-03-10" };
  const response = await fetch(`${path}/jobs`, { headers, signal, redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error(`공고 Job 상태 조회 실패 (HTTP ${response.status})`);
  // Job 이름은 notice-collection.yml의 Job 식별자와 일치한다.
  const { jobs } = await response.json() as { jobs: { name: string; status: string }[] };
  // 개별 Job이 끝나면 연결된 다른 Job이 아직 실행 중이어도 해당 상태를 닫는다.
  for (const job of ["collect", "extract"] as const) {
    if (jobs.some((entry) => entry.name === job && entry.status === "completed")) await state.close(run, job);
  }
  // 배정 전에 전체 실행이 취소되면 해당 Job이 목록에 없을 수 있다.
  const extraction = jobs.find(({ name }) => name === "extract");
  if (extraction && jobs.some(({ name }) => name === "collect")) {
    return activeExtractionStatuses.has(extraction.status) ? run : undefined;
  }
  const attempt = await fetch(path, { headers, signal, redirect: "error", cache: "no-store" });
  if (!attempt.ok) throw new Error(`공고 실행 상태 조회 실패 (HTTP ${attempt.status})`);
  const { status } = await attempt.json() as { status: string };
  if (status === "completed") {
    await state.close(run, "collect");
    await state.close(run, "extract");
    return;
  }
  // 공고 Job이 아직 목록에 없어도 해당 추출 Job을 확인했다면 그 실행에 처리를 맡긴다.
  return extraction && activeExtractionStatuses.has(extraction.status) ? run : undefined;
}

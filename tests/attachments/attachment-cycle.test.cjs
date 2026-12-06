// 실행 상태와 시간 안전장치를 독립적으로 검증한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 앱과 동일한 TypeScript 로더를 사용한다.
require("../../scripts/register-project-typescript.cjs");
// 실제 마이그레이션과 독립 DB 생성 도구를 가져온다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 격리 연결이 준비된 경우에만 PostgreSQL 시나리오를 실행한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 선점에 필요한 시간은 현재 실행에서 관측한 정리 시간만큼 늘어난다. */
test("공고 연동 첨부 선점은 남은 시간과 관측한 정리 시간을 비교한다", () => {
  // GitHub Actions 제한과 무관한 고정 시계를 사용한다.
  const { attachmentAdmissionBudgetMs } = require("../../src/features/download-g2b-attachment/server/attachment-cycle-budget");
  // 다운로드 10분, 추출 5분과 기존 실행권 갱신 주기를 안전 예산으로 사용한다.
  assert.equal(attachmentAdmissionBudgetMs(0), 930_000);
  // 정리 관측값이 기존 갱신 주기보다 길면 관측값을 사용한다.
  assert.equal(attachmentAdmissionBudgetMs(42_000), 942_000);
});

/** 실제 연동 워커가 시작 대기 동안 종료하지 않고 기존 워커의 작업을 인계하는지 확인한다. */
test("연동 워커는 빈 큐에서 대기한 뒤 기존 실행권이 반환되면 파일을 처리한다", { skip: !testUrl }, async (t) => {
  // 워커와 시험 제어 연결이 같은 격리 DB를 사용한다.
  const url = await createPostgresTestDatabase(t, testUrl);
  const { setTimeout: delay } = require("node:timers/promises");
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openNoticeAttachmentRuns } = require("../../src/server/g2b/repository/notice-attachment-runs");
  const { openAttachmentDispatch } = require("../../src/server/g2b/repository/attachment-dispatch");
  const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
  const { runAttachmentWorker } = require("../../src/features/download-g2b-attachment/server/attachment-worker");
  const { closeG2bDatabase } = require("../../src/server/g2b/repository");
  // 실제 워커의 기본 연결만 테스트 DB로 향하게 한다.
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  const pool = new Pool({ connectionString: url });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const state = openNoticeAttachmentRuns(db);
  const run = { repository: "local/fixture", runId: "101", attempt: 1 };
  const stop = new AbortController();
  let task;
  try {
    // 수동 워커가 실행권을 갖고 공고는 아직 시작하지 않았으며 파일도 없다.
    await state.prepare(run);
    const other = await openAttachmentDispatch(db).acquireWorker();
    assert.ok(other);
    let ended = false;
    /** 테스트의 제한 시간까지 실제 큐 루프를 실행하고 완료 여부를 기록한다. */
    task = runAttachmentWorker(stop.signal, { cycleDeadline: Date.now() + 3_600_000 }).finally(() => { ended = true; });
    // 시작 대기와 실행권 충돌이 즉시 종료로 이어지지 않았는지 검사한다.
    await delay(100);
    assert.equal(ended, false);
    // 없는 원본을 참조해 외부 요청 없이 파일이 선점되고 최종 실패하도록 한다.
    const queue = openAttachmentQueue(db);
    await queue.enqueue({ id: "missing-origin", filename: "fixture.pdf",
      owner: { section: "notices", number: "MISSING", revision: "000" } }, true);
    await state.close(run, "collect");
    await other.release();
    // 상태 기반 종료는 파일을 실제로 선점하고 최종 결과를 기록한 뒤에만 가능하다.
    const timeout = AbortSignal.timeout(12_000);
    const guard = delay(12_000, undefined, { signal: stop.signal, ref: false }).then(() => timeout.throwIfAborted());
    await Promise.race([task, guard]);
    assert.equal(ended, true);
    assert.equal((await queue.status("missing-origin")).status, "failed");
    // 실제 복구 요청에 남은 파일과 종료되지 않은 추출 실행이 함께 있도록 준비한다.
    await queue.enqueue({ id: "recovery-fixture", filename: "fixture.pdf",
      owner: { section: "notices", number: "MISSING", revision: "000" } }, true);
    const { POST } = require("../../app/api/g2b/attachment-queue/tick/route");
    const env = {
      ATTACHMENT_WORKER_MODE: "github-actions", NOTICE_CRON_TOKEN: "fixture-cron",
      NOTICE_GITHUB_REPOSITORY: run.repository, NOTICE_GITHUB_TOKEN: "fixture-token", NOTICE_GITHUB_REF: "main",
    };
    // 테스트 종료 시 토큰과 배포 설정을 원래 값으로 돌려놓는다.
    for (const [name, value] of Object.entries(env)) {
      const original = process.env[name];
      /** 다른 회귀 테스트에서 기존 환경 값을 사용할 수 있게 한다. */
      t.after(() => {
        if (original === undefined) delete process.env[name];
        else process.env[name] = original;
      });
      process.env[name] = value;
    }
    let githubStatus = "queued";
    let dispatchCalls = 0;
    /** GitHub 상태 조회와 워크플로 호출에 각각 고정된 시험 응답을 준다. */
    t.mock.method(globalThis, "fetch", async (url) => {
      if (url.endsWith("/dispatches")) {
        dispatchCalls++;
        return new Response(null, { status: 204 });
      }
      if (githubStatus === "error") return new Response(null, { status: 503 });
      return Response.json({ jobs: [{ name: "collect", status: "completed" }, { name: "extract", status: githubStatus }] });
    });
    /** 인증된 정기 복구 요청을 만들어 현재 DB와 GitHub 응답으로 실행한다. */
    const tick = () => POST(new Request("http://localhost", { method: "POST", headers: { Authorization: "Bearer fixture-cron" } }));
    delete process.env.NOTICE_GITHUB_REF;
    assert.equal((await tick()).status, 503);
    assert.equal((await pool.query("SELECT token FROM g2b_attachment_dispatch")).rows[0].token, null);
    assert.equal((await queue.status("recovery-fixture")).status, "pending");
    process.env.NOTICE_GITHUB_REF = "main";
    assert.equal((await tick()).status, 204);
    assert.equal(dispatchCalls, 0);
    // 조회에 실패해도 현재 상태를 근거로 예약을 막지 않는다.
    githubStatus = "error";
    assert.equal((await tick()).status, 202);
    assert.equal(dispatchCalls, 1);
  } finally {
    // 실패 경로에서도 워커를 멈추고 테스트 DB 연결을 먼저 정리한다.
    stop.abort();
    await task?.catch(() => {});
    await closeG2bDatabase();
    await pool.end();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

/** 시작 대기부터 중단 후 인계까지 공용 큐와 실행권을 같은 DB에서 검증한다. */
test("공고 연동 실행은 등록 및 재시도 상태를 기다리고 만료 작업을 인계받는다", { skip: !testUrl }, async (t) => {
  // 프로젝트 마이그레이션이 적용된 테스트 전용 DB를 사용한다.
  const url = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { acquireNoticeWorkerLease } = require("../../src/server/g2b/repository/notice-worker-lease");
  const { openNoticeAttachmentRuns } = require("../../src/server/g2b/repository/notice-attachment-runs");
  const { openAttachmentDispatch } = require("../../src/server/g2b/repository/attachment-dispatch");
  const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
  // 테스트 사례가 공고와 첨부 실행권을 같은 DB에서 획득하도록 한다.
  const pool = new Pool({ connectionString: url });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const state = openNoticeAttachmentRuns(db);
  const dispatch = openAttachmentDispatch(db);
  const run = { repository: "local/fixture", runId: "100", attempt: 1 };
  try {
    // 추출 Job이 먼저 시작하고 큐가 비어 있어도 등록 대기 때문에 종료하지 않는다.
    assert.equal(await state.hasWork(), false);
    await state.prepare(run);
    assert.equal(await state.hasWork(), true);
    // 수집 중에는 실행권을 한 개만 발급하고 큐가 비어도 계속 기다린다.
    const collector = await acquireNoticeWorkerLease(db);
    assert.ok(collector);
    assert.equal(await state.start(run, collector.token), true);
    assert.equal(await acquireNoticeWorkerLease(db), null);
    assert.equal(await state.hasWork(), true);
    // 이미지 준비 중에는 복구 tick 예약만 보류하고 수동·일반 실행권은 계속 쓸 수 있게 한다.
    await openAttachmentQueue(db).enqueue({ id: "cycle-file", filename: "fixture.pdf",
      owner: { section: "notices", number: "LOCAL", revision: "000" } }, true);
    assert.equal(await dispatch.reserve(run), undefined);
    const previousWorker = await dispatch.acquireWorker();
    assert.ok(previousWorker);
    assert.equal(await dispatch.acquireWorker(), undefined);
    const previousQueue = openAttachmentQueue(db, previousWorker.token);
    const claim = await previousQueue.claim();
    assert.ok(claim);
    // 수집 종료 뒤에도 재시도 예정이 남아 있으면 종료하지 않는다.
    await state.close(run, "collect");
    await collector.release();
    assert.equal(await previousQueue.finish(claim, { error: "일시 오류", retry: true }), true);
    assert.equal(await previousQueue.claim(), undefined);
    assert.equal(await state.hasWork(), true);
    // 재시도 시각을 앞당기고 두 실행권을 만료시켜 복구 인계 과정을 재현한다.
    await pool.query("UPDATE g2b_attachment_jobs SET available_at = 0 WHERE id = 'cycle-file'");
    assert.ok(await previousQueue.claim());
    await pool.query("UPDATE g2b_attachment_jobs SET expires_at = 0 WHERE id = 'cycle-file'");
    await pool.query("UPDATE g2b_attachment_dispatch SET worker_expires_at = 0 WHERE id = 1");
    // 추출 Job 종료를 확인하면 복구로 재선점해 남은 작업을 닫는다.
    await state.close(run, "extract");
    // 이미 닫힌 실행을 API에서 활성으로 확인했더라도 현재 DB 상태로 예약할 수 있다.
    const recovery = await dispatch.reserve(run);
    assert.ok(recovery);
    const worker = await dispatch.acquireWorker(recovery);
    assert.ok(worker);
    const queue = openAttachmentQueue(db, worker.token);
    const reclaimed = await queue.claim();
    assert.equal(reclaimed.file.id, "cycle-file");
    assert.equal(await queue.finish(reclaimed, { error: "최종 실패", retry: false }), true);
    assert.equal(await state.hasWork(), false);
    // 재실행 시도는 앞선 시도의 정리와 독립적이며 수집권 만료 후 종료 판정에서 빠진다.
    const rerun = { ...run, attempt: 2 };
    await state.prepare(rerun);
    await state.close(run, "collect");
    const newCollector = await acquireNoticeWorkerLease(db);
    assert.ok(newCollector);
    assert.equal(await state.start(rerun, newCollector.token), true);
    await pool.query("UPDATE g2b_notice_worker_lease SET expires_at = 0 WHERE id = 1");
    assert.equal(await state.hasWork(), false);
    // GitHub에서 실패한 추출 Job을 확인하면 재예약을 허용한다.
    const { reconcileNoticeAttachmentRun } = require("../../src/server/g2b/notice-attachment-recovery");
    /** 정확한 시도의 종료된 Job만 반환하는 GitHub 응답을 재현한다. */
    t.mock.method(globalThis, "fetch", async (url) => {
      assert.match(url, /\/actions\/runs\/100\/attempts\/2\/jobs$/);
      return Response.json({ jobs: [{ name: "collect", status: "completed" }, { name: "extract", status: "completed" }] });
    });
    await reconcileNoticeAttachmentRun(db, run.repository, "fixture-token");
    assert.equal(await state.nextRecovery(run.repository), undefined);
  } finally {
    // 테스트 DB를 삭제하기 전에 사용한 연결을 반환한다.
    await pool.end();
  }
});

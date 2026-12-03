// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 수동 접수와 상세 수집을 완료한 뒤 자동 스케줄의 중복 실행 방지와 목록 반영을 확인한다. */
test("PostgreSQL 공고 큐는 중복 접수와 상세 재시도 및 자동 실행을 처리한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openNoticeQueue } = require("../../../src/server/g2b/repository/notice-queue");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 같은 기간을 수동 접수와 자동 스케줄 검증에 사용한다.
    const queue = openNoticeQueue(db);
    const period = { startMinute: "2026-01-01T09:00", endMinute: "2026-01-01T09:29" };
    // 같은 요청 키로 동시에 접수하면 같은 ID를 반환하고 다른 기간의 재사용은 거절한다.
    const run = await Promise.all([queue.enqueueRun(period, "stage2-race"), queue.enqueueRun(period, "stage2-race")]);
    assert.equal(run[0], run[1]);
    await assert.rejects(queue.enqueueRun({ ...period, endMinute: "2026-01-01T09:59" }, "stage2-race"), RangeError);
    // 접수한 기간의 목록 탐색과 후속 상세 수집을 각 트랜잭션에서 진행한다.
    assert.equal((await queue.claimNext(0, true)).run.id, run[0]);
    const targets = Array.from({ length: 22 }, (_, index) => ({
      number: "LOCAL" + index, revision: "000", methodCode: "", title: String(index),
    }));
    await queue.finishRun(run[0], { kind: "targets", targets: [...targets, targets[0]] });
    let page = await queue.listRunNotices(run[0], "all");
    assert.deepEqual(page.items.map(({ number }) => number), targets.slice(0, 20).map(({ number }) => number));
    assert.ok(page.next);
    page = await queue.listRunNotices(run[0], "all", page.next);
    assert.deepEqual(page.items.map(({ number }) => number), ["LOCAL20", "LOCAL21"]);
    assert.deepEqual((await queue.numberRunNotices(run[0], "all", 2)).items, page.items);
    // 중복 선점이 없고 실패한 상세는 대기 시각 이후 같은 ID로 다시 실행된다.
    const details = (await Promise.all([queue.claim(0), queue.claim(0)])).filter(Boolean);
    assert.equal(details.length, 1);
    assert.equal(details[0].input.number, "LOCAL0");
    await queue.finish(details[0].id, { kind: "failure", error: "실패" }, 0);
    const retryTime = await queue.nextRetryAt();
    assert.ok(retryTime > 0);
    const detail = await queue.claim(retryTime);
    assert.equal(detail.id, details[0].id);
    await queue.finish(detail.id, { kind: "success", related: [], result: { title: "완료" } }, retryTime);
    assert.equal((await queue.getRunSummary(run[0])).succeededCount, 1);
    // 나머지 수동 작업을 완료한 뒤 자동 스케줄의 동시 접수와 목록 갱신을 확인한다.
    for (const target of targets.slice(1)) {
      const pending = await queue.claim(retryTime);
      assert.equal(pending.input.number, target.number);
      await queue.finish(pending.id, { kind: "success", related: [], result: {} }, retryTime);
    }
    const scheduledAt = Date.parse("2026-01-01T09:30:00+09:00");
    await queue.automatic.update({ action: "start", startMinute: period.startMinute, interval: 30 }, scheduledAt);
    await Promise.all([queue.automatic.tick(scheduledAt), queue.automatic.tick(scheduledAt)]);
    const automaticRuns = await db.prepare("SELECT count(*) AS count FROM g2b_notice_runs WHERE source = 'automatic'").get();
    assert.equal(Number(automaticRuns.count), 1);
    const automaticRun = await queue.claimRun("automatic");
    await queue.finishRun(automaticRun.id, { kind: "targets", targets: [{ ...targets[0], number: "LOCAL-AUTO", methodCode: "10" }] });
    assert.equal((await queue.automatic.get()).counts.pending, 1);
    assert.equal((await queue.automatic.list("all")).items[0].methodCode, "10");
    assert.equal((await queue.automatic.numberNotices("all", 1)).items[0].number, "LOCAL-AUTO");
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

/** 같은 공고 작업을 중복 접수할 때 입력을 병합하고 제어 문자를 보존하는지 확인한다. */
test("PostgreSQL 공고 큐는 중복 입력을 병합하고 제어 문자를 구분한다", { skip: !testUrl }, async (t) => {
  // 실제 저장소 진입점에 연결할 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 웹과 워커가 공유하는 저장소 진입점과 종료 함수를 불러온다.
  const { getG2bDatabase, getG2bRepository, closeG2bDatabase } = require("../../../src/server/g2b/repository");
  // 테스트가 끝나면 프로세스의 기존 접속 설정을 복원한다.
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  try {
    // 실제 진입점이 PostgreSQL 저장소를 선택하는지 확인한다.
    const db = getG2bDatabase();
    const store = getG2bRepository();
    assert.equal(db.dialect, "postgres");
    // 새 작업과 중복 작업에 NUL과 실제 U+0001을 함께 넣어 두 문자를 구분하는지 검증한다.
    const title = "공고\0제목\u0001";
    const lookup = { registrationType: "변환\0전", businessCode: "01", rawRevision: "0" };
    const original = { number: "STORAGE-MERGE", revision: "000", methodCode: "", title };
    const [initialJob] = await store.noticeQueue.enqueue([original], false);
    assert.equal((await store.noticeQueue.get(initialJob))?.input.title, title);
    const [mergedJob] = await store.noticeQueue.enqueue([{ ...original, title: "다른 제목", methodCode: "10", lookup }], false);
    assert.equal(mergedJob, initialJob);
    assert.deepEqual((await store.noticeQueue.get(initialJob))?.input, { ...original, methodCode: "10", lookup });
  } finally {
    // 저장소가 연결 종료에 실패하더라도 환경을 복원한다.
    try {
      // 임시 DB 삭제에 앞서 공유 저장소 풀을 닫는다.
      await closeG2bDatabase();
    } finally {
      // 테스트 실행 전 접속 설정의 유무와 값을 복원한다.
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    }
  }
});

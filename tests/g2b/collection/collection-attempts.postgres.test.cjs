// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 독립 PostgreSQL 워커 이력 시작은 한 문장으로 잠금을 얻고, 반환 행이 없으면 실행권 상실로 처리한다. */
test("PostgreSQL 워커 이력 시작은 한 문장으로 실행권과 삽입을 처리한다", async () => {
  // 실제 어댑터의 SQL 경로를 사용하고 드라이버에서 호출과 반환 행을 제어한다.
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../../../src/server/g2b/repository/database");
  const { openCollectionAttempts } = require("../../../src/server/g2b/repository/collection-attempts");
  const calls = [];
  let rows = [{ id: "17" }];
  /** 준비된 SQL을 기록하고 DB가 반환한 이력 행을 모의한다. */
  async function query(sql, args) {
    calls.push([sql, args]);
    return { rows, rowCount: rows.length };
  }
  // 기존 경로도 실행되도록 전용 연결을 제공해 호출 수 차이를 단언한다.
  const db = new G2bDatabase(new PostgresDatabase({ query, connect: async () => ({ query, release() {} }) }));
  const attempts = openCollectionAttempts(db);
  const input = { section: "notices", number: "R26BK01813455", revision: "000" };
  assert.equal(await withNoticeWorkerToken("worker-token", () => attempts.start(input, 42)), 17);
  // 실행권, 대상 잠금, 실제 삽입이 같은 문장에 있고 토큰은 바인딩되는지 확인한다.
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /g2b_notice_worker_lease[\s\S]+FOR UPDATE[\s\S]+pg_advisory_xact_lock[\s\S]+INSERT INTO g2b_collection_attempts/);
  assert.equal(calls[0][1][0], "worker-token");
  assert.equal(calls[0][1].at(-1), 42);
  // 실행권 조건이 불충족된 경우에도 재시도 없이 같은 오류를 전달한다.
  rows = [];
  await assert.rejects(withNoticeWorkerToken("expired-token", () => attempts.start(input)), NoticeWorkerLeaseLostError);
  assert.equal(calls.length, 2);
});

/** 실제 PostgreSQL에서 이력 시작과 실행권 교체·이력 정리의 잠금 순서를 확인한다. */
test("PostgreSQL 이력 시작은 실행권 교체와 대상 정리에 직렬화된다", { skip: !testUrl, timeout: 20_000 }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { setTimeout: delay } = require("node:timers/promises");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../../../src/server/g2b/repository/database");
  const { openCollectionAttempts } = require("../../../src/server/g2b/repository/collection-attempts");
  const { openAttemptRetention } = require("../../../src/server/g2b/repository/collection-attempt-retention");
  const pool = new Pool({ connectionString: localUrl, statement_timeout: 8_000 });
  const blocker = await pool.connect();
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const history = openCollectionAttempts(db);
  const target = { section: "notices", number: "WORKER-ATTEMPT-LOCK-TEST", revision: "000" };
  let pending;
  let replacing;

  /** 임시 DB의 실행권 행을 알 수 있는 상태로 설정한다. */
  async function setLease(connection, token, expiresAt) {
    // DB 행 자체를 변경해 교체 시점과 잠금을 제어한다.
    await connection.query("UPDATE g2b_notice_worker_lease SET token = $1, expires_at = $2 WHERE id = 1", [token, expiresAt]);
  }

  /** 쿼리가 잠금에서 실제로 대기하는 시점을 확인한다. */
  async function waitForLock(pattern) {
    // 정해진 시간 안에 SQL과 대기 상태를 함께 확인한다.
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE $1", [pattern]);
      if (rows.length) return;
      await delay(20);
    }
    assert.fail("예상한 DB 잠금 대기가 발생하지 않았습니다.");
  }

  try {
    // 유효한 토큰은 시작을 커밋하고 만료·반납된 토큰은 새 이력을 만들지 않는다.
    const expires = Math.floor(Date.now() / 1000) + 90;
    await setLease(pool, "attempt-original", expires);
    const id = await withNoticeWorkerToken("attempt-original", () => history.start(target));
    assert.equal((await pool.query("SELECT status FROM g2b_collection_attempts WHERE id = $1", [id])).rows[0].status, "pending");
    await setLease(pool, "attempt-original", 0);
    await assert.rejects(withNoticeWorkerToken("attempt-original", () => history.start(target)), NoticeWorkerLeaseLostError);
    await setLease(pool, null, 0);
    await assert.rejects(withNoticeWorkerToken("attempt-original", () => history.start(target)), NoticeWorkerLeaseLostError);
    // 교체가 시작보다 먼저 행을 잠그면 커밋 뒤 이전 토큰으로 쓰지 못한다.
    await setLease(pool, "attempt-original", expires);
    await blocker.query("BEGIN");
    await setLease(blocker, "attempt-next", expires);
    pending = assert.rejects(withNoticeWorkerToken("attempt-original", () => history.start(target)), NoticeWorkerLeaseLostError);
    await waitForLock("%WITH active_lease%");
    await blocker.query("COMMIT");
    await pending;

    // 이력 정리의 대상 잠금에 시작이 대기하는 동안, 확보한 실행권 행은 교체를 차단한다.
    await blocker.query("BEGIN");
    const pruningDb = new G2bDatabase(new PostgresDatabase({ query: blocker.query.bind(blocker) }));
    const retention = openAttemptRetention(pruningDb);
    const key = { ...target, opening_revision: "" };
    await retention.lock([key]);
    await retention.prune(key);
    pending = withNoticeWorkerToken("attempt-next", () => history.start(target));
    await waitForLock("%WITH active_lease%");
    replacing = setLease(pool, "attempt-final", expires);
    await waitForLock("UPDATE g2b_notice_worker_lease SET token =%");
    await blocker.query("COMMIT");
    const nextId = await pending;
    await replacing;
    assert.equal((await pool.query("SELECT id FROM g2b_collection_attempts WHERE number = $1 ORDER BY id DESC", [target.number])).rows.length, 2);
    assert.ok(nextId > id);

    // 이미 열린 트랜잭션의 시작은 바깥 트랜잭션과 함께 롤백된다.
    await assert.rejects(withNoticeWorkerToken("attempt-final", () => db.transaction(async () => {
      await history.start(target);
      throw new Error("시작 롤백 확인");
    })), /시작 롤백 확인/);
    assert.equal((await pool.query("SELECT id FROM g2b_collection_attempts WHERE number = $1", [target.number])).rowCount, 2);
  } finally {
    // 차단 연결을 먼저 풀어 대기 중인 쿼리를 정리한다.
    await blocker.query("ROLLBACK");
    blocker.release();
    await Promise.allSettled([pending, replacing]);
    await pool.query("DELETE FROM g2b_collection_attempts WHERE number = $1", [target.number]);
    await setLease(pool, null, 0);
    await pool.end();
  }
});

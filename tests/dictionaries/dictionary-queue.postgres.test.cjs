// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 수동 작업의 중복 방지와 자동 작업의 재시도 예약 및 동일 작업 ID 유지를 확인한다. */
test("PostgreSQL 사전 큐는 동시 접수와 선점을 제어하고 자동 실패를 재시도한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openDictionaryQueue } = require("../../src/server/collections/dictionary-queue");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 수동 접수와 자동 실행이 같은 사전 큐를 사용하도록 저장소를 연다.
    const dictionaries = openDictionaryQueue(db);
    // 사전 접수와 작업 선점이 겹치더라도 한 작업과 한 실행권만 유지한다.
    const now = 1_800_000_000_000;
    await dictionaries.configure("industry-law", true, 7, now);
    const requests = await Promise.all([dictionaries.enqueueManual(["industry-law"], now), dictionaries.enqueueManual(["industry-law"], now)]);
    assert.deepEqual(requests[0], requests[1]);
    const claims = await Promise.all([dictionaries.claim(now), dictionaries.claim(now)]);
    assert.deepEqual(claims.map(({ kind }) => kind).sort(), ["busy", "job"]);
    const task = claims.find(({ kind }) => kind === "job");
    await dictionaries.finish(task.id, task.token, "updated", now + 1);
    // 자동 실행은 실패 후 예약 시각에 재시도되고 같은 작업 ID를 유지한다.
    await dictionaries.configure("legal-districts", true, 7, now);
    await dictionaries.tick(now);
    const automatic = await dictionaries.claim(now);
    assert.equal(automatic.kind, "job");
    const retryAt = await dictionaries.finish(automatic.id, automatic.token, { retry: true }, now + 1);
    assert.ok(retryAt > now);
    assert.equal((await dictionaries.claim(retryAt - 1)).kind, "empty");
    const retry = await dictionaries.claim(retryAt);
    assert.equal(retry.id, automatic.id);
    await dictionaries.finish(retry.id, retry.token, "unchanged", retryAt + 1);
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

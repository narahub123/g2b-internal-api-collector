// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 시도 삽입은 업무 목록에 필요한 최신 ID만 갱신하고 원본 동시 변경과 직렬화된다. */
test("PostgreSQL 시도 목록 빠른 경로는 표시값과 최신 이력을 보존한다", { skip: !testUrl, timeout: 15_000 }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { setTimeout: delay } = require("node:timers/promises");
  const pool = new Pool({ connectionString: localUrl, statement_timeout: 5_000 });
  const writer = await pool.connect();
  const other = await pool.connect();
  const number = "PROJECTION-ATTEMPT-FAST-PATH";
  let pending;

  /**
   * 계약 목록 갱신을 유발하는 시도 행을 직접 기록한다.
   * @param connection 쿼리를 실행할 연결.
   * @param key 대상 계약 번호.
   * @param id 선택적으로 지정하는 시도 ID.
   * @returns 삽입한 시도 ID.
   */
  async function insert(connection, key, id = null) {
    // 명시적으로 낮은 ID도 넣어 최신 시도가 뒤로 가지 않는지 검증한다.
    const { rows } = await connection.query(`INSERT INTO g2b_collection_attempts
      (id, section, number, revision, opening_revision, input, started_at)
      VALUES (COALESCE($2, nextval(pg_get_serial_sequence('g2b_collection_attempts', 'id'))), 'contracts', $1, '00', '', '{}', '2026-01-02')
      RETURNING id`, [key, id]);
    return rows[0].id;
  }

  /**
   * 계약 한 건의 모든 표시 열과 최신 이력 ID를 읽는다.
   * @param key 대상 계약 번호.
   * @returns 목록 행 또는 undefined.
   */
  async function projection(key) {
    // 목록 표시용 필드와 ID를 함께 검증할 수 있게 행 전체를 받는다.
    return (await pool.query("SELECT * FROM g2b_contract_list WHERE number = $1 AND revision = '00'", [key])).rows[0];
  }

  /** 두 번째 연결이 첫 번째 연결의 목록 잠금을 기다리는지 확인한다. */
  async function waitForProjectionLock() {
    // DB가 보고하는 차단 PID로 실제 경합을 확인하고, 고정 대기 시간으로 순서를 추정하지 않는다.
    for (let check = 0; check < 100; check++) {
      const { rows } = await pool.query("SELECT pg_blocking_pids($1) AS blockers", [other.processID]);
      if (rows[0].blockers.includes(writer.processID)) return;
      await delay(20);
    }
    assert.fail("예상한 목록 행 잠금 대기가 발생하지 않았습니다.");
  }

  try {
    // 실제 데이터에는 쓰지 않고 진단 전용 번호에서 수집·미수집 표시를 확인한다.
    await pool.query("INSERT INTO contracts (number, revision, collected_at, data, query_data) VALUES ($1, '00', '2026-01-02', '{}', '{}')", [number]);
    const initial = await projection(number);
    const created = await insert(pool, number);
    assert.deepEqual(await projection(number), { ...initial, latest_id: created });
    await insert(pool, number, -9010);
    assert.deepEqual(await projection(number), { ...initial, latest_id: created });
    assert.equal((await projection(number + "-MISSING")), undefined);
    const missingId = await insert(pool, number + "-MISSING");
    assert.equal((await projection(number + "-MISSING")).collected_at, null);
    assert.equal((await projection(number + "-MISSING")).latest_id, missingId);

    // 목록 행을 잡은 시도 쓰기가 끝난 뒤 원본 갱신이 최신 ID를 읽도록 경합을 만든다.
    await writer.query("BEGIN");
    const newer = await insert(writer, number);
    pending = other.query("UPDATE contracts SET collected_at = '2026-01-03' WHERE number = $1", [number]);
    await waitForProjectionLock();
    await writer.query("COMMIT");
    await pending;
    assert.equal((await projection(number)).latest_id, newer);
    assert.equal((await projection(number)).collected_at, "2026-01-03");
    // 최신 이력 삭제는 기존 전체 갱신으로 이전 ID를 복원한다.
    await pool.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [newer]);
    assert.equal((await projection(number)).latest_id, created);
    // 업무가 다른 다섯 함수는 실행되지 않음을 실제 실행 계획에서 확인한다.
    await writer.query("BEGIN");
    const { rows } = await writer.query(`EXPLAIN (ANALYZE, FORMAT JSON)
      INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at)
      VALUES ('contracts', $1, '00', '', '{}', '2026-01-03')`, [number]);
    const triggers = rows[0]["QUERY PLAN"][0].Triggers;
    assert.deepEqual(triggers.map((entry) => [entry["Trigger Name"], entry.Calls]), [["g2b_contract_list_attempt_insert", 1]]);
    await writer.query("ROLLBACK");

    // 동시 원본 삭제는 신규 시도가 연결된 행을 남기고 미수집 표시로 전환해야 한다.
    await writer.query("BEGIN");
    const newest = await insert(writer, number);
    pending = other.query("DELETE FROM contracts WHERE number = $1", [number]);
    await waitForProjectionLock();
    await writer.query("COMMIT");
    await pending;
    const uncollected = await projection(number);
    assert.equal(uncollected.latest_id, newest);
    assert.equal(uncollected.collected_at, null);

    // 두 연결에 아직 목록이 없던 경우도 원본과 새 시도 연결이 함께 남아야 한다.
    const concurrentKey = number + "-CONCURRENT";
    await writer.query("BEGIN");
    const first = await insert(writer, concurrentKey);
    pending = other.query("INSERT INTO contracts (number, revision, collected_at, data, query_data) VALUES ($1, '00', '2026-01-03', '{}', '{}')", [concurrentKey]);
    await waitForProjectionLock();
    await writer.query("COMMIT");
    await pending;
    assert.equal((await projection(concurrentKey)).latest_id, first);
    assert.equal((await projection(concurrentKey)).collected_at, "2026-01-03");
  } finally {
    // 대기 중인 연결을 해제한 뒤 테스트 키와 연결만 정리한다.
    await writer.query("ROLLBACK");
    await Promise.allSettled([pending]);
    writer.release();
    other.release();
    const keys = [number, number + "-MISSING", number + "-CONCURRENT"];
    await pool.query("DELETE FROM g2b_collection_attempts WHERE number = ANY($1::text[])", [keys]);
    await pool.query("DELETE FROM contracts WHERE number = ANY($1::text[])", [keys]);
    await pool.end();
  }
});

const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../scripts/register-project-typescript.cjs");

/** 연결과 트랜잭션을 흉내 내어 쿼리 순서와 실패 시 정리를 검증한다. */
test("PostgreSQL 트랜잭션은 같은 연결을 사용하고 실패하면 롤백한다", async () => {
  // 승인된 단계의 새 어댑터를 기존 Turso 실행 경로와 독립적으로 불러온다.
  const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");
  // 연결에서 실행한 명령과 반환 여부를 기록한다.
  const calls = [];
  const connection = {
    /** 전달한 SQL과 값을 기록하고 한 행을 돌려준다. */
    async query(sql, values) {
      calls.push([sql, values]);
      return { rows: [{ id: 1 }], rowCount: 1 };
    },
    /** 트랜잭션 연결이 풀에 반환되었음을 기록한다. */
    release() {
      calls.push(["release"]);
    },
  };
  // 풀 자체에서의 쿼리를 금지하여 트랜잭션 연결 사용을 확인한다.
  const db = new PostgresDatabase({
    /** 트랜잭션에 사용할 연결을 제공한다. */
    async connect() { return connection; },
    /** 트랜잭션이 아닌 연결에서의 실행을 실패시킨다. */
    query() { throw new Error("풀에서 직접 실행했습니다."); },
  });
  // 쓰기 결과를 검증한 뒤 실패를 일으켜 롤백 경로를 실행한다.
  await assert.rejects(db.transaction(async () => {
    const result = await db.execute("SELECT $1::integer AS id", [1]);
    assert.deepEqual(result, { rows: [{ id: 1 }], rowsAffected: 1 });
    throw new Error("롤백 확인");
  }), /롤백 확인/);
  // 명령 순서와 연결 반환을 확인한다.
  assert.deepEqual(calls.map(([sql]) => sql), ["BEGIN", "SELECT $1::integer AS id", "ROLLBACK", "release"]);
  assert.deepEqual(calls[1][1], [1]);
});

// 실제 검증은 명시적으로 전달한 임시 로컬 DB에서만 실행한다.
const localUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 빈 DB 설치를 재실행하고 실제 PostgreSQL의 저장, 큐 트리거, 롤백을 확인한다. */
test("로컬 PostgreSQL 초기 설치와 큐 집계가 일관된다", { skip: !localUrl }, async () => {
  // 운영 연결이나 외부 데이터베이스의 변경을 차단한다.
  const url = new URL(localUrl);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { execFileSync } = require("node:child_process");
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");
  // 비밀값은 자식 프로세스의 환경으로만 전달한다.
  const env = { ...process.env, DATABASE_URL_UNPOOLED: localUrl };
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env });
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env });

  // 실제 연결로 테스트 행을 쓰고 모든 변경을 마지막에 롤백한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new PostgresDatabase(pool);
  try {
    const { rows: versions } = await db.execute("SELECT version FROM g2b_schema_migrations");
    assert.deepEqual(versions, [{ version: 1 }]);
    /** 쓰기 결과와 트리거의 파생 상태를 검증하고 롤백을 유도한다. */
    await assert.rejects(db.transaction(async () => {
      // 새 공고 작업은 생성 ID와 함께 대기 건수에 반영된다.
      const { rows: [job], rowsAffected } = await db.execute(
        "INSERT INTO g2b_notice_jobs (number, revision, input, force, automaticWalkId) VALUES ($1, '000', '{}', 0, 1) RETURNING id",
        ["FOUNDATION-TEST"],
      );
      assert.equal(rowsAffected, 1);
      // 완료 처리로 집계와 후속 첨부 이벤트가 같은 트랜잭션에서 갱신된다.
      await db.execute("UPDATE g2b_notice_jobs SET status = 'succeeded' WHERE id = $1", [job.id]);
      const { rows: [counts] } = await db.execute("SELECT pending, completed FROM g2b_notice_queue_counts");
      assert.deepEqual(counts, { pending: "0", completed: "1" });
      const { rows: [attachment] } = await db.execute("SELECT completion_id FROM g2b_attachment_events WHERE number = $1", ["FOUNDATION-TEST"]);
      assert.equal(attachment.completion_id, job.id);
      // 목록 행의 날짜와 수집 상태가 바뀌면 전체 집계와 날짜별 집계도 이동한다.
      await db.execute("INSERT INTO g2b_notice_list (number, revision, opening_revision, is_mock, posted) VALUES ($1, '000', '', 0, '2026-01-01 09:00')", ["FOUNDATION-TEST"]);
      await db.execute("UPDATE g2b_notice_list SET posted = '2026-01-01 10:00', collected_at = '2026-01-01' WHERE number = $1", ["FOUNDATION-TEST"]);
      assert.deepEqual((await db.execute("SELECT total, collected FROM g2b_collection_list_counts WHERE section = 'notices' AND scope = 'all'")).rows,
        [{ total: "1", collected: "1" }]);
      assert.deepEqual((await db.execute("SELECT bucket, count, collected FROM g2b_list_date_buckets WHERE section = 'notices'")).rows,
        [{ bucket: "12026-01-01 10", count: "1", collected: "1" }]);
      throw new Error("실제 DB 롤백 확인");
    }), /실제 DB 롤백 확인/);
    // 롤백 후 본문과 트리거 변경 사항이 모두 없어야 한다.
    assert.equal((await db.execute("SELECT 1 FROM g2b_notice_jobs WHERE number = $1", ["FOUNDATION-TEST"])).rowsAffected, 0);
    assert.equal((await db.execute("SELECT 1 FROM g2b_attachment_events WHERE number = $1", ["FOUNDATION-TEST"])).rowsAffected, 0);
    assert.deepEqual((await db.execute("SELECT pending, completed FROM g2b_notice_queue_counts")).rows, [{ pending: "0", completed: "0" }]);
  } finally {
    // 테스트 성공 여부와 관계없이 풀을 닫는다.
    await pool.end();
  }
});

// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

/** 연결과 트랜잭션을 흉내 내어 쿼리 순서와 실패 시 정리를 검증한다. */
test("PostgreSQL 트랜잭션은 같은 연결을 사용하고 실패하면 롤백한다", async () => {
  // 승인된 단계의 새 어댑터를 기존 Turso 실행 경로와 독립적으로 불러온다.
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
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

// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 두 요청의 실행권 발급 경쟁을 재현한 뒤 토큰 갱신과 반납 이후 쓰기 차단을 검증한다. */
test("PostgreSQL 공고 워커 실행권은 독점 발급되고 반납된 토큰을 거절한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../../../src/server/g2b/repository/database");
  const { acquireNoticeWorkerLease } = require("../../../src/server/g2b/repository/notice-worker-lease");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 공고 실행권은 하나만 발급되며, 반납한 토큰으로는 후속 쓰기를 할 수 없다.
    const leases = await Promise.all([acquireNoticeWorkerLease(db), acquireNoticeWorkerLease(db)]);
    const acquired = leases.filter(Boolean);
    assert.equal(acquired.length, 1);
    const [lease] = acquired;
    assert.equal(await lease.renew(), true);
    await lease.release();
    await assert.rejects(withNoticeWorkerToken(lease.token, () =>
      db.prepare("UPDATE g2b_notice_queue SET generation = generation + 1 WHERE id = 1").run()), NoticeWorkerLeaseLostError);
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

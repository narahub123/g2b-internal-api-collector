// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 동시에 가입을 요청하고, 공유 계정의 동의·이메일 검색·역할 조회를 확인한다. */
test("PostgreSQL 동시 가입은 사용자와 동의를 한 번만 저장한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { resolveEnrollment } = require("../../src/server/auth/enrollment");
  const { openAuthRepository } = require("../../src/server/auth/repository");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 가입 요청과 후속 확인에 사용할 인증 저장소와 고정 입력을 준비한다.
    const auth = openAuthRepository(db);
    const identity = { provider: "google", providerUserId: "local-postgres-stage2", email: "stage2@example.test", nickname: "테스트", image: null };
    const consent = [{ id: "terms", version: "1", agreed: true }];
    // 독립 트랜잭션 둘이 같은 계정을 가입시켜도 사용자와 동의 행은 한 번만 생성된다.
    const results = await Promise.all([
      resolveEnrollment(db, "signup", identity, consent),
      resolveEnrollment(db, "signup", identity, consent),
    ]);
    assert.deepEqual(results.map(({ status }) => status).sort(), ["existing", "registered"]);
    const userId = results[0].user.id;
    assert.equal(results[1].user.id, userId);
    assert.equal((await auth.findLatestConsent(userId, "terms")).agreed, true);
    assert.deepEqual(await auth.findEmailCandidates(identity.email.toUpperCase()), [{ id: userId, nickname: identity.nickname }]);
    // 가입 후 DB에서 부여한 역할이 인증 조회에 반영된다.
    await db.execute({ sql: "UPDATE auth_users SET role = 'ADMIN' WHERE id = ?", args: [userId] });
    assert.equal((await auth.findUserState(userId)).role, "ADMIN");
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

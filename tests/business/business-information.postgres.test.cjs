// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 중복 등록과 선점 차단을 확인한 뒤 결과를 저장·조회하고 사용자 연결을 삭제한다. */
test("PostgreSQL 사업자 등록과 수집 결과 저장 및 삭제를 검증한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openBusinessInformation } = require("../../src/server/g2b/repository/business-information");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 사업자 정보에 연결할 사용자와 저장소를 준비한다.
    const business = openBusinessInformation(db);
    // 사업자 등록의 소유자로 사용할 테스트 계정을 생성한다.
    await db.execute("INSERT INTO auth_users (id, email, nickname) VALUES ('storage-test-user', 'storage@example.test', '테스트')");
    // 같은 사용자가 같은 번호를 등록하면 기존 등록을 반환해야 한다.
    const id = await business.register("storage-test-user", "2208162517");
    assert.equal(await business.register("storage-test-user", "2208162517"), id);
    const now = Date.now();
    const claimed = await business.claim(id, "storage-token", now, now + 60_000, "2026-01-02");
    assert.equal(claimed.length, 7);
    assert.deepEqual(await business.claim(id, "storage-other", now + 1, now + 60_000, "2026-01-02", true), []);
    assert.equal(await business.complete(id, "basic", "storage-token", [{ corpNm: "검증업체" }]), "saved");
    assert.equal((await business.listForUser("storage-test-user"))[0].name, "검증업체");
    const detail = await business.detailForUser("storage-test-user", id);
    assert.deepEqual(detail.sections.basic, { status: "succeeded", items: [{ corpNm: "검증업체" }] });
    assert.equal(await business.removeRegistration("storage-test-user", id, "2208162517"), true);
    assert.equal(await business.detailForUser("storage-test-user", id), undefined);
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

// 폐기 가능한 테스트 DB 이름에 사용할 고유값을 만든다.
const { randomUUID } = require("node:crypto");
// 테스트 DB 생성·삭제와 마이그레이션에 사용할 PostgreSQL 클라이언트를 불러온다.
const { Client } = require("pg");
// 마이그레이션을 실제 CLI 진입점에서 실행한다.
const { execFileSync } = require("node:child_process");
// 테스트 전용 연결을 검증하는 데 사용하는 단언을 불러온다.
const assert = require("node:assert/strict");
// 실행 디렉터리와 관계없이 마이그레이션 스크립트의 위치를 결정한다.
const { resolve } = require("node:path");

/**
 * 실제 PostgreSQL 스키마를 프로젝트 마이그레이션으로 설치하거나 재실행한다.
 * @param {string} url 마이그레이션 대상으로 사용할 로컬 테스트 DB URL.
 * @throws CLI를 시작할 수 없거나 마이그레이션이 실패하면 실행 오류를 전달한다.
 */
function migratePostgresTestDatabase(url) {
  // 자식 프로세스에만 테스트 DB 연결을 전달하고 마이그레이션이 완료될 때까지 대기한다.
  execFileSync(process.execPath, [resolve(__dirname, "../../scripts/g2b-postgres-migrate.cjs")], {
    env: { ...process.env, DATABASE_URL_UNPOOLED: url },
  });
}

/**
 * 루프백 서버에 시나리오 전용 DB를 생성하고 테스트 종료 시 삭제한다.
 * @param {import("node:test").TestContext} t 테스트 성공·실패 후 정리 훅을 실행하는 컨텍스트.
 * @param {string} connectionString DB 생성 권한이 있는 로컬 PostgreSQL URL. 쿼리 옵션은 허용하지 않는다.
 * @param {boolean} [migrate=true] 초기 스키마를 설치할지 여부. 마이그레이션 자체를 검증할 때는 빈 DB를 제공한다.
 * @returns {Promise<string>} 해당 시나리오에서 사용할 임시 DB URL.
 * @throws 루프백 검사, DB 생성 또는 스키마 설치에 실패하면 오류를 전달한다.
 */
async function createPostgresTestDatabase(t, connectionString, migrate = true) {
  // 운영 연결이나 별도 접속 옵션이 섞인 연결에서는 DB를 생성하지 않는다.
  const url = new URL(connectionString);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);

  // 테스트마다 이름을 생성해 공용 큐 행과 스키마를 다른 시나리오에서 격리한다.
  const database = "g2b_test_" + randomUUID().replaceAll("-", "");
  // 입력 URL이 가리키는 기존 DB는 임시 DB의 생성과 삭제에만 사용한다.
  const admin = new Client({ connectionString });
  // 연결 또는 DB 생성에 실패한 경우의 정리 범위를 기록한다.
  let created = false;

  /** 테스트 연결 정리 후 이 테스트가 만든 DB를 삭제하고 관리 연결을 닫는다. */
  t.after(async () => {
    try {
      // 생성에 성공한 DB만 삭제한다. 실패 경로에 남은 테스트 세션은 함께 종료한다.
      if (created) await admin.query("DROP DATABASE " + database + " WITH (FORCE)");
    } finally {
      // DB 삭제에 실패하더라도 관리 연결은 닫는다.
      await admin.end();
    }
  });

  // 관리 연결이 준비되면 고유 이름의 빈 DB를 생성한다.
  await admin.connect();
  await admin.query("CREATE DATABASE " + database);
  created = true;
  // 원래 서버와 인증 설정을 유지하며 임시 DB 경로만 지정한다.
  url.pathname = "/" + database;
  const localUrl = url.toString();
  // 스키마 자체를 검증하는 시나리오에는 빈 DB를 제공한다.
  if (migrate) migratePostgresTestDatabase(localUrl);
  // 테스트가 만든 풀과 CLI는 이 URL로 접속한다.
  return localUrl;
}

// 업무별 테스트에서 DB 준비와 재실행 절차를 공유한다.
module.exports = { createPostgresTestDatabase, migratePostgresTestDatabase };

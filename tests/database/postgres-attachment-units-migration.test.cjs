// 버전 9 실행 결과와 저장된 문서의 내용을 검증하는 데 필요한 모듈을 불러온다.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { readFileSync, readdirSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { Client } = require("pg");

// 실제 마이그레이션 파일과 명시적으로 제공된 임시 PostgreSQL 주소를 사용한다.
const root = resolve(__dirname, "../..");
const directory = resolve(root, "src/server/g2b/repository/postgres");
const localUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 빈 로컬 DB에 버전 8을 설치하고, 버전 9의 실패와 재시도 및 복구를 확인한다.
 * @throws 실제 마이그레이션 결과나 보존된 데이터가 기대와 다를 때.
 */
async function verifyAttachmentUnitsMigration() {
  // 기존 테스트와 분리된 빈 루프백 DB에서만 실행한다.
  const url = new URL(localUrl);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  // DB 이름에는 고정 접두사와 16진수만 사용해 다른 테스트의 DB를 건드리지 않는다.
  const database = "attachment_units_" + randomUUID().replaceAll("-", "");
  const setup = new Client({ connectionString: localUrl });
  url.pathname = "/" + database;
  const db = new Client({ connectionString: url.href });

  /**
   * 같은 임시 DB에 프로젝트 마이그레이션을 실행한다.
   * @param {string} [errorCode] 실패를 유도한 경우에 기대하는 PostgreSQL 오류 코드.
   * @throws 실행 결과나 오류 코드가 기대와 다를 때.
   */
  function migrate(errorCode) {
    // 테스트 대상 주소를 앱 환경과 독립적으로 전달한다.
    const result = spawnSync(process.execPath, [resolve(root, "scripts/g2b-postgres-migrate.cjs")], {
      env: { ...process.env, DATABASE_URL_UNPOOLED: url.href }, encoding: "utf8",
    });
    // 실패 시 종료 상태뿐 아니라 예상한 의존성 오류인지 확인한다.
    assert.ifError(result.error);
    assert.equal(result.status, errorCode ? 1 : 0, result.stderr);
    if (errorCode) assert.match(result.stderr, new RegExp(errorCode));
  }

  // 구형 본문에는 줄바꿈과 공백을 넣고 한 단위는 기존 구조화 행과 충돌시킨다.
  const text = "첫 줄\n  둘째 줄 ";
  const existing = { schemaVersion: 1, blocks: [{ id: "current", kind: "paragraph", text: "기존 구조화 본문" }] };
  const unitsSql = "SELECT unit_number, payload::jsonb AS document FROM g2b_attachment_document_units ORDER BY unit_number";
  const versionSql = "SELECT version FROM g2b_schema_migrations WHERE version = 9";
  // 지정한 로컬 서버에 이 테스트만 사용할 빈 DB를 만든다.
  await setup.connect();
  try {
    await setup.query("CREATE DATABASE " + database);
    await db.connect();
    // 버전 1~8 파일을 실제 순서대로 적용하고 이전 이력만 기록한다.
    const files = readdirSync(directory, { recursive: true })
      .filter((file) => /^00[1-8]-.*\.sql$/.test(file)).sort();
    for (const file of files) {
      await db.query(readFileSync(resolve(directory, file), "utf8"));
    }
    await db.query("CREATE TABLE g2b_schema_migrations (version integer PRIMARY KEY); INSERT INTO g2b_schema_migrations SELECT generate_series(1, 8)");
    // 작업과 결과 원본을 등록하고 이전 전후에 비교할 본문과 연결을 준비한다.
    await db.query(`INSERT INTO g2b_attachment_results VALUES (42, 'fixture', 'pdf', 'v1', 3, 16);
      INSERT INTO g2b_attachment_jobs (id, file, priority, result_id) VALUES ('job', '{}', 1, 42)`);
    await db.query("INSERT INTO g2b_attachment_result_units VALUES (42, 1, $1), (42, 2, ''), (42, 3, '구형 중복')", [text]);
    await db.query("INSERT INTO g2b_attachment_document_units VALUES (42, 3, $1)", [JSON.stringify(existing)]);

    // RESTRICT가 자동 제거할 인덱스도 사전 검사에서 차단해야 한다.
    await db.query("CREATE INDEX attachment_units_test_index ON g2b_attachment_result_units(text)");
    migrate("2BP01");
    assert.ok((await db.query("SELECT to_regclass('attachment_units_test_index') AS name")).rows[0].name);
    await db.query("DROP INDEX attachment_units_test_index");

    // DROP에서 뷰 의존성에 막히면 앞서 수행한 이전과 버전 기록도 롤백되어야 한다.
    await db.query("CREATE VIEW attachment_units_test_view AS SELECT * FROM g2b_attachment_result_units");
    migrate("2BP01");
    assert.deepEqual((await db.query(versionSql)).rows, []);
    assert.deepEqual((await db.query(unitsSql)).rows, [{ unit_number: "3", document: existing }]);
    assert.deepEqual((await db.query("SELECT text FROM attachment_units_test_view ORDER BY unit_number")).rows,
      [{ text }, { text: "" }, { text: "구형 중복" }]);
    await db.query("DROP VIEW attachment_units_test_view");

    // 실제 실행기로 이전하고 재실행해도 본문과 이력이 유지되는지 확인한다.
    migrate();
    migrate();
    assert.deepEqual((await db.query(versionSql)).rows, [{ version: 9 }]);
    assert.equal((await db.query("SELECT to_regclass('public.g2b_attachment_result_units') AS name")).rows[0].name, null);
    const migrated = (await db.query(unitsSql)).rows;
    assert.deepEqual(migrated, [
      { unit_number: "1", document: { schemaVersion: 1, blocks: [{ id: "legacy-text", kind: "paragraph", text }] } },
      { unit_number: "2", document: { schemaVersion: 1, blocks: [] } },
      { unit_number: "3", document: existing },
    ]);
    assert.deepEqual((await db.query("SELECT result_id FROM g2b_attachment_jobs WHERE id = 'job'")).rows, [{ result_id: "42" }]);

    // 복구 SQL은 구버전이 사용할 빈 스키마를 재생성하고 이전된 문서와 이력은 보존한다.
    await db.query(readFileSync(resolve(directory, "recovery/009-restore-attachment-result-units.sql"), "utf8"));
    assert.deepEqual((await db.query("SELECT * FROM g2b_attachment_result_units")).rows, []);
    assert.deepEqual((await db.query(unitsSql)).rows, migrated);
    assert.deepEqual((await db.query(versionSql)).rows, [{ version: 9 }]);
  } finally {
    // 테스트 연결을 먼저 닫아 임시 DB를 제거하고 관리 연결도 반환한다.
    try {
      await db.end();
      await setup.query("DROP DATABASE IF EXISTS " + database);
    } finally {
      await setup.end();
    }
  }
}

// 로컬 검증 주소를 전달한 실행에서만 실제 PostgreSQL 마이그레이션을 검사한다.
test("PostgreSQL 9번은 구형 본문을 보존하고 의존성 충돌 시 전체를 롤백한다", { skip: !localUrl }, verifyAttachmentUnitsMigration);

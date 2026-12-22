// 실제 PostgreSQL 실행 결과와 변경 전후 상태를 비교한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile, readdir } = require("node:fs/promises");
const { resolve } = require("node:path");
const { Client } = require("pg");
const { createPostgresTestDatabase, migratePostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");

// 운영 주소와 별도로 제공된 루프백 PostgreSQL에서 실제 스키마를 검증한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;
// 적용 이력에 대응하는 변경 전 SQL 파일을 읽을 경로다.
const directory = resolve(__dirname, "../../src/server/g2b/repository/postgres");

/**
 * 공개 스키마의 사전 전용 테이블과 인덱스 및 시퀀스를 조회한다.
 * @param {Client} db 테스트 전용 PostgreSQL 연결.
 * @returns {Promise<string[]>} 이름순으로 정렬한 사전 객체 목록.
 * @throws PostgreSQL 카탈로그 조회가 실패하면 DB 오류를 전달한다.
 */
async function dictionaryRelations(db) {
  // 테이블 삭제가 전용 인덱스와 ID 시퀀스에도 적용되는지 같은 카탈로그에서 확인한다.
  const { rows } = await db.query(`
    SELECT relname AS name FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND left(relname, 11) = 'dictionary_'
    ORDER BY name
  `);
  // 객체 종류와 무관하게 정렬된 이름을 반환해 변경 전후를 비교한다.
  return rows.map(
    /**
     * 카탈로그에서 확인한 개별 객체 이름을 반환한다.
     * @param {{name: string}} row 사전 전용 객체의 카탈로그 행.
     * @returns {string} 공개 스키마에 등록된 객체 이름.
     */
    function relationName(row) {
      // PostgreSQL이 등록한 실제 이름을 비교값으로 사용한다.
      return row.name;
    },
  );
}

/**
 * 사전 수집을 사용했던 버전 18 DB에서 정리 후 공고와 첨부 데이터가 보존되는지 확인한다.
 * @param {import("node:test").TestContext} t 임시 DB의 수명을 관리하는 테스트 컨텍스트.
 * @returns {Promise<void>} 사전 객체 제거, 기존 데이터 보존 및 재실행 검증이 끝나면 완료된다.
 * @throws 스키마 적용 또는 변경 전후 검증이 실패하면 오류를 전달한다.
 */
async function verifyDictionaryRemoval(t) {
  // 테스트 전용 DB를 만들고 현재 버전의 자동 적용을 생략한다.
  const url = await createPostgresTestDatabase(t, testUrl, false);
  // 버전 18까지 적용한 뒤에도 같은 연결에서 보존 대상 데이터를 조회한다.
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    // 기존 운영 실행처럼 선택 적용 버전 14를 제외하고 001~018의 SQL 파일을 찾는다.
    const files = await readdir(directory, { recursive: true });
    // 002 하위 파일은 파일명 순서가 기존 실행기의 목록과 같으므로 정렬해 사용한다.
    const baseline = files.filter(
      /**
       * 적용했던 버전의 SQL 파일만 초기 설치에 포함한다.
       * @param {string} file PostgreSQL 마이그레이션 폴더에 대한 상대 경로.
       * @returns {boolean} 버전 18까지 기본으로 적용된 SQL 파일인지 여부.
       */
      function isBaselineFile(file) {
        // 복구 파일과 019, 선택 적용 버전 014는 초기 설치에서 제외한다.
        return /^0(?:0[1-9]|1[0-35-8])-.*\.sql$/.test(file);
      },
    ).sort();
    // 초기 스키마를 실제 파일 순서대로 적용한 후 이미 적용된 버전을 기록한다.
    for (const file of baseline) {
      // 기존 마이그레이션 파일을 수정 없이 실행한다.
      await db.query(await readFile(resolve(directory, file), "utf8"));
    }
    // 사전 기능 사용 이력과 공고·첨부 데이터 및 별도의 공용 일정 설정을 준비한다.
    await db.query(`
      CREATE TABLE g2b_schema_migrations (version integer PRIMARY KEY);
      INSERT INTO g2b_schema_migrations SELECT generate_series(1, 18) EXCEPT SELECT 14;
      INSERT INTO dictionary_jobs (key, source, status, available_at)
      VALUES ('industry-law', 'manual', 'succeeded', 100);
      UPDATE dictionary_schedule_state SET next_at = 200 WHERE key = 'legal-districts';
      UPDATE dictionary_worker SET token = 'fixture' WHERE id = 1;
      UPDATE collection_schedule_settings SET enabled = 1, interval_seconds = 120
      WHERE key IN ('notice', 'industry-law');
      UPDATE collection_schedule_settings SET enabled = 0, options_json = '{"fixture":true}'
      WHERE key = 'attachment-extraction';
      INSERT INTO collection_schedule_settings (key, enabled) VALUES ('test-shared', 0);
      INSERT INTO notices (number, revision, collected_at, data, query_data)
      VALUES ('DICTIONARY-MIGRATION', '000', '2026-01-01', '{}', '{}');
      INSERT INTO g2b_attachment_results (id, hash, format, extractor_version, unit_count, character_count)
      VALUES (42, 'fixture', 'pdf', 'v1', 1, 10);
      INSERT INTO g2b_attachment_jobs (id, file, priority, result_id)
      VALUES ('fixture', '{}', 1, 42);
    `);

    // 공유 설정은 사전 두 행을 제외하고 전체 필드의 값까지 보존해야 한다.
    const settingsSql = "SELECT * FROM collection_schedule_settings WHERE key NOT IN ('industry-law', 'legal-districts') ORDER BY key";
    // 공고 원본과 연결된 첨부 작업 및 결과를 각각 비교할 쿼리다.
    const noticeSql = "SELECT * FROM notices WHERE number = 'DICTIONARY-MIGRATION'";
    const attachmentSql = "SELECT j.file, j.status, r.* FROM g2b_attachment_jobs j JOIN g2b_attachment_results r ON r.id = j.result_id WHERE j.id = 'fixture'";
    // 제거 전에 보존 대상 데이터와 사전 객체가 실제 존재하는지 확인한다.
    const settings = (await db.query(settingsSql)).rows;
    const notices = (await db.query(noticeSql)).rows;
    const attachments = (await db.query(attachmentSql)).rows;
    assert.ok(settings.some(({ key }) => key === "notice"));
    assert.ok(settings.some(({ key }) => key === "attachment-extraction"));
    assert.equal(notices.length, 1);
    assert.equal(attachments.length, 1);
    assert.ok((await dictionaryRelations(db)).includes("dictionary_job_ready"));

    // 실제 CLI를 두 번 실행해 정리 및 버전 기록의 재실행 안전성을 확인한다.
    migratePostgresTestDatabase(url);
    migratePostgresTestDatabase(url);
    // 사전 전용 객체 및 설정만 사라지고 이전 버전과 보존 대상 데이터는 유지되어야 한다.
    assert.deepEqual(await dictionaryRelations(db), []);
    assert.deepEqual((await db.query("SELECT * FROM collection_schedule_settings ORDER BY key")).rows, settings);
    assert.deepEqual((await db.query(noticeSql)).rows, notices);
    assert.deepEqual((await db.query(attachmentSql)).rows, attachments);
    assert.deepEqual((await db.query("SELECT version FROM g2b_schema_migrations ORDER BY version")).rows,
      Array.from({ length: 19 }, (_, index) => ({ version: index + 1 })).filter(({ version }) => version !== 14));
  } finally {
    // 성공과 실패 모두 격리 DB를 삭제하기 전에 검사 연결을 닫는다.
    await db.end();
  }
}

// 테스트 전용 서버 설정이 있을 때만 실제 저장 데이터 보존 시나리오를 실행한다.
test("019는 사전 전용 객체와 설정만 제거한다", { skip: !testUrl }, verifyDictionaryRemoval);

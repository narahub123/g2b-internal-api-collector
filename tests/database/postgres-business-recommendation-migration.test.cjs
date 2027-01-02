// 버전 22에서 보존한 원본과 버전 23의 공통 투영·해시 결과를 실제 PostgreSQL에서 비교한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFile, readdir } = require("node:fs/promises");
const { resolve } = require("node:path");
const { Client } = require("pg");
const { createPostgresTestDatabase, migratePostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");

// 테스트 전용 루프백 서버와 기존 마이그레이션을 읽을 경로를 사용한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;
const directory = resolve(__dirname, "../../src/server/g2b/repository/postgres");

/**
 * 이전 운영 설치와 같은 기본 마이그레이션을 버전 22까지 적용한다.
 * @param {Client} db 새로 생성한 격리 DB 연결.
 * @returns {Promise<void>} 기존 SQL과 해당 적용 이력의 기록이 끝나면 완료된다.
 * @throws 마이그레이션 SQL 또는 테스트 DB 쓰기가 실패하면 원인을 전달한다.
 */
async function installVersion22(db) {
  // 002의 하위 파일을 포함하고 선택 적용 014와 복구 SQL을 제외한다.
  const files = await readdir(directory, { recursive: true });
  for (const file of files.sort()) {
    // 버전 22까지 일반 설치 파일을 실제 적용 순서대로 실행한다.
    if (/^0(?:0[1-9]|1[0-35-9]|2[0-2])-.*\.sql$/.test(file)) {
      await db.query(await readFile(resolve(directory, file), "utf8"));
    }
  }
  // 마이그레이션 실행기가 이전 설치를 재적용하지 않도록 완료 이력을 준비한다.
  await db.query(`
    CREATE TABLE g2b_schema_migrations (version integer PRIMARY KEY);
    INSERT INTO g2b_schema_migrations SELECT generate_series(1, 22) EXCEPT SELECT 14;
  `);
}

/**
 * 기존 데이터가 있는 버전 22를 업그레이드하고 비교 규칙과 저장 호환성을 확인한다.
 * @param {import("node:test").TestContext} t 격리 DB 정리를 등록하는 테스트 컨텍스트.
 * @returns {Promise<void>} 원본·제약과 새 비교 결과 검증이 끝나면 완료된다.
 * @throws 기존 버전 설치, 증분 마이그레이션 또는 비교 규칙 검증이 실패하면 원인을 전달한다.
 */
async function verifyBusinessRecommendation(t) {
  // 22번까지의 설치와 운영 실행기를 같은 격리 DB에서 검증한다.
  const url = await createPostgresTestDatabase(t, testUrl, false);
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    // 이전 버전의 사업자와 사용자 연결, 독립 수집 상태를 준비한다.
    await installVersion22(db);
    await db.query(`
      INSERT INTO auth_users(id,email,nickname) VALUES ('recommendation-test','recommendation-test@example.test','검증');
      INSERT INTO businesses(id,registration_number) VALUES (10,'6078178313'),(20,'2208162517'),(30,'6168122531');
      INSERT INTO user_businesses(user_id,business_id) VALUES ('recommendation-test',10);
      INSERT INTO business_collection(business_id,kind,status) VALUES (10,'basic','running');
    `);
    // 두 사업자는 키 순서, 비추천 값 및 숫자 표기만 다르고 비교값과 유형별 행 수는 같다.
    // 동일 업종의 두 행은 원본에서 서로 다르므로 비교값이 같아도 함께 보존한다.
    await db.query(`
      INSERT INTO business_basic VALUES
        (10,'{"bizno":"00123","corpBsnsDivCd":1.0,"rgnCd":"011","hdoffceDivNm":null,"corpNm":"기존"}'),
        (20,'{"corpNm":"변경","hdoffceDivNm":null,"rgnCd":"011","corpBsnsDivCd":1,"bizno":"00123"}');
      INSERT INTO business_industry VALUES
        (10,'{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","remark":"첫째"}'),
        (10,'{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","remark":"둘째"}'),
        (10,'{"remark":"정렬 앞","indstrytyCd":"002"}'),
        (20,'{"indstrytyCd":"002","note":"정렬 뒤"}'),
        (20,'{"rprsntIndstrytyYn":"Y","indstrytyCd":"001","vldPrdExprtDt":"20301231","remark":"역순"}'),
        (20,'{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","remark":"다른 값"}');
      INSERT INTO business_product VALUES
        (10,'{"dtilPrdctClsfcNo":"000001","mnfctYn":false,"rprsntPrdctClsfcNoNmYn":""}'),
        (20,'{"dtilPrdctClsfcNo":"000001","mnfctYn":false,"rprsntPrdctClsfcNoNmYn":""}');
      INSERT INTO business_sanction VALUES
        (10,'{"rsttProgrsNm":"종료","rsttBgnDate":"20200101","rsttEndDate":"20210101"}'),
        (20,'{"rsttProgrsNm":"종료","rsttBgnDate":"20200101","rsttEndDate":"20210101"}');
    `);
    // 변경 전 원본 행과 기존 무결성 제약을 순서가 고정된 결과로 읽는다.
    const rawSql = `SELECT * FROM (
      SELECT 'basic' AS kind, * FROM business_basic UNION ALL SELECT 'industry', * FROM business_industry
      UNION ALL SELECT 'product', * FROM business_product UNION ALL SELECT 'sanction', * FROM business_sanction
    ) AS stored ORDER BY kind, business_id, payload`;
    const constraintsSql = `SELECT conrelid::regclass::text AS relation, conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid IN ('businesses'::regclass, 'user_businesses'::regclass,
        'business_basic'::regclass, 'business_industry'::regclass, 'business_product'::regclass, 'business_sanction'::regclass)
      ORDER BY relation, conname`;
    const before = await db.query("SELECT id, registration_number, data_version, unty_grp_no FROM businesses ORDER BY id");
    const rawBefore = await db.query(rawSql);
    const constraintsBefore = await db.query(constraintsSql);
    // 증분 마이그레이션 두 번 실행 후 신규 컬럼만 초기 NULL로 추가됐는지 확인한다.
    migratePostgresTestDatabase(url);
    migratePostgresTestDatabase(url);
    assert.deepEqual((await db.query("SELECT id, registration_number, data_version, unty_grp_no FROM businesses ORDER BY id")).rows, before.rows);
    assert.deepEqual((await db.query(rawSql)).rows, rawBefore.rows);
    assert.deepEqual((await db.query(constraintsSql)).rows, constraintsBefore.rows);
    assert.deepEqual((await db.query("SELECT user_id FROM user_businesses WHERE business_id = 10")).rows, [{ user_id: "recommendation-test" }]);
    assert.deepEqual((await db.query("SELECT version FROM g2b_schema_migrations WHERE version >= 23")).rows, [{ version: 23 }]);
    assert.deepEqual((await db.query(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'businesses' AND column_name = 'recommendation_data_version'`)).rows,
    [{ data_type: "text", is_nullable: "YES", column_default: null }]);
    assert.equal((await db.query("SELECT count(*)::int AS total FROM businesses WHERE recommendation_data_version IS NULL")).rows[0].total, 3);
    // 기존 완료 트리거는 기존 버전만 변경하며 이번 단계에서는 추천 버전을 저장하지 않는다.
    await db.query("UPDATE business_collection SET status = 'succeeded' WHERE business_id = 10 AND kind = 'basic'");
    const { rows: [versions] } = await db.query("SELECT data_version, recommendation_data_version FROM businesses WHERE id = 10");
    assert.notEqual(versions.data_version, before.rows[0].data_version);
    assert.equal(versions.recommendation_data_version, null);

    // 원본·비교값을 함께 반환하고 13개 필드와 추천용 중복 행을 정확히 보존해야 한다.
    const { rows: projected } = await db.query("SELECT * FROM g2b_business_recommendation_items(10) ORDER BY kind, payload");
    assert.deepEqual(projected.map(({ kind, comparison }) => [kind, comparison]), [
      ["basic", { bizno: "00123", corpBsnsDivCd: 1, rgnCd: "011", hdoffceDivNm: null }],
      ["industry", { indstrytyCd: "001", vldPrdExprtDt: "20301231", rprsntIndstrytyYn: "Y" }],
      ["industry", { indstrytyCd: "001", vldPrdExprtDt: "20301231", rprsntIndstrytyYn: "Y" }],
      ["industry", { indstrytyCd: "002" }],
      ["product", { dtilPrdctClsfcNo: "000001", mnfctYn: false, rprsntPrdctClsfcNoNmYn: "" }],
      ["sanction", { rsttProgrsNm: "종료", rsttBgnDate: "20200101", rsttEndDate: "20210101" }],
    ]);
    assert.deepEqual(projected.map(({ payload }) => payload).sort(), rawBefore.rows.filter(({ business_id }) => business_id === "10").map(({ payload }) => payload).sort());
    // 비교값이 같은 두 업체는 동일한 해시를 반환하고, 원본 없는 업체와 미등록 ID를 구분한다.
    const digestSql = "SELECT g2b_business_recommendation_digest(10) AS source, g2b_business_recommendation_digest(20) AS peer, g2b_business_recommendation_digest(30) AS empty, g2b_business_recommendation_digest(40) AS missing";
    const { rows: [digest] } = await db.query(digestSql);
    assert.match(digest.source, /^[0-9a-f]{64}$/);
    assert.equal(digest.source, digest.peer);
    assert.match(digest.empty, /^[0-9a-f]{64}$/);
    assert.equal(digest.missing, null);
    // 같은 업종 행에서도 날짜 누락과 명시적 null은 서로 다른 비교값으로 남긴다.
    await db.query(`UPDATE business_industry
      SET payload = '{"indstrytyCd":"002","vldPrdExprtDt":null}'
      WHERE business_id = 20 AND payload LIKE '%정렬 뒤%'`);
    assert.notEqual((await db.query(digestSql)).rows[0].peer, digest.source);
    await db.query(`UPDATE business_industry SET payload = '{"indstrytyCd":"002","note":"정렬 뒤"}'
      WHERE business_id = 20 AND payload = '{"indstrytyCd":"002","vldPrdExprtDt":null}'`);
    assert.equal((await db.query(digestSql)).rows[0].peer, digest.source);
    // 추천 필드 변경과 같은 비교값을 가진 행의 개수 변경은 각각 해시에 반영한다.
    await db.query("UPDATE business_basic SET payload = replace(payload, '011', '026') WHERE business_id = 20");
    assert.notEqual((await db.query(digestSql)).rows[0].peer, digest.source);
    await db.query("UPDATE business_basic SET payload = replace(payload, '026', '011') WHERE business_id = 20");
    assert.equal((await db.query(digestSql)).rows[0].peer, digest.source);
    await db.query("DELETE FROM business_industry WHERE business_id = 20 AND payload LIKE '%역순%'");
    assert.notEqual((await db.query(digestSql)).rows[0].peer, digest.source);

    // PostgreSQL이 직접 변환할 수 없는 NUL과 기존 제어 문자, 리터럴 이스케이프를 구분한다.
    const controlPayload = JSON.stringify({ hdoffceDivNm: "\u0000\u0001\u0002", corpNm: "\u0000" });
    await db.query("INSERT INTO business_basic VALUES (30,$1)", [controlPayload]);
    const { rows: [controlled] } = await db.query("SELECT * FROM g2b_business_recommendation_items(30)");
    assert.equal(controlled.payload, controlPayload);
    assert.deepEqual(controlled.comparison, { hdoffceDivNm: "\u0001\u0002\u0001\u0001\u0002" });
    const { rows: [controlDigest] } = await db.query(digestSql);
    await db.query("UPDATE business_basic SET payload = $1 WHERE business_id = 30",
      [JSON.stringify({ hdoffceDivNm: "\\u0000", corpNm: "\u0000" })]);
    const { rows: [escaped] } = await db.query("SELECT comparison FROM g2b_business_recommendation_items(30)");
    assert.deepEqual(escaped.comparison, { hdoffceDivNm: "\\u0000" });
    assert.notEqual((await db.query(digestSql)).rows[0].empty, controlDigest.empty);
  } finally {
    // 검증 성공 여부와 관계없이 테스트 DB를 정리하기 전에 연결을 반환한다.
    await db.end();
  }
}

// 실제 격리 PostgreSQL이 제공된 경우에만 증분 마이그레이션을 실행한다.
test("PostgreSQL 23번 사업자 추천 마이그레이션과 공통 비교값을 검증한다", { skip: !testUrl }, verifyBusinessRecommendation);

// 검색 준비 SQL을 실제 마이그레이션이 적용된 격리 PostgreSQL에서 검증한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { Pool } = require("pg");
require("../../scripts/register-project-typescript.cjs");
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
const { G2bDatabase } = require("../../src/server/g2b/repository/database");
const { businessRecommendationSearchCtes, updateBusinessRecommendationVersion } = require("../../src/server/g2b/repository/business-recommendation-data");

// 운영과 분리된 서버만 허용하며 두 독립 소비 쿼리가 같은 준비 행을 참조하게 한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;
const preparedSearch = `WITH ${businessRecommendationSearchCtes}
  SELECT b.recommendation_data_version AS version,
    (SELECT COALESCE(jsonb_agg(item.payload ORDER BY item.kind, item.payload COLLATE "C"), '[]'::jsonb)
      FROM recommendation_search_items item) AS payloads,
    (SELECT COALESCE(jsonb_agg(jsonb_build_array(item.kind, item.comparison)
      ORDER BY item.kind, item.payload COLLATE "C"), '[]'::jsonb)
      FROM recommendation_search_items item) AS comparisons
  FROM recommendation_search_business b`;

/**
 * SQL 문이 동시 갱신을 허용하는 검증 지점에서 실제 대기 상태에 들어갔는지 확인한다.
 * @param {Pool} pool 대기 중인 검색과 별개로 카탈로그를 읽을 연결 풀.
 * @param {number} key 테스트에서만 사용하는 어드바이저리 락 식별자.
 * @returns {Promise<void>} 검색 문이 락 대기 상태에 진입하면 완료된다.
 * @throws 제한 시간에 락 대기를 확인하지 못하면 실패한다.
 */
async function waitForSearch(pool, key) {
  // 임의 대기 시간 대신 실제 PostgreSQL 대기 상태를 기준으로 갱신 시점을 정한다.
  for (let attempt = 0; attempt < 100; attempt++) {
    // 작은 양의 정수 bigint 락은 classid가 0이고 objid에 키가 저장된다.
    const { rows: [state] } = await pool.query(`SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
        AND classid = 0 AND objid = $1::oid AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    ) AS waiting`, [key]);
    // 검색 문이 열려 있는 것이 확인되면 동시 갱신을 진행한다.
    if (state.waiting) return;
    await delay(20);
  }
  // 읽기 문이 시작되기 전에 쓰기가 진행된 결과를 통과시키지 않는다.
  assert.fail("검색 SQL이 검증용 락을 대기하지 않았습니다.");
}

/**
 * 유형별 전체 원본, 공통 비교값, 준비 행 재사용과 읽기 스냅샷을 확인한다.
 * @param {import("node:test").TestContext} t 격리 DB 정리 컨텍스트.
 * @returns {Promise<void>} 실제 PostgreSQL 검증이 성공하면 완료된다.
 * @throws 마이그레이션, 쿼리 또는 기대 결과 검증이 실패하면 원인을 전달한다.
 */
async function verifyPreparedSearch(t) {
  // 버전 23을 적용한 실제 DB와 앱 바인딩 경로를 준비한다.
  const url = await createPostgresTestDatabase(t, testUrl);
  const pool = new Pool({ connectionString: url });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 일반 사업자, 원본 없는 버전 미발급 사업자와 검색 대상에 포함되면 안 되는 별도 사업자를 준비한다.
    await pool.query(`
      INSERT INTO businesses(id,registration_number) VALUES (10,'6078178313'), (20,'2208162517'), (30,'6168122531');
      INSERT INTO business_basic VALUES
        (10,'{ "corpNm":"원본 유지", "rgnCd":"011", "bizno":"00123", "corpBsnsDivCd":"01", "hdoffceDivNm":"본사" }'),
        (30,'{"bizno":"다른 업체"}');
      INSERT INTO business_industry VALUES
        (10,'{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","memo":"가"}'),
        (10,'{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","memo":"나"}');
      INSERT INTO business_product VALUES
        (10,'{"dtilPrdctClsfcNo":"0001","mnfctYn":"Y","rprsntPrdctClsfcNoNmYn":"N","memo":"물품"}');
      INSERT INTO business_sanction VALUES
        (10,'{"rsttProgrsNm":"종료","rsttBgnDate":"20200101","rsttEndDate":"20210101","memo":"제재"}');
      INSERT INTO business_smpp VALUES (10,'women','{"certSeCode":"03"}');
      UPDATE businesses SET recommendation_data_version = public.g2b_business_recommendation_digest(id) WHERE id = 10;
    `);

    // 두 소비 쿼리가 얻은 결과를 비교해 원본 문자열과 13개 비교 필드의 경계를 확인한다.
    const prepared = await db.prepare(preparedSearch).get(10);
    assert.match(prepared.version, /^[0-9a-f]{64}$/);
    assert.deepEqual(prepared.payloads, [
      '{ "corpNm":"원본 유지", "rgnCd":"011", "bizno":"00123", "corpBsnsDivCd":"01", "hdoffceDivNm":"본사" }',
      '{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","memo":"가"}',
      '{"indstrytyCd":"001","vldPrdExprtDt":"20301231","rprsntIndstrytyYn":"Y","memo":"나"}',
      '{"dtilPrdctClsfcNo":"0001","mnfctYn":"Y","rprsntPrdctClsfcNoNmYn":"N","memo":"물품"}',
      '{"rsttProgrsNm":"종료","rsttBgnDate":"20200101","rsttEndDate":"20210101","memo":"제재"}',
    ]);
    assert.deepEqual(prepared.comparisons, [
      ["basic", { bizno: "00123", corpBsnsDivCd: "01", rgnCd: "011", hdoffceDivNm: "본사" }],
      ["industry", { indstrytyCd: "001", vldPrdExprtDt: "20301231", rprsntIndstrytyYn: "Y" }],
      ["industry", { indstrytyCd: "001", vldPrdExprtDt: "20301231", rprsntIndstrytyYn: "Y" }],
      ["product", { dtilPrdctClsfcNo: "0001", mnfctYn: "Y", rprsntPrdctClsfcNoNmYn: "N" }],
      ["sanction", { rsttProgrsNm: "종료", rsttBgnDate: "20200101", rsttEndDate: "20210101" }],
    ]);
    assert.deepEqual(await db.prepare(preparedSearch).get(20), { version: null, payloads: [], comparisons: [] });
    assert.equal(await db.prepare(preparedSearch).get(40), undefined);

    // 실제 실행 계획을 펼쳐 원본 투영은 한 번이고 준비 결과의 소비는 두 번인지 확인한다.
    const explained = await db.prepare(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${preparedSearch}`).get(10);
    const nodes = [explained["QUERY PLAN"][0].Plan];
    let consumerCount = 0;
    let projectionCount = 0;
    for (const node of nodes) {
      // 부모·자식 계획을 모두 검사해 특정 조인이나 최상위 계획 모양에 의존하지 않는다.
      nodes.push(...(node.Plans ?? []));
      if (node["CTE Name"] === "recommendation_search_items") {
        assert.equal(node["Actual Rows"], 5);
        consumerCount++;
      }
      if (node["Function Name"] === "g2b_business_recommendation_items") {
        assert.equal(node["Actual Loops"], 1);
        assert.equal(node["Actual Rows"], 5);
        projectionCount++;
      }
    }
    assert.equal(consumerCount, 2);
    assert.equal(projectionCount, 1);

    // 검색 SQL을 열어 둔 상태에서 별도 트랜잭션으로 원본과 버전을 함께 갱신한다.
    const lockKey = 52723;
    const gate = await pool.connect();
    await gate.query("SELECT pg_advisory_lock($1::bigint)", [lockKey]);
    const gatedSearch = `WITH ${businessRecommendationSearchCtes},
      search_gate AS MATERIALIZED (SELECT pg_advisory_xact_lock(?::bigint))
      SELECT b.recommendation_data_version AS version, item.payload, item.comparison
      FROM search_gate CROSS JOIN recommendation_search_business b
      CROSS JOIN recommendation_search_items item WHERE item.kind = 'basic'`;
    // 락 해제 전에 검색이 실패하면 즉시 거부를 처리하고 결과 검증에서는 원래 예외를 전달한다.
    const pending = db.prepare(gatedSearch).get(10, lockKey);
    pending.catch(function markHandled() {});
    try {
      // 검색 문이 이전 스냅샷을 얻은 뒤 쓰기 트랜잭션을 커밋한다.
      await waitForSearch(pool, lockKey);
      /**
       * 기동된 검색 SQL과 별개로 지역 원본을 교체하고 버전을 실제 저장 함수로 갱신한다.
       * @returns {Promise<void>} 지역과 버전을 함께 저장하면 완료된다.
       * @throws 원본 또는 버전 저장 실패 시 쓰기 트랜잭션을 롤백한다.
       */
      async function changeRegion() {
        // 수집 저장과 같은 잠금 순서로 대상 사업자의 원본 및 버전을 바꾼다.
        await db.prepare("SELECT id FROM businesses WHERE id = ? FOR UPDATE").get(10);
        await db.execute("UPDATE business_basic SET payload = replace(payload, '011', '026') WHERE business_id = 10");
        await updateBusinessRecommendationVersion(db, 10);
      }
      await db.transaction(changeRegion);
    } finally {
      // 실패한 검증에서도 검색을 해제하고 이후 연결 정리가 대기하지 않도록 한다.
      try {
        await gate.query("SELECT pg_advisory_unlock($1::bigint)", [lockKey]);
        await pending;
      } finally {
        gate.release();
      }
    }
    // 진행 중이던 문은 모두 이전 값을 읽고 다음 실행은 모두 변경된 값을 읽는다.
    const held = await pending;
    assert.equal(held.version, prepared.version);
    assert.equal(held.payload, prepared.payloads[0]);
    assert.equal(held.comparison.rgnCd, "011");
    const fresh = await db.prepare(preparedSearch).get(10);
    assert.notEqual(fresh.version, held.version);
    assert.equal(JSON.parse(fresh.payloads[0]).rgnCd, "026");
    assert.equal(fresh.comparisons[0][1].rgnCd, "026");
  } finally {
    // 임시 DB를 제거하기 전에 테스트 풀이 소유한 모든 연결을 닫는다.
    await pool.end();
  }
}

// 후보 검색 조건 없이 준비 단계의 읽기 범위와 실행 시점을 검증한다.
test("PostgreSQL 검색에서 같은 사업자의 원본과 비교값을 한 스냅샷으로 준비한다", { skip: !testUrl }, verifyPreparedSearch);

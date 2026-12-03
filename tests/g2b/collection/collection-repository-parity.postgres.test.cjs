// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 같은 원본과 수집 이력을 양쪽 DB에 적용하여 목록과 검색 파생 결과를 비교한다. */
test("업무 원본의 저장·갱신·삭제가 PostgreSQL 목록과 검색에 반영된다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { createClient } = require("@libsql/client");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { migrateG2bDatabase } = require("../../../src/server/g2b/repository/migrations");
  const pool = new Pool({ connectionString: localUrl });
  const db = new PostgresDatabase(pool);
  const sqlite = createClient({ url: "file::memory:" });

  // 날짜, 제목, 지역, 업종을 포함한 수집 원본과 파생 조회 입력을 만든다.
  const fields = { date: "2026-01-01", posted: "2026-01-01 09:00", written: "2026-01-01",
    released: "2026-01-01", budget: 100, searchTitle: "first title", sortTitle: "first title",
    regions: ["서울"], unrestrictedRegion: 1, businesses: [{ code: "X", label: "물품" }], agencies: [] };
  const input = JSON.stringify({ mock: 0, searchTitle: "first title", singleBusiness: null, fields });
  const noticeInput = JSON.stringify({ mock: 0, fields, orderPlanLookup: "ALIAS", openingSearchTitle: "linked title",
    linkedBusiness: [{ code: "LINK", label: "공사" }], linkedAgency: "연결기관" });
  const noticeData = JSON.stringify({ orderPlanNumber: "PLAN", priorSpecStatus: "unavailable", payload: {
    dmItemMap: { bfSpecRegNo: "SPEC", rgnLmtYn: "Y", prcmBsneSeCd: "X", prcmBsneSeNm: "물품" },
  } });
  // SQL 문자열에 들어가는 JSON은 고정된 테스트 픽스처다.
  const writes = [
    "INSERT INTO g2b_collection_attempts (id, section, number, revision, opening_revision, input, started_at) VALUES (9001, 'order-plans', 'ALIAS', '', '', '{}', '2026-01-01'), (9002, 'prior-specs', 'SPEC', '', '', '{}', '2026-01-01')",
    "INSERT INTO order_plans VALUES ('PLAN', '2026-01-01', '{}', '" + input + "')",
    "INSERT INTO notices VALUES ('BID', '000', '2026-01-01', '" + noticeData + "', '" + noticeInput + "')",
    "INSERT INTO opening_results VALUES ('BID', '000', '001', '2026-01-01', '{}', '" + input + "')",
    "INSERT INTO prior_specs VALUES ('SPEC', '2026-01-01', '{}', '" + input + "')",
    "INSERT INTO contract_requests VALUES ('REQUEST', '000', '2026-01-01', '{}', '" + input + "')",
    "INSERT INTO contracts VALUES ('CONTRACT', '000', '2026-01-01', '{}', '" + input + "')",
    "UPDATE notices SET query_data = '" + noticeInput.replaceAll("first title", "second title").replace("linked title", "new linked title") + "' WHERE number = 'BID'",
    "UPDATE order_plans SET query_data = '" + input.replaceAll("first title", "second title") + "' WHERE number = 'PLAN'",
    "UPDATE prior_specs SET query_data = '" + input.replaceAll("first title", "second title") + "' WHERE number = 'SPEC'",
    "UPDATE contract_requests SET data = '{\"detail\":{\"prcmBsneAreaNm\":\"물품\"}}' WHERE number = 'REQUEST'",
    "UPDATE contracts SET query_data = '" + input.replace('"code":"X"', '"code":"Y"') + "' WHERE number = 'CONTRACT'",
    "DELETE FROM notices WHERE number = 'BID'",
    "DELETE FROM opening_results WHERE number = 'BID'",
    "DELETE FROM order_plans WHERE number = 'PLAN'",
    "DELETE FROM prior_specs WHERE number = 'SPEC'",
    "DELETE FROM contract_requests WHERE number = 'REQUEST'",
    "DELETE FROM contracts WHERE number = 'CONTRACT'",
    "DELETE FROM g2b_collection_attempts WHERE id IN (9001, 9002)",
  ];
  // 두 엔진에서 비교할 파생 테이블과 업무별 표시 값을 정의한다.
  const reads = [
    "SELECT number, revision, collected_at FROM g2b_notice_list ORDER BY number, revision",
    "SELECT number, revision, sorttitle FROM g2b_opening_result_list ORDER BY number, revision",
    "SELECT number, visible, latest_id FROM g2b_order_plan_list ORDER BY number",
    "SELECT number, visible FROM g2b_prior_spec_list ORDER BY number",
    "SELECT number, sorttitle FROM g2b_contract_request_list ORDER BY number",
    "SELECT number, sorttitle FROM g2b_contract_list ORDER BY number",
    "SELECT * FROM g2b_order_plan_aliases ORDER BY lookup_number",
    "SELECT * FROM g2b_prior_spec_unavailable_links ORDER BY notice_number",
    "SELECT * FROM g2b_notice_region_keys ORDER BY kind, region, number, revision, opening_revision",
    "SELECT * FROM g2b_list_business_keys ORDER BY section, business, number, revision, opening_revision",
    "SELECT * FROM g2b_notice_list_options ORDER BY kind, value",
    "SELECT * FROM g2b_contract_list_businesses ORDER BY pair",
    "SELECT * FROM g2b_contract_request_list_businesses ORDER BY label",
    "SELECT * FROM g2b_prior_spec_list_businesses ORDER BY pair",
    "SELECT * FROM g2b_opening_result_list_businesses ORDER BY pair",
    "SELECT * FROM g2b_list_date_buckets ORDER BY section, bucket",
    "SELECT * FROM g2b_number_search_grams ORDER BY section, source, gram, number, revision, opening_revision",
    "SELECT * FROM g2b_collection_list_counts ORDER BY section, scope",
  ];

  /**
   * 드라이버마다 다른 컬럼 대소문자와 정수 표현을 비교 가능한 형태로 맞춘다.
   * @param rows SQL 조회 결과.
   * @returns 동일한 컬럼 이름과 정수 표현으로 정리된 결과.
   */
  function comparable(rows) {
    return rows.map((row) => JSON.stringify(Object.fromEntries(Object.entries(row).map(([key, value]) =>
      [key.toLowerCase(), typeof value === "number" || typeof value === "bigint" ? String(value) : value])))).sort();
  }

  // 업무 원본과 파생 데이터의 모든 열을 읽어 내부 표현까지 이전 상태와 비교한다.
  const rollbackTables = [
    "notices", "order_plans", "prior_specs", "contract_requests", "contracts", "opening_results", "g2b_collection_attempts",
    "g2b_notice_list", "g2b_order_plan_list", "g2b_prior_spec_list", "g2b_contract_request_list",
    "g2b_contract_list", "g2b_opening_result_list", "g2b_number_search_grams",
    "g2b_notice_region_keys", "g2b_list_business_keys", "g2b_notice_list_options", "g2b_order_plan_list_businesses",
    "g2b_prior_spec_list_businesses", "g2b_contract_request_list_businesses", "g2b_contract_list_businesses",
    "g2b_opening_result_list_businesses", "g2b_collection_list_counts", "g2b_list_date_buckets",
    "g2b_order_plan_aliases", "g2b_prior_spec_unavailable_links",
  ];

  /**
   * 트랜잭션 경계에 따라 현재 연결에서 보이는 데이터 상태를 기록한다.
   * @returns 테이블별로 정렬한 전체 행 스냅샷.
   */
  async function readData() {
    // 고정된 테이블 목록을 순서대로 조회한다.
    const snapshot = {};
    for (const table of rollbackTables) {
      snapshot[table] = comparable((await db.execute("SELECT * FROM " + table)).rows);
    }
    return snapshot;
  }

  try {
    // SQLite는 기존 마이그레이션의 최종 상태를 기준으로 사용한다.
    await migrateG2bDatabase(sqlite);
    // 트랜잭션 전 기준 상태를 기록하고 삭제 검증 뒤에도 일부 변경을 남겨 롤백을 검증한다.
    const before = await readData();
    const scenario = [...writes, ...writes.slice(0, 7)];
    /** 업무 원본 변경마다 파생 결과를 비교하고 PostgreSQL 테스트 데이터를 롤백한다. */
    await assert.rejects(db.transaction(async () => {
      for (const write of scenario) {
        await sqlite.execute(write);
        await db.execute(write);
        for (const read of reads) {
          assert.deepEqual(comparable((await db.execute(read)).rows), comparable((await sqlite.execute(read)).rows), read + " / " + write.split(" ").slice(0, 3).join(" "));
        }
        // 개찰 목록에 표시할 연결 업종과 기관은 JSON 직렬화 순서를 제외하고 비교한다.
        const openingFields = "SELECT fields FROM g2b_opening_result_list WHERE number = 'BID'";
        const pgFields = (await db.execute(openingFields)).rows[0]?.fields;
        const sqliteFields = (await sqlite.execute(openingFields)).rows[0]?.fields;
        assert.deepEqual(pgFields == null ? pgFields : JSON.parse(pgFields),
          sqliteFields == null ? sqliteFields : JSON.parse(sqliteFields));
      }
      // 삭제 뒤 다시 저장한 원본과 파생 데이터가 롤백 시점에 실제로 존재해야 한다.
      const pending = await readData();
      for (const table of ["notices", "g2b_notice_list", "g2b_number_search_grams", "g2b_notice_region_keys",
        "g2b_list_business_keys", "g2b_collection_list_counts", "g2b_list_date_buckets",
        "g2b_order_plan_aliases", "g2b_prior_spec_unavailable_links"]) {
        assert.notDeepEqual(pending[table], before[table], table);
      }
      throw new Error("업무 픽스처 롤백");
    }), (error) => {
      // 예상한 롤백 외에는 원인과 SQL 진단을 보존한다.
      if (error.message !== "업무 픽스처 롤백") throw error;
      return true;
    });
    // 별도 쿼리에서 읽은 롤백 후 상태가 모든 테이블에서 기준과 일치해야 한다.
    assert.deepEqual(await readData(), before);
  } finally {
    // 임시 SQLite와 PostgreSQL 연결을 정리한다.
    sqlite.close();
    await pool.end();
  }
});

const assert = require("node:assert/strict");
const { test } = require("node:test");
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

/** 독립 PostgreSQL 워커 이력 시작은 한 문장으로 잠금을 얻고, 반환 행이 없으면 실행권 상실로 처리한다. */
test("PostgreSQL 워커 이력 시작은 한 문장으로 실행권과 삽입을 처리한다", async () => {
  // 실제 어댑터의 SQL 경로를 사용하고 드라이버에서 호출과 반환 행을 제어한다.
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../../src/server/g2b/repository/database");
  const { openCollectionAttempts } = require("../../src/server/g2b/repository/collection-attempts");
  const calls = [];
  let rows = [{ id: "17" }];
  /** 준비된 SQL을 기록하고 DB가 반환한 이력 행을 모의한다. */
  async function query(sql, args) {
    calls.push([sql, args]);
    return { rows, rowCount: rows.length };
  }
  // 기존 경로도 실행되도록 전용 연결을 제공해 호출 수 차이를 단언한다.
  const db = new G2bDatabase(new PostgresDatabase({ query, connect: async () => ({ query, release() {} }) }));
  const attempts = openCollectionAttempts(db);
  const input = { section: "notices", number: "R26BK01813455", revision: "000" };
  assert.equal(await withNoticeWorkerToken("worker-token", () => attempts.start(input, 42)), 17);
  // 실행권, 대상 잠금, 실제 삽입이 같은 문장에 있고 토큰은 바인딩되는지 확인한다.
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /g2b_notice_worker_lease[\s\S]+FOR UPDATE[\s\S]+pg_advisory_xact_lock[\s\S]+INSERT INTO g2b_collection_attempts/);
  assert.equal(calls[0][1][0], "worker-token");
  assert.equal(calls[0][1].at(-1), 42);
  // 실행권 조건이 불충족된 경우에도 재시도 없이 같은 오류를 전달한다.
  rows = [];
  await assert.rejects(withNoticeWorkerToken("expired-token", () => attempts.start(input)), NoticeWorkerLeaseLostError);
  assert.equal(calls.length, 2);
});

// 실제 검증은 명시적으로 전달한 임시 로컬 DB에서만 실행한다.
const localUrl = process.env.G2B_POSTGRES_TEST_URL;

/** PostgreSQL 목록의 실제 생성 SQL과 공개 응답에서 수집 이력 의존이 제거되는지 확인한다. */
test("PostgreSQL 공고 목록은 공개 조회와 관리자 이력을 분리한다", async () => {
  // 실제 저장소의 페이지 SQL을 생성하고 드라이버에서 최종 문장과 반환 열을 확인한다.
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../src/server/g2b/repository/notice-list-page");
  const calls = [];
  const db = new G2bDatabase(new PostgresDatabase({
    /** 목록에서 사용한 SQL을 기록하고 공개 및 관리자 응답에 해당하는 행을 반환한다. */
    async query(sql) {
      calls.push(sql);
      const row = { number: "TEST", total: "1", collected: "1", selectedCount: "1" };
      return { rows: [sql.includes("g2b_collection_attempts") ? { ...row, id: "42" } : row] };
    },
  }));
  // 공개 페이지와 관리자 기본·날짜 구간·날짜 범위 페이지에서 각각 이력 연결을 확인한다.
  const options = { where: [], values: [], order: "posted", ascending: false, excludeMockNotices: true, grams: [] };
  const result = await queryNoticePage(db, { status: "collected", page: 1 }, { ...options, publicView: true });
  assert.doesNotMatch(calls.at(-1), /latest_id|g2b_collection_attempts|attempt\.diagnostics/);
  assert.equal(Object.hasOwn(result.rows[0], "id"), false);
  for (const [page, where, values] of [[1, [], []], [10000, [], []], [10000, ["posted >= ?"], ["2026-01-01"]]]) {
    const admin = await queryNoticePage(db, { status: "total", page },
      { ...options, ascending: true, excludeMockNotices: false, where, values });
    assert.doesNotMatch(calls.at(-1), /latest_id/);
    assert.match(calls.at(-1), /LEFT JOIN LATERAL[\s\S]+ORDER BY id DESC LIMIT 1/);
    assert.equal(admin.rows[0].id, 42);
  }
});

/** 002 중간 파일에서 충돌시켜 앞서 실행한 SQL과 버전 기록의 롤백을 확인한다. */
test("002 마이그레이션 실패는 해당 버전 전체를 롤백하고 재실행할 수 있다", { skip: !localUrl }, async () => {
  // 빈 루프백 DB만 사용하고 자식 프로세스에 동일한 연결을 전달한다.
  const url = new URL(localUrl);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const { spawnSync } = require("node:child_process");
  const { Client } = require("pg");
  const env = { ...process.env, DATABASE_URL_UNPOOLED: localUrl };
  const script = join(__dirname, "../../scripts/g2b-postgres-migrate.cjs");
  const initial = readFileSync(join(__dirname, "../../src/server/g2b/repository/postgres/001-initial.sql"), "utf8");
  const client = new Client({ connectionString: localUrl });

  /**
   * 마이그레이션으로 생성되는 공개 스키마의 함수·트리거와 적용 이력을 읽는다.
   * @returns 스키마 변경과 버전 기록을 비교할 스냅샷.
   */
  async function readSchema() {
    // 함수에는 인자 서명을, 트리거에는 대상 릴레이션을 함께 기록한다.
    const functions = await client.query(`SELECT p.oid::regprocedure::text AS signature
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' ORDER BY signature`);
    const triggers = await client.query(`SELECT c.relname AS relation, t.tgname AS trigger
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND NOT t.tgisinternal ORDER BY relation, trigger`);
    const versions = await client.query("SELECT version FROM g2b_schema_migrations ORDER BY version");
    // 실행 전후에 비교할 카탈로그와 버전 기록을 반환한다.
    return { functions: functions.rows, triggers: triggers.rows, versions: versions.rows };
  }

  // 실제 001 SQL을 먼저 적용하고 이미 완료된 설치 상태를 만든다.
  await client.connect();
  try {
    await client.query(initial);
    await client.query("CREATE TABLE g2b_schema_migrations (version integer PRIMARY KEY); INSERT INTO g2b_schema_migrations VALUES (1)");
    // 002의 세 번째 파일인 발주계획 투영 함수와 동일한 서명을 미리 등록한다.
    await client.query("CREATE FUNCTION apply_g2b_order_plan_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$");
    const before = await readSchema();

    // 앞선 002 파일들이 실행된 뒤 발주계획 함수에서 중복 오류가 나야 한다.
    const failed = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    assert.ifError(failed.error);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /42723/);
    // 002의 함수와 트리거가 남지 않고 001 상태와 이력이 모두 유지되어야 한다.
    assert.deepEqual(await readSchema(), before);
    assert.deepEqual(before.versions, [{ version: 1 }]);
    assert.equal((await client.query("SELECT pending FROM g2b_notice_queue_counts WHERE id = 1")).rows[0]?.pending, "0");

    // 중복 함수만 제거하고 같은 실행기로 002부터 끝까지 적용한다.
    await client.query("DROP FUNCTION apply_g2b_order_plan_list_refresh_key()");
    const retried = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    assert.ifError(retried.error);
    assert.equal(retried.status, 0, retried.stderr);
    const after = await readSchema();
    // 재시도 후 공고 목록 분리까지 모든 버전이 기록됐는지 확인한다.
    assert.deepEqual(after.versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((version) => ({ version })));
    // 앞서 롤백한 객체와 후속 버전의 대표 트리거가 다시 설치되었는지 확인한다.
    assert.ok(after.functions.some(({ signature }) => signature === "g2b_projection_array(jsonb)"));
    for (const name of ["g2b_notice_list_refresh_key", "g2b_notice_list_number_grams_insert", "g2b_prior_spec_unavailable_notice"]) {
      assert.ok(after.triggers.some(({ trigger }) => trigger === name), name);
    }
  } finally {
    // 검사에 사용한 로컬 연결을 닫는다.
    await client.end();
  }
});

/** 빈 DB 설치를 재실행하고 실제 PostgreSQL의 저장, 큐 트리거, 롤백을 확인한다. */
test("로컬 PostgreSQL 초기 설치와 큐 집계가 일관된다", { skip: !localUrl }, async () => {
  // 운영 연결이나 외부 데이터베이스의 변경을 차단한다.
  const url = new URL(localUrl);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { execFileSync } = require("node:child_process");
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  // 비밀값은 자식 프로세스의 환경으로만 전달한다.
  const env = { ...process.env, DATABASE_URL_UNPOOLED: localUrl };
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env });
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env });

  // 실제 연결로 테스트 행을 쓰고 모든 변경을 마지막에 롤백한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new PostgresDatabase(pool);
  try {
    const { rows: versions } = await db.execute("SELECT version FROM g2b_schema_migrations ORDER BY version");
    // 빈 DB의 초기 설치와 재실행을 거쳐도 각 버전이 한 번씩만 기록되어야 한다.
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((version) => ({ version })));
    /** 목록의 기준 조회와 후속 페이지가 하나의 읽기 스냅샷을 유지하는지 확인한다. */
    await db.transaction(async () => {
      // 읽기 트랜잭션의 첫 조회 이후 독립 연결에서 같은 집계 행을 갱신한다.
      const first = await db.execute("SELECT pending FROM g2b_notice_queue_counts WHERE id = 1");
      await pool.query("UPDATE g2b_notice_queue_counts SET pending = 1 WHERE id = 1");
      const second = await db.execute("SELECT pending FROM g2b_notice_queue_counts WHERE id = 1");
      // 뒤이은 조회에는 트랜잭션의 최초 스냅샷이 남아 있어야 한다.
      assert.deepEqual(second.rows, first.rows);
    }, false);
    // 큐 테스트가 사용하는 초기 상태를 복원한다.
    await pool.query("UPDATE g2b_notice_queue_counts SET pending = 0 WHERE id = 1");
    /** 쓰기 결과와 트리거의 파생 상태를 검증하고 롤백을 유도한다. */
    await assert.rejects(db.transaction(async () => {
      // 새 공고 작업은 생성 ID와 함께 대기 건수에 반영된다.
      const { rows: [job], rowsAffected } = await db.execute(
        "INSERT INTO g2b_notice_jobs (number, revision, input, force, automaticWalkId) VALUES ($1, '000', '{}', 0, 1) RETURNING id",
        ["FOUNDATION-TEST"],
      );
      assert.equal(rowsAffected, 1);
      // 완료 처리로 집계와 후속 첨부 이벤트가 같은 트랜잭션에서 갱신된다.
      await db.execute("UPDATE g2b_notice_jobs SET status = 'succeeded' WHERE id = $1", [job.id]);
      const { rows: [counts] } = await db.execute("SELECT pending, completed FROM g2b_notice_queue_counts");
      assert.deepEqual(counts, { pending: "0", completed: "1" });
      const { rows: [attachment] } = await db.execute("SELECT completion_id FROM g2b_attachment_events WHERE number = $1", ["FOUNDATION-TEST"]);
      assert.equal(attachment.completion_id, job.id);
      // 목록 행의 날짜와 수집 상태가 바뀌면 전체 집계와 날짜별 집계도 이동한다.
      await db.execute("INSERT INTO g2b_notice_list (number, revision, opening_revision, is_mock, posted) VALUES ($1, '000', '', 0, '2026-01-01 09:00')", ["FOUNDATION-TEST"]);
      await db.execute("UPDATE g2b_notice_list SET posted = '2026-01-01 10:00', collected_at = '2026-01-01' WHERE number = $1", ["FOUNDATION-TEST"]);
      assert.deepEqual((await db.execute("SELECT total, collected FROM g2b_collection_list_counts WHERE section = 'notices' AND scope = 'all'")).rows,
        [{ total: "1", collected: "1" }]);
      assert.deepEqual((await db.execute("SELECT bucket, count, collected FROM g2b_list_date_buckets WHERE section = 'notices'")).rows,
        [{ bucket: "12026-01-01 10", count: "1", collected: "1" }]);
      throw new Error("실제 DB 롤백 확인");
    }), /실제 DB 롤백 확인/);
    // 롤백 후 본문과 트리거 변경 사항이 모두 없어야 한다.
    assert.equal((await db.execute("SELECT 1 FROM g2b_notice_jobs WHERE number = $1", ["FOUNDATION-TEST"])).rowsAffected, 0);
    assert.equal((await db.execute("SELECT 1 FROM g2b_attachment_events WHERE number = $1", ["FOUNDATION-TEST"])).rowsAffected, 0);
    assert.deepEqual((await db.execute("SELECT pending, completed FROM g2b_notice_queue_counts")).rows, [{ pending: "0", completed: "0" }]);
  } finally {
    // 테스트 성공 여부와 관계없이 풀을 닫는다.
    await pool.end();
  }
});

/** 같은 원본과 수집 이력을 양쪽 DB에 적용하여 목록과 검색 파생 결과를 비교한다. */
test("업무 원본의 저장·갱신·삭제가 PostgreSQL 목록과 검색에 반영된다", { skip: !localUrl }, async () => {
  // 앞선 설치 검증과 동일한 루프백 DB를 사용한다.
  const url = new URL(localUrl);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { createClient } = require("@libsql/client");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { migrateG2bDatabase } = require("../../src/server/g2b/repository/migrations");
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

/** 이미 설치된 로컬 스키마에서 가입과 공고 요청 경합의 실제 PostgreSQL 동작을 검증한다. */
test("PostgreSQL 인증 가입과 공고 요청 및 실행권은 동시 요청을 처리한다", { skip: !localUrl }, async () => {
  // 운영 설정과 관계없이 테스트에 명시한 루프백 연결만 사용한다.
  const url = new URL(localUrl);
  assert.ok(["postgresql:", "postgres:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { execFileSync } = require("node:child_process");
  const { Pool } = require("pg");
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { resolveEnrollment } = require("../../src/server/auth/enrollment");
  const { openAuthRepository } = require("../../src/server/auth/repository");
  const { openNoticeQueue } = require("../../src/server/g2b/repository/notice-queue");
  const { acquireNoticeWorkerLease } = require("../../src/server/g2b/repository/notice-worker-lease");
  const { openDictionaryQueue } = require("../../src/server/collections/dictionary-queue");
  // 별도 실행이 가능하도록 실제 마이그레이션 실행기로 필요한 스키마를 준비한다.
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env: { ...process.env, DATABASE_URL_UNPOOLED: localUrl } });
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const auth = openAuthRepository(db);
  const queue = openNoticeQueue(db);
  const dictionaries = openDictionaryQueue(db);
  // 실제 사용자 정보와 겹치지 않는 테스트용 가입과 수집 기간을 사용한다.
  const identity = { provider: "google", providerUserId: "local-postgres-stage2", email: "stage2@example.test", nickname: "테스트", image: null };
  const consent = [{ id: "terms", version: "1", agreed: true }];
  const period = { startMinute: "2026-01-01T09:00", endMinute: "2026-01-01T09:29" };
  try {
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

    // 같은 요청 키로 동시에 접수하면 같은 ID를 반환하고 다른 기간의 재사용은 거절한다.
    const run = await Promise.all([queue.enqueueRun(period, "stage2-race"), queue.enqueueRun(period, "stage2-race")]);
    assert.equal(run[0], run[1]);
    await assert.rejects(queue.enqueueRun({ ...period, endMinute: "2026-01-01T09:59" }, "stage2-race"), RangeError);
    // 접수한 기간의 목록 탐색과 후속 상세 수집을 각 트랜잭션에서 진행한다.
    assert.equal((await queue.claimNext(0, true)).run.id, run[0]);
    const targets = Array.from({ length: 22 }, (_, index) => ({
      number: "LOCAL" + index, revision: "000", methodCode: "", title: String(index),
    }));
    await queue.finishRun(run[0], { kind: "targets", targets: [...targets, targets[0]] });
    let page = await queue.listRunNotices(run[0], "all");
    assert.deepEqual(page.items.map(({ number }) => number), targets.slice(0, 20).map(({ number }) => number));
    assert.ok(page.next);
    page = await queue.listRunNotices(run[0], "all", page.next);
    assert.deepEqual(page.items.map(({ number }) => number), ["LOCAL20", "LOCAL21"]);
    assert.deepEqual((await queue.numberRunNotices(run[0], "all", 2)).items, page.items);
    // 중복 선점이 없고 실패한 상세는 대기 시각 이후 같은 ID로 다시 실행된다.
    const details = (await Promise.all([queue.claim(0), queue.claim(0)])).filter(Boolean);
    assert.equal(details.length, 1);
    assert.equal(details[0].input.number, "LOCAL0");
    await queue.finish(details[0].id, { kind: "failure", error: "실패" }, 0);
    const retryTime = await queue.nextRetryAt();
    assert.ok(retryTime > 0);
    const detail = await queue.claim(retryTime);
    assert.equal(detail.id, details[0].id);
    await queue.finish(detail.id, { kind: "success", related: [], result: { title: "완료" } }, retryTime);
    assert.equal((await queue.getRunSummary(run[0])).succeededCount, 1);
    // 나머지 수동 작업을 완료한 뒤 자동 스케줄의 동시 접수와 목록 갱신을 확인한다.
    for (const target of targets.slice(1)) {
      const pending = await queue.claim(retryTime);
      assert.equal(pending.input.number, target.number);
      await queue.finish(pending.id, { kind: "success", related: [], result: {} }, retryTime);
    }
    const scheduledAt = Date.parse("2026-01-01T09:30:00+09:00");
    await queue.automatic.update({ action: "start", startMinute: period.startMinute, interval: 30 }, scheduledAt);
    await Promise.all([queue.automatic.tick(scheduledAt), queue.automatic.tick(scheduledAt)]);
    const automaticRuns = await db.prepare("SELECT count(*) AS count FROM g2b_notice_runs WHERE source = 'automatic'").get();
    assert.equal(Number(automaticRuns.count), 1);
    const automaticRun = await queue.claimRun("automatic");
    await queue.finishRun(automaticRun.id, { kind: "targets", targets: [{ ...targets[0], number: "LOCAL-AUTO", methodCode: "10" }] });
    assert.equal((await queue.automatic.get()).counts.pending, 1);
    assert.equal((await queue.automatic.list("all")).items[0].methodCode, "10");
    assert.equal((await queue.automatic.numberNotices("all", 1)).items[0].number, "LOCAL-AUTO");

    // 공고 실행권은 하나만 발급되며, 반납한 토큰으로는 후속 쓰기를 할 수 없다.
    const leases = await Promise.all([acquireNoticeWorkerLease(db), acquireNoticeWorkerLease(db)]);
    const acquired = leases.filter(Boolean);
    assert.equal(acquired.length, 1);
    const [lease] = acquired;
    assert.equal(await lease.renew(), true);
    await lease.release();
    await assert.rejects(withNoticeWorkerToken(lease.token, () =>
      db.prepare("UPDATE g2b_notice_queue SET generation = generation + 1 WHERE id = 1").run()), NoticeWorkerLeaseLostError);

    // 사전 접수와 작업 선점이 겹치더라도 한 작업과 한 실행권만 유지한다.
    const now = 1_800_000_000_000;
    await dictionaries.configure("industry-law", true, 7, now);
    const requests = await Promise.all([dictionaries.enqueueManual(["industry-law"], now), dictionaries.enqueueManual(["industry-law"], now)]);
    assert.deepEqual(requests[0], requests[1]);
    const claims = await Promise.all([dictionaries.claim(now), dictionaries.claim(now)]);
    assert.deepEqual(claims.map(({ kind }) => kind).sort(), ["busy", "job"]);
    const task = claims.find(({ kind }) => kind === "job");
    await dictionaries.finish(task.id, task.token, "updated", now + 1);
    // 자동 실행은 실패 후 예약 시각에 재시도되고 같은 작업 ID를 유지한다.
    await dictionaries.configure("legal-districts", true, 7, now);
    await dictionaries.tick(now);
    const automatic = await dictionaries.claim(now);
    assert.equal(automatic.kind, "job");
    const retryAt = await dictionaries.finish(automatic.id, automatic.token, { retry: true }, now + 1);
    assert.ok(retryAt > now);
    assert.equal((await dictionaries.claim(retryAt - 1)).kind, "empty");
    const retry = await dictionaries.claim(retryAt);
    assert.equal(retry.id, automatic.id);
    await dictionaries.finish(retry.id, retry.token, "unchanged", retryAt + 1);

    // 첨부 작업은 실행권을 가진 워커만 선점하고 배치 본문을 저장한다.
    const { openAttachmentDispatch } = require("../../src/server/g2b/repository/attachment-dispatch");
    const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
    const { readAttachmentResultUnit } = require("../../src/server/g2b/repository/attachment-results");
    const { readAttachmentExtractionSettings, writeAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
    const settings = await readAttachmentExtractionSettings(db);
    await writeAttachmentExtractionSettings(db, settings);
    const file = { id: "local-stage2-file", filename: "fixture.pdf", owner: { section: "notices", number: "LOCAL", revision: "000" } };
    const queued = await openAttachmentQueue(db).enqueue(file, true);
    assert.equal(queued.shouldDispatch, true);
    const dispatch = openAttachmentDispatch(db);
    const reservation = await dispatch.reserve();
    assert.ok(reservation);
    const attachmentLease = await dispatch.acquireWorker(reservation);
    assert.ok(attachmentLease);
    const attachments = openAttachmentQueue(db, attachmentLease.token);
    const claimsForFile = await Promise.all([attachments.claim(), attachments.claim()]);
    const claim = claimsForFile.find(Boolean);
    assert.equal(claimsForFile.filter(Boolean).length, 1);
    assert.equal(claim.file.id, file.id);
    // 첫 페이지에 본문과 두 번째에 빈 단위를 제공해 배치 저장을 검사한다.
    const firstUnit = { blocks: [{ id: "1", kind: "paragraph", text: "첫 페이지" }] };
    assert.equal(await attachments.finish(claim, { hash: "stage2-fixture-hash", extraction: {
      format: "pdf", version: "local", result: { document: { schemaVersion: 1, units: [firstUnit, { blocks: [] }] } },
    } }), true);
    const saved = await attachments.status(file.id);
    assert.equal(saved.status, "succeeded");
    // 저장한 첫 단위는 구조화 문서와 스키마 버전으로 조회되어야 한다.
    assert.deepEqual(await readAttachmentResultUnit(db, Number(saved.resultId), 1),
      { unitNumber: 1, document: { schemaVersion: 1, ...firstUnit } });
    await attachmentLease.release();
  } finally {
    // 검증이 다른 기반 테스트의 기준 상태를 바꾸지 않도록 픽스처와 연결을 정리한다.
    try {
      await db.execute("DELETE FROM auth_users WHERE email = 'stage2@example.test'");
      await db.execute("DELETE FROM g2b_notice_runs WHERE requestKey = 'stage2-race'");
    } finally {
      await pool.end();
    }
  }
});

/** 기존 저장소 진입점에서 원본과 조회 데이터가 함께 저장되는지 검증한다. */
test("PostgreSQL 업무 원본과 사업자 수집 저장소를 실행한다", { skip: !localUrl }, async () => {
  // 임시 로컬 연결을 확인하고 실제 마이그레이션으로 테이블을 준비한다.
  const url = new URL(localUrl);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { execFileSync } = require("node:child_process");
  const { getG2bDatabase, getG2bRepository, closeG2bDatabase } = require("../../src/server/g2b/repository");
  const { openBusinessInformation } = require("../../src/server/g2b/repository/business-information");
  const { openInterests } = require("../../src/server/g2b/repository/interests");
  // 웹과 워커의 공통 진입점에 동일한 로컬 연결을 전달한다.
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  const db = getG2bDatabase();
  const store = getG2bRepository();
  assert.equal(db.dialect, "postgres");
  const business = openBusinessInformation(db);
  const collectedAt = "2026-01-02T00:00:00Z";
  const notice = { number: "STORAGE-BID", revision: "000", collectedAt, title: "원본 공고",
    payload: { dmItemMap: { bidPbancNo: "STORAGE-BID", bidPbancOrd: "000", prcmBsneSeCd: "01", oderPlanNo: "STORAGE-PLAN" } } };
  const rollback = new Error("업무 저장 검증 롤백");
  try {
    // 후속 통합 테스트가 빈 스키마를 검증하므로 이 테스트의 스키마가 설치된 상태에서만 실행한다.
    execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env: { ...process.env, DATABASE_URL_UNPOOLED: localUrl } });
    /** 각 저장 진입점이 정상 원본과 조회 데이터를 반영한 뒤 테스트 변경을 롤백한다. */
    await assert.rejects(db.transaction(async () => {
      // 원본 저장 후 같은 키의 오래된 응답은 현재 공고를 덮어쓰지 않는다.
      await store.save(notice);
      await store.save({ ...notice, title: "이전 공고", collectedAt: "2026-01-01T00:00:00Z" });
      assert.deepEqual(await store.findUsableNotice(notice), notice);
      assert.equal((await store.list()).find(({ number }) => number === notice.number).title, notice.title);
      assert.deepEqual(await store.findNoticesForOrderPlan("STORAGE-PLAN"), [{ number: notice.number, revision: notice.revision }]);
      // 공고 화면의 검색과 모의공고 제외 조건을 실제 목록 진입점으로 확인한다.
      const { parseNoticeListQuery } = require("../../src/entities/notice/model/notice-list-query");
      const notices = store.collectionAttempts.noticeList;
      const publicScope = { excludeMockNotices: true };
      const noticePage = await notices.page(parseNoticeListQuery({ field: "title", q: "원본" },
        await notices.regions(publicScope), await notices.businesses(publicScope)), publicScope);
      assert.equal(noticePage.rows[0]?.number, notice.number);

      // 발주계획 첨부는 일치하는 수집 시각에 한 번만 반영하고 원본 payload를 보존한다.
      const plan = { number: "STORAGE-PLAN", collectedAt, payload: { dlOderPlanM: { bizNm: "발주계획", itemNm: "원본\0품명" } } };
      const attachments = { dlUntyAtchFileL: [] };
      await store.saveOrderPlan(plan);
      await store.saveOrderPlanAttachments(plan.number, collectedAt, attachments);
      await store.saveOrderPlanAttachments(plan.number, collectedAt, { dlUntyAtchFileL: [{ atchFileSqno: 1 }] });
      assert.deepEqual(await store.findOrderPlan(plan.number), { ...plan, attachments });
      // 발주계획의 사업명 검색은 첨부가 추가된 원본과 같은 목록 키를 반환한다.
      const { parseOrderPlanListQuery } = require("../../src/entities/order-plan/model/order-plan-list-query");
      const plans = store.collectionAttempts.orderPlanList;
      const planPage = await plans.page(parseOrderPlanListQuery({ field: "title", q: "발주" }, await plans.businesses()));
      assert.equal(planPage.rows[0]?.number, plan.number);

      // 각 업무의 키와 원본 형식을 그대로 저장하고 상세 진입점에서 복원한다.
      const spec = { number: "STORAGE-SPEC", collectedAt, payload: { dlBfSpecM: {
        bfSpecNm: "사전규격", prcmBsneSeCd: "01", alotBgtPrspAmt: 500, specRlsDt: "2026/01/02 10:00",
      } } };
      const contract = { number: "STORAGE-CONTRACT", revision: "00", collectedAt, detail: {
        ctrtNm: "계약", prcmBsneSeCd: "05", dmstUntyGrpNm: "테스트기관", frstCtrtDt: "20260102",
      } };
      const request = { number: "STORAGE-REQUEST", revision: "000", collectedAt,
        detail: { bizNm: "계약 요청", prcmBsneAreaCd: "조070001", prcmBsneAreaNm: "물품" },
        items: [{ dtlsPrnm: "테스트 물품" }] };
      const opening = { number: notice.number, revision: notice.revision, openingRevision: "001", collectedAt, results: [] };
      await store.savePriorSpec(spec);
      await store.saveContract(contract);
      await store.saveContractRequest(request);
      await store.saveOpeningResult(opening);
      assert.deepEqual(await store.findPriorSpec(spec.number), spec);
      assert.deepEqual(await store.findContract(contract), contract);
      // 계약 목록은 화면과 같은 URL 파서로 제목 검색, 날짜 범위와 깊은 페이지 보정을 실행한다.
      const { parseContractListQuery } = require("../../src/entities/contract/model/contract-list-query");
      const contractList = store.collectionAttempts.contractList;
      const options = await contractList.businesses();
      const titlePage = await contractList.page(parseContractListQuery({ q: "계약", field: "title", business: "05" }, options));
      assert.equal(titlePage.rows[0]?.number, contract.number);
      assert.equal(titlePage.rows[0]?.title, contract.detail.ctrtNm);
      const deepPage = await contractList.page(parseContractListQuery({ page: "65", sort: "date-asc" }, options));
      assert.equal(deepPage.page, 1);
      assert.equal(deepPage.rows[0]?.number, contract.number);
      const rangePage = await contractList.page(parseContractListQuery({ page: "65", sort: "date-asc",
        dateFrom: "2026-01-01", dateTo: "2026-01-03" }, options));
      assert.equal(rangePage.rows[0]?.number, contract.number);
      assert.deepEqual(await store.findContractRequest(request), request);
      // 계약요청은 여러 품목 중 일치하는 요청을 한 행으로 반환한다.
      const { parseContractRequestListQuery } = require("../../src/entities/contract-request/model/contract-request-list-query");
      const requests = store.collectionAttempts.contractRequestList;
      const requestPage = await requests.page(parseContractRequestListQuery({ field: "item", q: "물품" }, await requests.businesses()));
      assert.deepEqual(requestPage.rows.map(({ number }) => number), [request.number]);
      // JSON NUL과 문자 그대로의 이스케이프를 원본에 남기고 검색에서 양쪽 품명을 이어 붙이지 않는다.
      const nulRequest = { ...request, number: "STORAGE-NUL", items: [{ dtlsPrnm: "앞쪽\0\0뒤쪽\\u0000" }] };
      await store.saveContractRequest(nulRequest);
      assert.deepEqual(await store.findContractRequest(nulRequest), nulRequest);
      const searchRequest = (q) => requests.page(parseContractRequestListQuery({ field: "item", q }, []));
      assert.equal((await searchRequest("앞쪽뒤쪽")).rows.length, 0);
      assert.deepEqual((await searchRequest("뒤쪽")).rows.map(({ number }) => number), [nulRequest.number]);
      assert.deepEqual(await store.findOpeningResult(opening), opening);
      assert.deepEqual(await store.listOpeningResults(notice), [opening]);
      // 사전규격의 예산 경계와 개찰결과의 연결 공고 제목을 화면 조회 경로로 확인한다.
      const { parsePriorSpecListQuery } = require("../../src/entities/prior-spec/model/prior-spec-list-query");
      const specs = store.collectionAttempts.priorSpecList;
      const specOptions = await specs.businesses();
      assert.equal((await specs.page(parsePriorSpecListQuery({ budgetFrom: "500", budgetTo: "500" }, specOptions))).rows[0]?.number, spec.number);
      assert.equal((await specs.page(parsePriorSpecListQuery({ budgetFrom: "501" }, specOptions))).rows.length, 0);
      const { parseOpeningResultListQuery } = require("../../src/entities/opening-result/model/opening-result-list-query");
      const openings = store.collectionAttempts.openingResultList;
      const openingPage = await openings.page(parseOpeningResultListQuery({ field: "title", q: notice.title }, await openings.businesses()));
      assert.equal(openingPage.rows[0]?.openingRevision, opening.openingRevision);
      assert.equal(openingPage.rows[0]?.title, notice.title);
      assert.ok(Object.values(await store.getCollectionCounts()).every((count) => Number.isInteger(count) && count >= 1));
      // 여섯 업무 카드가 목록 투영의 수집 건수를 정수로 읽는지 확인한다.
      for (const section of ["notices", "order-plans", "prior-specs", "opening-results", "contracts", "contract-requests"]) {
        const counts = await store.collectionAttempts.counts(section);
        assert.ok(counts.collected >= 1, section);
        assert.equal(counts.total, counts.collected + counts.uncollected, section);
      }

      // 저장 직전 남긴 실패 이력은 같은 업무 키로 다시 수집할 수 있다.
      const target = { section: "notices", number: notice.number, revision: notice.revision };
      const attempt = await store.collectionAttempts.start(target);
      const noticeKey = { number: notice.number, revision: notice.revision, openingRevision: "" };
      assert.equal((await store.collectionDeletion.snapshot("notices", noticeKey)).blocked, true);
      await store.collectionAttempts.finish(attempt, "failed", "테스트 실패");
      assert.deepEqual(await store.collectionAttempts.retryTarget(attempt), target);
      assert.equal((await store.collectionAttempts.latestNoticeFailure(notice.number, notice.revision)).error, "테스트 실패");

      // 사업자 등록, 중복 등록, 수집 결과 저장, 조회와 마지막 연결 삭제를 실행한다.
      await db.execute("INSERT INTO auth_users (id, email, nickname) VALUES ('storage-test-user', 'storage@example.test', '테스트')");
      // 공고가 삭제되면 연결된 사용자 관심 항목과 실패 이력도 같이 정리된다.
      const interests = openInterests(db);
      const interestKey = { type: "notices", number: notice.number, revision: notice.revision };
      assert.equal(await interests.add("storage-test-user", interestKey), true);
      assert.equal(await interests.has("storage-test-user", interestKey), true);
      assert.equal((await interests.list("storage-test-user", "notices", 1)).items[0].title, notice.title);
      const deletion = await store.collectionDeletion.snapshot("notices", noticeKey);
      assert.equal(deletion.blocked, false);
      assert.equal((await store.collectionDeletion.remove("notices", [deletion.target])).ok, true);
      assert.equal(await interests.has("storage-test-user", interestKey), false);
      assert.equal(await store.collectionAttempts.retryTarget(attempt), "missing");
      // 차수가 없는 발주계획도 PostgreSQL의 조인 조건으로 관련 시도를 찾아 삭제한다.
      const planAttempt = await store.collectionAttempts.start({ section: "order-plans", number: plan.number });
      await store.collectionAttempts.finish(planAttempt, "failed");
      const planDeletion = await store.collectionDeletion.snapshot("order-plans", { number: plan.number, revision: "", openingRevision: "" });
      assert.equal((await store.collectionDeletion.remove("order-plans", [planDeletion.target])).ok, true);
      assert.equal(await store.findOrderPlan(plan.number), null);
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
      throw rollback;
    }), (error) => {
      // SQL 및 단언 오류의 원인을 그대로 출력한다.
      if (error !== rollback) throw error;
      return true;
    });

    // 기본 저장소에 접수한 작업을 실제 공고 워커 진입점에서 읽고 완료한다.
    const { runNoticeWorker } = require("../../src/features/collect-g2b/api/notice-worker");
    const stopped = new AbortController();
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(10_000)]);
    const workerNotice = { ...notice, number: "STORAGE-WORKER", payload: {
      dmItemMap: { ...notice.payload.dmItemMap, bidPbancNo: "STORAGE-WORKER", extra: "원본\0보존" },
    } };
    const [jobId] = await store.noticeQueue.enqueue([{ number: workerNotice.number, revision: workerNotice.revision,
      title: "워커 검증", methodCode: "" }], true);
    /** 실제 워커가 선점하면 외부 응답 대신 픽스처 원본을 저장하고 같은 루프에서 완료하게 한다. */
    await runNoticeWorker(signal, async (job) => {
      // 실행권이 있는 요청만 원본 저장과 시도 이력을 남긴다.
      assert.equal(job.id, jobId);
      const attempt = await store.collectionAttempts.start({ section: "notices", number: workerNotice.number, revision: workerNotice.revision }, job.id);
      await store.save(workerNotice);
      await store.collectionAttempts.finish(attempt, "succeeded");
      stopped.abort();
      return { kind: "success", related: [], result: { noticeSaved: true } };
    });
    // 실행권 반환 뒤에도 후속 요청이 완료 상태와 원본을 조회할 수 있다.
    assert.equal((await store.noticeQueue.get(jobId))?.status, "succeeded");
    assert.deepEqual(await store.find(workerNotice), workerNotice);

    // 새 작업과 중복 작업에 NUL과 실제 U+0001을 함께 넣어 두 문자를 구분하는지 검증한다.
    const title = "공고\0제목\u0001";
    const lookup = { registrationType: "변환\0전", businessCode: "01", rawRevision: "0" };
    const original = { number: "STORAGE-MERGE", revision: "000", methodCode: "", title };
    const [initialJob] = await store.noticeQueue.enqueue([original], false);
    assert.equal((await store.noticeQueue.get(initialJob))?.input.title, title);
    const [mergedJob] = await store.noticeQueue.enqueue([{ ...original, title: "다른 제목", methodCode: "10", lookup }], false);
    assert.equal(mergedJob, initialJob);
    assert.deepEqual((await store.noticeQueue.get(initialJob))?.input, { ...original, methodCode: "10", lookup });
  } finally {
    // 테스트의 독립 연결을 종료한다.
    await closeG2bDatabase();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

/** 실제 PostgreSQL에서 관계 정책과 원본 저장의 독립적인 성공을 확인한다. */
test("업무 관계는 양방향으로 조회하고 부분 수집과 관계 오류에서 원본을 보존한다", { skip: !localUrl }, async (t) => {
  // 폐기 가능한 루프백 DB의 공통 저장소를 사용한다.
  const url = new URL(localUrl);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol) && ["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openG2bRepository } = require("../../src/server/g2b/repository/collection-repository");
  const { openWorkRelations } = require("../../src/server/g2b/repository/work-relations");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openG2bRepository(db);
  const relations = openWorkRelations(db);
  // 원본 커밋이 다른 연결에도 보이는지 확인할 별도 풀을 확보한다.
  const observer = new Pool({ connectionString: localUrl, max: 1 });
  // 관계를 양쪽에서 확인할 원본과 상세 수집 없이 확인할 대상 키를 준비한다.
  const collectedAt = "2026-01-02T00:00:00Z";
  const plan = { number: "WORK-PLAN", collectedAt, payload: { dlOderPlanM: { bfSpecRegList: [{ bfSpecRegNo: "WORK-SPEC" }] } } };
  const spec = { number: "WORK-SPEC", collectedAt, payload: { dlBfSpecM: { oderPlanNo: plan.number } } };
  const notice = { number: "WORK-NOTICE", revision: "000", collectedAt, title: "관계 검증",
    payload: { dmItemMap: { bidPbancNo: "WORK-NOTICE", bidPbancOrd: "000", bfSpecRegNo: spec.number,
      oderPlanNo: plan.number, relaPbancNo: "WORK-NOTICE-002" } },
    contracts: [{ number: "WORK-CONTRACT", revision: "00" }],
    contractRequests: [{ number: "WORK-REQUEST", revision: "000" }] };
  const planKey = { section: "order-plans", number: plan.number };
  const specKey = { section: "prior-specs", number: spec.number };
  const noticeKey = { section: "notices", number: notice.number, revision: notice.revision };

  try {
    // 원본 저장 진입점에서 같은 관계를 양쪽에서 동시 확인해도 한 행을 공유한다.
    await Promise.all([store.saveOrderPlan(plan), store.savePriorSpec(spec)]);
    assert.deepEqual((await relations.list(planKey)).map(({ section, number }) => [section, number]), [["prior-specs", spec.number]]);
    assert.deepEqual((await relations.list(specKey)).map(({ number }) => number), [plan.number]);

    // 공고에서 여섯 종류의 대상을 확인하고 수집되지 않은 개찰차수를 간접 조회 기준으로 사용한다.
    await store.save(notice, ["001"]);
    assert.deepEqual((await relations.list(noticeKey)).map(({ section }) => section), [
      "contract-requests", "contracts", "notices", "opening-results", "order-plans", "prior-specs",
    ]);
    const openingKey = { ...noticeKey, section: "opening-results", openingRevision: "001" };
    const openingLinks = await relations.list(openingKey);
    assert.deepEqual(openingLinks.map(({ section, kind, available }) => [section, kind, available]), [
      ["contracts", "indirect", false], ["notices", "direct", true],
    ]);
    assert.deepEqual(await relations.list({ ...openingKey, revision: "002" }), []);
    // 계약요청과 계약은 동일 공고를 경유할 때만 서로를 제공한다.
    assert.deepEqual((await relations.list({ section: "contracts", ...notice.contracts[0] }))
      .map(({ section, kind }) => [section, kind]), [["contract-requests", "indirect"], ["notices", "direct"]]);

    // 최신 응답의 참조 누락과 오래된 응답의 새 참조는 기존 관계를 바꾸지 않는다.
    await store.save({ ...notice, collectedAt: "2026-01-03T00:00:00Z", contractRequests: [], contracts: [],
      payload: { dmItemMap: { bidPbancNo: notice.number, bidPbancOrd: notice.revision } } });
    await store.save({ ...notice, contracts: [{ number: "WORK-OLD", revision: "00" }] });
    assert.equal((await relations.list(noticeKey)).length, 6);

    // 공통 식별자 쓰기 뒤 관계 테이블에 도달했을 때 SQL 오류가 발생하도록 한다.
    await pool.query("ALTER TABLE g2b_work_relations ADD CONSTRAINT g2b_test_relation_failure CHECK (false) NOT VALID");
    const failed = { ...notice, collectedAt: "2026-01-04T00:00:00Z", title: "관계 오류 뒤 저장",
      contracts: [{ number: "WORK-NEW", revision: "00" }] };
    // 로그에서 실패한 원본 키와 실제 제약 오류를 추적할 수 있어야 한다.
    const log = t.mock.method(console, "error", () => {});
    await store.save(failed, ["009"]);
    assert.deepEqual(log.mock.calls[0].arguments[1], {
      section: "notices", number: notice.number, revision: notice.revision, openingRevision: null,
      name: "error", sqlState: "23514", constraint: "g2b_test_relation_failure",
      message: "행이 데이터베이스 검사 제약을 위반했습니다.",
    });
    log.mock.restore();
    const saved = await observer.query("SELECT data FROM notices WHERE number = $1 AND revision = $2", [notice.number, notice.revision]);
    assert.deepEqual(JSON.parse(saved.rows[0].data), failed);
    assert.equal((await relations.list(noticeKey)).length, 6);
    const discarded = await pool.query("SELECT 1 FROM g2b_work_ids WHERE number = $1 AND opening_revision = '009'", [notice.number]);
    assert.equal(discarded.rowCount, 0);
    await pool.query("ALTER TABLE g2b_work_relations DROP CONSTRAINT g2b_test_relation_failure");

    // 원본을 지울 때 다른 원본이 확인한 근거는 유지한다.
    const planDeletion = await store.collectionDeletion.snapshot("order-plans", planKey);
    assert.equal((await store.collectionDeletion.remove("order-plans", [planDeletion.target])).ok, true);
    assert.equal((await relations.list(specKey)).some(({ section, available }) => section === "order-plans" && !available), true);
    const specDeletion = await store.collectionDeletion.snapshot("prior-specs", specKey);
    assert.equal((await store.collectionDeletion.remove("prior-specs", [specDeletion.target])).ok, true);
    assert.equal((await relations.list(specKey)).some(({ section }) => section === "order-plans"), false);
    assert.equal((await relations.list(specKey)).some(({ section }) => section === "notices"), true);
  } finally {
    // 재실행 가능한 전용 DB를 유지하도록 테스트 원본과 관계를 정리한다.
    await pool.query("ALTER TABLE g2b_work_relations DROP CONSTRAINT IF EXISTS g2b_test_relation_failure");
    await pool.query("DELETE FROM notices WHERE number = $1", [notice.number]);
    await pool.query("DELETE FROM order_plans WHERE number = $1", [plan.number]);
    await pool.query("DELETE FROM prior_specs WHERE number = $1", [spec.number]);
    await pool.query("DELETE FROM g2b_work_ids WHERE number LIKE 'WORK-%'");
    await observer.end();
    await pool.end();
  }
});

/** 별칭 확정 시 원본 관계를 유지한 채 실제 번호로 양방향 조회하는지 검증한다. */
test("발주계획 별칭은 현재 매핑을 기준으로 기존 관계를 합친다", { skip: !localUrl }, async () => {
  // 전용 PostgreSQL을 사용하며 픽스처는 트랜잭션에서 정리한다.
  const url = new URL(localUrl);
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname));
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openG2bRepository } = require("../../src/server/g2b/repository/collection-repository");
  const { openWorkRelations } = require("../../src/server/g2b/repository/work-relations");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openG2bRepository(db);
  const graph = openWorkRelations(db);
  const lookup = "ALIAS-LOOKUP", actual = "ALIAS-PLAN", alternate = "ALIAS-ALTERNATE";
  const collectedAt = "2026-01-02T00:00:00Z";
  const first = { number: "ALIAS-A", revision: "000", title: "첫 공고", collectedAt,
    payload: { dmItemMap: { bidPbancNo: "ALIAS-A", bidPbancOrd: "000", oderPlanNo: lookup } } };
  const rollback = new Error("별칭 테스트 데이터 정리");
  try {
    await assert.rejects(db.transaction(async () => {
      // 실제 번호가 아직 없는 동안에는 조회 번호로 관계를 저장한다.
      await store.save(first);
      await store.saveOrderPlan({ number: actual, collectedAt, payload: { dlOderPlanM: {} } });
      // 기존 별칭 저장 인터페이스로 공통 ID 없이 매핑만 확정된 경우를 만든다.
      await db.prepare("INSERT INTO g2b_order_plan_alias_apply VALUES (?, ?)").run(lookup, actual);
      const work = { section: "order-plans", number: actual };
      assert.deepEqual((await graph.list(work)).map(({ number }) => number), [first.number]);
      assert.deepEqual((await graph.list({ section: "notices", ...first })).map(({ number, available }) => [number, available]), [[actual, true]]);

      // 공고 수집이 실제 번호를 확인하면 두 물리 ID를 경유한 같은 대상을 한 번만 반환한다.
      await store.save({ ...first, number: "ALIAS-B", orderPlanNumber: actual,
        payload: { dmItemMap: { ...first.payload.dmItemMap, bidPbancNo: "ALIAS-B" } } });
      await store.save({ ...first, orderPlanNumber: actual });
      const before = await db.execute("SELECT * FROM g2b_work_relations ORDER BY lower_id, upper_id");
      for (const number of [lookup, actual]) {
        assert.deepEqual((await graph.list({ ...work, number })).map((row) => row.number), ["ALIAS-A", "ALIAS-B"]);
      }
      assert.deepEqual((await graph.list({ section: "notices", ...first })).map(({ number }) => number), [actual]);

      // 별칭을 바꾸거나 해제하면 현재 매핑만 반영하고 저장 근거를 보존한다.
      await db.prepare("INSERT INTO g2b_order_plan_alias_apply VALUES (?, ?)").run(lookup, alternate);
      assert.deepEqual((await graph.list({ ...work, number: alternate })).map(({ number }) => number), ["ALIAS-A"]);
      assert.deepEqual((await graph.list({ section: "notices", ...first })).map(({ number, available }) => [number, available]),
        [[alternate, false], [actual, true]]);
      await db.prepare("INSERT INTO g2b_order_plan_alias_apply VALUES (?, NULL)").run(lookup);
      assert.deepEqual((await graph.list({ ...work, number: lookup })).map(({ number }) => number), ["ALIAS-A"]);
      assert.deepEqual(await db.execute("SELECT * FROM g2b_work_relations ORDER BY lower_id, upper_id"), before);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await pool.end();
  }
});

/** 외부 연결은 명시한 Neon 직접 대상과 안전한 URL 옵션이 일치할 때만 허용한다. */
test("마이그레이션이 잘못된 Neon 대상에 연결하지 않는다", () => {
  // 실서버에 연결되지 않는 예시 호스트와 예상 DB를 준비한다.
  const { spawnSync } = require("node:child_process");
  const host = "ep-example.ap-southeast-1.aws.neon.tech";
  const target = {
    G2B_MIGRATION_ALLOW_NEON: "true",
    G2B_MIGRATION_EXPECTED_HOST: host,
    G2B_MIGRATION_EXPECTED_DATABASE: "neondb",
  };
  // 부모 셸에 운영 확인값이 설정되어 있어도 각 사례의 조건만 사용한다.
  const env = { ...process.env };
  for (const name of Object.keys(target)) delete env[name];
  const direct = `postgresql://user:unit-test-password@${host}/neondb`;
  const cases = [
    [`${direct}?sslmode=require`, {}, "Neon 연결은 명시적 대상 확인이 필요합니다."],
    [`${direct}?sslmode=require`, { ...target, G2B_MIGRATION_ALLOW_NEON: "false" }, "Neon 연결은 명시적 대상 확인이 필요합니다."],
    [`${direct}?sslmode=require`, { ...target, G2B_MIGRATION_EXPECTED_DATABASE: "" }, "Neon 연결은 명시적 대상 확인이 필요합니다."],
    [`${direct}?sslmode=require`, { ...target, G2B_MIGRATION_EXPECTED_DATABASE: "other" }, "Neon 호스트 또는 DB 이름이 일치하지 않습니다."],
    [`${direct.replace(host, "ep-other.ap-southeast-1.aws.neon.tech")}?sslmode=require`, target, "Neon 호스트 또는 DB 이름이 일치하지 않습니다."],
    [`${direct.replace("ep-example.", "ep-example-pooler.")}?sslmode=require`, target, "Neon 직접 연결 주소가 필요합니다."],
    [`${direct.replace(host, "ep-example.neon.tech.example.net")}?sslmode=require`, target, "Neon 직접 연결 주소가 필요합니다."],
    [`${direct}?sslmode=disable`, target, "허용된 Neon TLS 연결 옵션을 확인하세요."],
    [`${direct}?sslmode=require&sslmode=disable`, target, "허용된 Neon TLS 연결 옵션을 확인하세요."],
    [`${direct}?sslmode=require&host=other.neon.tech`, target, "허용된 Neon TLS 연결 옵션을 확인하세요."],
    [`${direct}?sslmode=require&dbname=other`, target, "허용된 Neon TLS 연결 옵션을 확인하세요."],
    ["postgresql://127.0.0.1/neondb?sslmode=disable", target, "로컬 루프백 주소"],
  ];
  // 모든 사례가 네트워크 연결 전에 실패하고 연결 비밀번호를 출력하지 않는지 확인한다.
  for (const [url, settings, expected] of cases) {
    const result = spawnSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], {
      env: { ...env, ...settings, DATABASE_URL_UNPOOLED: url }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(expected), result.stderr);
    assert.ok(!result.stderr.includes("unit-test-password"));
  }
});

/** 환경 변수만으로 확인한 접속 대상이 풀에 전달되는지 네트워크 없이 검증한다. */
test("마이그레이션이 명령줄 인자 없이 환경 변수의 접속 대상을 사용한다", () => {
  // 풀 생성 직후 중단하여 실제 연결이나 스키마 실행을 방지한다.
  const { spawnSync } = require("node:child_process");
  const probe = `
    const assert = require("node:assert/strict");
    require("pg").Pool = class {
      constructor(options) {
        const url = new URL(options.connectionString);
        assert.equal(url.hostname, process.env.G2B_PROBE_HOST);
        assert.equal(url.searchParams.get("sslmode"), process.env.G2B_PROBE_TLS ?? null);
        throw Object.assign(new Error("풀 설정 확인"), { code: "POOL_CONFIG_VERIFIED" });
      }
    };
    process.argv[1] = "scripts/g2b-postgres-migrate.cjs";
    require("./scripts/g2b-postgres-migrate.cjs");
  `;
  // 명시적으로 허용한 Neon과 확인값이 남아 있는 셸의 로컬 연결을 확인한다.
  const host = "ep-example.ap-southeast-1.aws.neon.tech";
  const settings = {
    ...process.env,
    G2B_MIGRATION_ALLOW_NEON: "true",
    G2B_MIGRATION_EXPECTED_HOST: host,
    G2B_MIGRATION_EXPECTED_DATABASE: "neondb",
  };
  const cases = [
    { DATABASE_URL_UNPOOLED: `postgresql://user@${host}/neondb?sslmode=require`, G2B_PROBE_HOST: host, G2B_PROBE_TLS: "verify-full" },
    { DATABASE_URL_UNPOOLED: "postgresql://127.0.0.1/neondb", G2B_PROBE_HOST: "127.0.0.1" },
  ];
  for (const connection of cases) {
    // 풀 설정 검증에 성공한 경우만 테스트용 종료 코드를 보고한다.
    const result = spawnSync(process.execPath, ["-e", probe], {
      env: { ...settings, G2B_PROBE_TLS: undefined, ...connection }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /POOL_CONFIG_VERIFIED/);
  }
});

/** 실제 PostgreSQL에서 이력 시작과 실행권 교체·이력 정리의 잠금 순서를 확인한다. */
test("PostgreSQL 이력 시작은 실행권 교체와 대상 정리에 직렬화된다", { skip: !localUrl, timeout: 20_000 }, async () => {
  // 별도 연결에서 커밋 여부와 실제 잠금 대기를 확인한다.
  const url = new URL(localUrl);
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { setTimeout: delay } = require("node:timers/promises");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../../src/server/g2b/repository/database");
  const { openCollectionAttempts } = require("../../src/server/g2b/repository/collection-attempts");
  const { openAttemptRetention } = require("../../src/server/g2b/repository/collection-attempt-retention");
  const pool = new Pool({ connectionString: localUrl, statement_timeout: 8_000 });
  const blocker = await pool.connect();
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const history = openCollectionAttempts(db);
  const target = { section: "notices", number: "WORKER-ATTEMPT-LOCK-TEST", revision: "000" };
  let pending;
  let replacing;

  /** 임시 DB의 실행권 행을 알 수 있는 상태로 설정한다. */
  async function setLease(connection, token, expiresAt) {
    // DB 행 자체를 변경해 교체 시점과 잠금을 제어한다.
    await connection.query("UPDATE g2b_notice_worker_lease SET token = $1, expires_at = $2 WHERE id = 1", [token, expiresAt]);
  }

  /** 쿼리가 잠금에서 실제로 대기하는 시점을 확인한다. */
  async function waitForLock(pattern) {
    // 정해진 시간 안에 SQL과 대기 상태를 함께 확인한다.
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE $1", [pattern]);
      if (rows.length) return;
      await delay(20);
    }
    assert.fail("예상한 DB 잠금 대기가 발생하지 않았습니다.");
  }

  try {
    // 유효한 토큰은 시작을 커밋하고 만료·반납된 토큰은 새 이력을 만들지 않는다.
    const expires = Math.floor(Date.now() / 1000) + 90;
    await setLease(pool, "attempt-original", expires);
    const id = await withNoticeWorkerToken("attempt-original", () => history.start(target));
    assert.equal((await pool.query("SELECT status FROM g2b_collection_attempts WHERE id = $1", [id])).rows[0].status, "pending");
    await setLease(pool, "attempt-original", 0);
    await assert.rejects(withNoticeWorkerToken("attempt-original", () => history.start(target)), NoticeWorkerLeaseLostError);
    await setLease(pool, null, 0);
    await assert.rejects(withNoticeWorkerToken("attempt-original", () => history.start(target)), NoticeWorkerLeaseLostError);
    // 교체가 시작보다 먼저 행을 잠그면 커밋 뒤 이전 토큰으로 쓰지 못한다.
    await setLease(pool, "attempt-original", expires);
    await blocker.query("BEGIN");
    await setLease(blocker, "attempt-next", expires);
    pending = assert.rejects(withNoticeWorkerToken("attempt-original", () => history.start(target)), NoticeWorkerLeaseLostError);
    await waitForLock("%WITH active_lease%");
    await blocker.query("COMMIT");
    await pending;

    // 이력 정리의 대상 잠금에 시작이 대기하는 동안, 확보한 실행권 행은 교체를 차단한다.
    await blocker.query("BEGIN");
    const pruningDb = new G2bDatabase(new PostgresDatabase({ query: blocker.query.bind(blocker) }));
    const retention = openAttemptRetention(pruningDb);
    const key = { ...target, opening_revision: "" };
    await retention.lock([key]);
    await retention.prune(key);
    pending = withNoticeWorkerToken("attempt-next", () => history.start(target));
    await waitForLock("%WITH active_lease%");
    replacing = setLease(pool, "attempt-final", expires);
    await waitForLock("UPDATE g2b_notice_worker_lease SET token =%");
    await blocker.query("COMMIT");
    const nextId = await pending;
    await replacing;
    assert.equal((await pool.query("SELECT id FROM g2b_collection_attempts WHERE number = $1 ORDER BY id DESC", [target.number])).rows.length, 2);
    assert.ok(nextId > id);

    // 이미 열린 트랜잭션의 시작은 바깥 트랜잭션과 함께 롤백된다.
    await assert.rejects(withNoticeWorkerToken("attempt-final", () => db.transaction(async () => {
      await history.start(target);
      throw new Error("시작 롤백 확인");
    })), /시작 롤백 확인/);
    assert.equal((await pool.query("SELECT id FROM g2b_collection_attempts WHERE number = $1", [target.number])).rowCount, 2);
  } finally {
    // 차단 연결을 먼저 풀어 대기 중인 쿼리를 정리한다.
    await blocker.query("ROLLBACK");
    blocker.release();
    await Promise.allSettled([pending, replacing]);
    await pool.query("DELETE FROM g2b_collection_attempts WHERE number = $1", [target.number]);
    await setLease(pool, null, 0);
    await pool.end();
  }
});

/** 시도 삽입은 업무 목록에 필요한 최신 ID만 갱신하고 원본 동시 변경과 직렬화된다. */
test("PostgreSQL 시도 목록 빠른 경로는 표시값과 최신 이력을 보존한다", { skip: !localUrl, timeout: 15_000 }, async () => {
  // 빈 데이터베이스부터 같은 마이그레이션 실행기로 테스트 스키마를 준비한다.
  const url = new URL(localUrl);
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { setTimeout: delay } = require("node:timers/promises");
  const pool = new Pool({ connectionString: localUrl, statement_timeout: 5_000 });
  const writer = await pool.connect();
  const other = await pool.connect();
  const number = "PROJECTION-ATTEMPT-FAST-PATH";
  let pending;

  /**
   * 계약 목록 갱신을 유발하는 시도 행을 직접 기록한다.
   * @param connection 쿼리를 실행할 연결.
   * @param key 대상 계약 번호.
   * @param id 선택적으로 지정하는 시도 ID.
   * @returns 삽입한 시도 ID.
   */
  async function insert(connection, key, id = null) {
    // 명시적으로 낮은 ID도 넣어 최신 시도가 뒤로 가지 않는지 검증한다.
    const { rows } = await connection.query(`INSERT INTO g2b_collection_attempts
      (id, section, number, revision, opening_revision, input, started_at)
      VALUES (COALESCE($2, nextval(pg_get_serial_sequence('g2b_collection_attempts', 'id'))), 'contracts', $1, '00', '', '{}', '2026-01-02')
      RETURNING id`, [key, id]);
    return rows[0].id;
  }

  /**
   * 계약 한 건의 모든 표시 열과 최신 이력 ID를 읽는다.
   * @param key 대상 계약 번호.
   * @returns 목록 행 또는 undefined.
   */
  async function projection(key) {
    // 목록 표시용 필드와 ID를 함께 검증할 수 있게 행 전체를 받는다.
    return (await pool.query("SELECT * FROM g2b_contract_list WHERE number = $1 AND revision = '00'", [key])).rows[0];
  }

  /** 두 번째 연결이 첫 번째 연결의 목록 잠금을 기다리는지 확인한다. */
  async function waitForProjectionLock() {
    // DB가 보고하는 차단 PID로 실제 경합을 확인하고, 고정 대기 시간으로 순서를 추정하지 않는다.
    for (let check = 0; check < 100; check++) {
      const { rows } = await pool.query("SELECT pg_blocking_pids($1) AS blockers", [other.processID]);
      if (rows[0].blockers.includes(writer.processID)) return;
      await delay(20);
    }
    assert.fail("예상한 목록 행 잠금 대기가 발생하지 않았습니다.");
  }

  try {
    // 실제 데이터에는 쓰지 않고 진단 전용 번호에서 수집·미수집 표시를 확인한다.
    await pool.query("INSERT INTO contracts (number, revision, collected_at, data, query_data) VALUES ($1, '00', '2026-01-02', '{}', '{}')", [number]);
    const initial = await projection(number);
    const created = await insert(pool, number);
    assert.deepEqual(await projection(number), { ...initial, latest_id: created });
    await insert(pool, number, -9010);
    assert.deepEqual(await projection(number), { ...initial, latest_id: created });
    assert.equal((await projection(number + "-MISSING")), undefined);
    const missingId = await insert(pool, number + "-MISSING");
    assert.equal((await projection(number + "-MISSING")).collected_at, null);
    assert.equal((await projection(number + "-MISSING")).latest_id, missingId);

    // 목록 행을 잡은 시도 쓰기가 끝난 뒤 원본 갱신이 최신 ID를 읽도록 경합을 만든다.
    await writer.query("BEGIN");
    const newer = await insert(writer, number);
    pending = other.query("UPDATE contracts SET collected_at = '2026-01-03' WHERE number = $1", [number]);
    await waitForProjectionLock();
    await writer.query("COMMIT");
    await pending;
    assert.equal((await projection(number)).latest_id, newer);
    assert.equal((await projection(number)).collected_at, "2026-01-03");
    // 최신 이력 삭제는 기존 전체 갱신으로 이전 ID를 복원한다.
    await pool.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [newer]);
    assert.equal((await projection(number)).latest_id, created);
    // 업무가 다른 다섯 함수는 실행되지 않음을 실제 실행 계획에서 확인한다.
    await writer.query("BEGIN");
    const { rows } = await writer.query(`EXPLAIN (ANALYZE, FORMAT JSON)
      INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at)
      VALUES ('contracts', $1, '00', '', '{}', '2026-01-03')`, [number]);
    const triggers = rows[0]["QUERY PLAN"][0].Triggers;
    assert.deepEqual(triggers.map((entry) => [entry["Trigger Name"], entry.Calls]), [["g2b_contract_list_attempt_insert", 1]]);
    await writer.query("ROLLBACK");

    // 동시 원본 삭제는 신규 시도가 연결된 행을 남기고 미수집 표시로 전환해야 한다.
    await writer.query("BEGIN");
    const newest = await insert(writer, number);
    pending = other.query("DELETE FROM contracts WHERE number = $1", [number]);
    await waitForProjectionLock();
    await writer.query("COMMIT");
    await pending;
    const uncollected = await projection(number);
    assert.equal(uncollected.latest_id, newest);
    assert.equal(uncollected.collected_at, null);

    // 두 연결에 아직 목록이 없던 경우도 원본과 새 시도 연결이 함께 남아야 한다.
    const concurrentKey = number + "-CONCURRENT";
    await writer.query("BEGIN");
    const first = await insert(writer, concurrentKey);
    pending = other.query("INSERT INTO contracts (number, revision, collected_at, data, query_data) VALUES ($1, '00', '2026-01-03', '{}', '{}')", [concurrentKey]);
    await waitForProjectionLock();
    await writer.query("COMMIT");
    await pending;
    assert.equal((await projection(concurrentKey)).latest_id, first);
    assert.equal((await projection(concurrentKey)).collected_at, "2026-01-03");
  } finally {
    // 대기 중인 연결을 해제한 뒤 테스트 키와 연결만 정리한다.
    await writer.query("ROLLBACK");
    await Promise.allSettled([pending]);
    writer.release();
    other.release();
    const keys = [number, number + "-MISSING", number + "-CONCURRENT"];
    await pool.query("DELETE FROM g2b_collection_attempts WHERE number = ANY($1::text[])", [keys]);
    await pool.query("DELETE FROM contracts WHERE number = ANY($1::text[])", [keys]);
    await pool.end();
  }
});

/** 실제 PostgreSQL에서 이력 전환, 목록 행 버전과 삭제·재등록 경합을 검증한다. */
test("PostgreSQL 공고 목록은 이력만 바뀔 때 동일한 목록 행을 유지한다", { skip: !localUrl, timeout: 15000 }, async () => {
  // 운영 접속을 방지하고 두 독립 트랜잭션으로 경합을 재현한다.
  const url = new URL(localUrl);
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../src/server/g2b/repository/notice-list-page");
  const pool = new Pool({ connectionString: localUrl, statement_timeout: 5000 });
  const writer = await pool.connect();
  // 두 번째 연결의 잠금 대기를 제삼의 풀 연결에서 관찰한다.
  const other = await pool.connect();
  const { setTimeout: delay } = require("node:timers/promises");
  const key = "PROJECTION-NOTICE-ATTEMPT";
  let pending;

  /**
   * 대상에 새 수집 시도를 등록한다.
   * @param connection 이력을 등록할 풀 또는 관찰 대상 연결.
   * @returns 관리자 표시와 대조할 시도 ID.
   */
  async function insert(connection = pool) {
    const { rows } = await connection.query(`INSERT INTO g2b_collection_attempts
      (section, number, revision, opening_revision, input, started_at)
      VALUES ('notices', $1, '000', '', '{}', '2026-01-03') RETURNING id`, [key]);
    return Number(rows[0].id);
  }

  /** 공고의 행 버전과 수집 상태를 읽어 데이터가 같은 불필요한 UPDATE도 감지한다. */
  async function projection() {
    const { rows } = await pool.query(`SELECT ctid::text AS version, collected_at FROM g2b_notice_list
      WHERE number = $1 AND revision = '000' AND opening_revision = ''`, [key]);
    return rows[0];
  }

  /** 두 번째 연결이 첫 연결의 트랜잭션을 기다리는 동안만 경합 검증을 계속한다. */
  async function assertWaiting() {
    // 커밋을 너무 빨리 실행해 실제 경합을 검증하지 못하는 경우를 방지한다.
    for (let retry = 0; retry < 50; retry++) {
      const { rows: [activity] } = await pool.query("SELECT $1::integer = ANY(pg_blocking_pids($2)) AS waiting",
        [writer.processID, other.processID]);
      if (activity.waiting) return;
      await delay(10);
    }
    assert.fail("두 번째 연결에서 대상 잠금 대기를 확인하지 못했습니다.");
  }

  try {
    // 최초 시도만 목록 행을 생성하고, 이후 이력 변경은 같은 행 버전을 유지해야 한다.
    const first = await insert();
    const initial = await projection();
    assert.equal(initial.collected_at, null);
    const second = await insert();
    await pool.query("UPDATE g2b_collection_attempts SET status = 'failed', error = '테스트 오류' WHERE id = $1", [second]);
    assert.deepEqual(await projection(), initial);
    const db = new G2bDatabase(new PostgresDatabase(pool));
    const options = { where: ["number = ?"], values: [key], order: "posted", ascending: false, excludeMockNotices: false, grams: [] };
    const latest = await queryNoticePage(db, { status: "uncollected", page: 1 }, options);
    assert.equal(latest.rows[0].id, second);
    assert.equal(latest.rows[0].error, "테스트 오류");
    await pool.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [second]);
    assert.deepEqual(await projection(), initial);
    const previous = await queryNoticePage(db, { status: "uncollected", page: 1 }, options);
    assert.equal(previous.rows[0].id, first);

    // 마지막 이력을 삭제하는 동안 새 이력이 도착해도 커밋 후 목록에서 대상이 유지되어야 한다.
    await writer.query("BEGIN");
    await writer.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [first]);
    pending = insert(other);
    pending.catch(() => {});
    await assertWaiting();
    await writer.query("COMMIT");
    const replacement = await pending;
    assert.equal((await projection()).collected_at, null);

    // 원본은 같은 값으로 다시 저장하면 행을 쓰지 않고, 삭제하면 남은 이력만 표시한다.
    await pool.query("INSERT INTO notices VALUES ($1, '000', '2026-01-03', '{}', '{}')", [key]);
    const collected = await projection();
    await pool.query("UPDATE notices SET query_data = query_data WHERE number = $1", [key]);
    assert.deepEqual(await projection(), collected);
    await pool.query("DELETE FROM notices WHERE number = $1", [key]);
    assert.equal((await projection()).collected_at, null);
    await pool.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [replacement]);
    assert.equal(await projection(), undefined);

    // 이력이 미커밋인 동안 시작한 원본 저장도 같은 키의 최종 표시 상태를 보존해야 한다.
    await writer.query("BEGIN");
    const { rows: [moved] } = await writer.query(`INSERT INTO g2b_collection_attempts
      (section, number, revision, opening_revision, input, started_at)
      VALUES ('notices', $1, '000', '', '{}', '2026-01-03') RETURNING id`, [key]);
    pending = other.query("INSERT INTO notices VALUES ($1, '000', '2026-01-03', '{}', '{}')", [key]);
    pending.catch(() => {});
    await assertWaiting();
    await writer.query("COMMIT");
    await pending;
    assert.equal((await projection()).collected_at, "2026-01-03");
    // 이력이 다른 차수로 이동하면 원본 행은 그대로이고 새 차수에 미수집 행이 생긴다.
    await pool.query("UPDATE g2b_collection_attempts SET revision = '001' WHERE id = $1", [moved.id]);
    const { rows: keys } = await pool.query("SELECT revision, collected_at FROM g2b_notice_list WHERE number = $1 ORDER BY revision", [key]);
    assert.deepEqual(keys, [{ revision: "000", collected_at: "2026-01-03" }, { revision: "001", collected_at: null }]);
  } finally {
    // 실패 중인 트랜잭션도 정리하고 테스트가 만든 대상만 제거한다.
    await writer.query("ROLLBACK");
    await pending?.catch(() => {});
    writer.release();
    other.release();
    await pool.query("DELETE FROM notices WHERE number = $1", [key]);
    await pool.query("DELETE FROM g2b_collection_attempts WHERE section = 'notices' AND number = $1", [key]);
    await pool.end();
  }
});

/** 전용 PostgreSQL 날짜 구간에서 수집 건수, 날짜 이동과 깊은 페이지 경계를 검증한다. */
test("PostgreSQL 공고 날짜 구간의 범위·수집 건수·페이지 경계를 유지한다", { skip: !localUrl }, async () => {
  // 격리 DB의 실제 목록 저장소를 열고 픽스처를 트랜잭션에 한정한다.
  const url = new URL(localUrl);
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openNoticeList } = require("../../src/server/g2b/repository/notice-list");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const list = openNoticeList(db);
  const cleanup = new Error("날짜 구간 픽스처 정리");
  try {
    // 날짜가 없는 행과 깊은 페이지의 경계를 넘는 날짜 범위를 함께 구성한다.
    await assert.rejects(db.transaction(async () => {
      await db.execute(`INSERT INTO notices SELECT 'PG-RANGE' || lpad(i::text, 4, '0'), '000', '2076-11-25', '{}',
        jsonb_build_object('fields', jsonb_build_object('posted', CASE WHEN i < 1600 THEN
          to_char(timestamp '2076-11-01' + (i / 3) * interval '8 minutes', 'YYYY-MM-DD HH24:MI:SS') END))::text
        FROM generate_series(1, 1600) i`);
      const query = { filters: { posted: { from: "2076-11-02", to: "2076-11-03" } },
        search: { field: "title", query: "" }, sort: "posted-asc", status: "total", page: 65 };
      // 일반 정렬로 기준 식별자를 구하고 구간 탐색 결과와 대조한다.
      const { rows } = await db.execute(`SELECT number FROM g2b_notice_list
        WHERE posted >= '2076-11-02' AND posted < '2076-11-04'
        ORDER BY (posted IS NULL), posted, number, revision, opening_revision`);
      const page = await list.page(query);
      assert.deepEqual(page.counts, { total: rows.length, collected: rows.length, uncollected: 0 });
      assert.deepEqual(page.rows.map(({ number }) => number), rows.slice(960, 975).map(({ number }) => number));
      // 날짜를 다른 구간으로 옮겼다가 되돌려 구간 집계의 트랜잭션 일관성을 확인한다.
      await db.execute("SAVEPOINT notice_date_bucket");
      await db.execute(`UPDATE notices SET query_data = jsonb_set(query_data::jsonb, '{fields,posted}', '"2076-11-05"')::text
        WHERE number = 'PG-RANGE0970'`);
      const updated = await list.page(query);
      assert.deepEqual(updated.counts, { total: rows.length - 1, collected: rows.length - 1, uncollected: 0 });
      await db.execute("ROLLBACK TO SAVEPOINT notice_date_bucket");
      assert.deepEqual(await list.page(query), page);
      // 종료일만 입력하면 다음 날을 배타적인 상한으로 계산하고 페이지 범위를 보정한다.
      const upper = await list.page({ ...query, filters: { posted: { to: "2076-11-02" } }, page: 99999 });
      const prior = await db.prepare("SELECT COUNT(*) AS total FROM g2b_notice_list WHERE posted < '2076-11-03'").get();
      assert.equal(upper.counts.total, Number(prior.total));
      assert.equal(upper.page, upper.totalPages);
      throw cleanup;
    }), (error) => error === cleanup);
  } finally {
    // 픽스처와 검증 쿼리를 실행한 풀을 닫는다.
    await pool.end();
  }
});

/** PostgreSQL 미수집 날짜순은 빈 날짜의 복합 키 순서와 상태 전환을 보존한다. */
test("PostgreSQL 미수집 공고의 빈 날짜 순서와 페이지 경계를 유지한다", { skip: !localUrl }, async () => {
  // 기존 회귀 검증과 같이 실제 목록 저장소를 사용하며 픽스처는 모두 롤백한다.
  const url = new URL(localUrl);
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname) && !url.search);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openNoticeList } = require("../../src/server/g2b/repository/notice-list");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const list = openNoticeList(db);
  const cleanup = new Error("미수집 페이지 픽스처 정리");
  try {
    await assert.rejects(db.transaction(async () => {
      // 검색·필터 없이 미수집 전용 날짜순 경로를 실행한다.
      const query = { filters: {}, search: { field: "title", query: "" }, sort: "posted-asc", status: "uncollected", page: 1 };
      // 순서가 앞선 테스트의 수집 완료 공고는 집계 기준값에 포함하되 미수집 결과에는 없음을 확인한다.
      const initial = await list.page(query);
      assert.deepEqual(initial, { counts: { total: initial.counts.collected, collected: initial.counts.collected, uncollected: 0 },
        page: 1, totalPages: 0, rows: [] });
      // 빈 날짜인 미수집 대상을 17개 등록한 뒤 범위를 초과한 요청이 마지막 두 행을 반환하는지 확인한다.
      await db.execute(`INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at, status)
        SELECT 'notices', 'PAGE' || lpad(i::text, 2, '0'), '000', '', '{}', '2026-11-25', 'failed' FROM generate_series(1, 17) i`);
      const last = await list.page({ ...query, page: 99999 });
      assert.equal(last.page, 2);
      assert.deepEqual(last.rows.map(({ number }) => number), ["PAGE16", "PAGE17"]);
      // 원본 저장으로 대상이 수집되면 다음 키가 미수집 페이지의 첫 행이 되어야 한다.
      await db.execute(`INSERT INTO notices VALUES ('PAGE01','000','2026-11-25','{}','{"fields":{"posted":"2026-11-25"}}')`);
      const collected = await list.page(query);
      assert.deepEqual(collected.counts, { total: initial.counts.total + 17, collected: initial.counts.collected + 1, uncollected: 16 });
      assert.equal(collected.rows[0].number, "PAGE02");
      // 마지막 대상의 유일한 이력을 지우면 페이지가 하나로 줄고 마지막 키가 앞으로 당겨진다.
      await db.execute("DELETE FROM g2b_collection_attempts WHERE section = 'notices' AND number = 'PAGE17'");
      const afterDelete = await list.page({ ...query, page: 99 });
      assert.equal(afterDelete.page, 1);
      assert.equal(afterDelete.totalPages, 1);
      assert.equal(afterDelete.rows.at(-1).number, "PAGE16");
      throw cleanup;
    }), (error) => error === cleanup);
  } finally {
    // 픽스처가 롤백된 뒤 연결을 반환한다.
    await pool.end();
  }
});

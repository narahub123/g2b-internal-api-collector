const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../scripts/register-project-typescript.cjs");

/** 연결과 트랜잭션을 흉내 내어 쿼리 순서와 실패 시 정리를 검증한다. */
test("PostgreSQL 트랜잭션은 같은 연결을 사용하고 실패하면 롤백한다", async () => {
  // 승인된 단계의 새 어댑터를 기존 Turso 실행 경로와 독립적으로 불러온다.
  const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");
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

// 실제 검증은 명시적으로 전달한 임시 로컬 DB에서만 실행한다.
const localUrl = process.env.G2B_POSTGRES_TEST_URL;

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
  const script = join(__dirname, "../scripts/g2b-postgres-migrate.cjs");
  const initial = readFileSync(join(__dirname, "../src/server/g2b/repository/postgres/001-initial.sql"), "utf8");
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
    assert.deepEqual(after.versions, [1, 2, 3, 4, 5].map((version) => ({ version })));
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
  const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");
  // 비밀값은 자식 프로세스의 환경으로만 전달한다.
  const env = { ...process.env, DATABASE_URL_UNPOOLED: localUrl };
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env });
  execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs"], { env });

  // 실제 연결로 테스트 행을 쓰고 모든 변경을 마지막에 롤백한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new PostgresDatabase(pool);
  try {
    const { rows: versions } = await db.execute("SELECT version FROM g2b_schema_migrations ORDER BY version");
    assert.deepEqual(versions, [1, 2, 3, 4, 5].map((version) => ({ version })));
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
  const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");
  const { migrateG2bDatabase } = require("../src/server/g2b/repository/migrations");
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
  const { G2bDatabase, withNoticeWorkerToken, NoticeWorkerLeaseLostError } = require("../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");
  const { resolveEnrollment } = require("../src/server/auth/enrollment");
  const { openAuthRepository } = require("../src/server/auth/repository");
  const { openNoticeQueue } = require("../src/server/g2b/repository/notice-queue");
  const { acquireNoticeWorkerLease } = require("../src/server/g2b/repository/notice-worker-lease");
  const { openDictionaryQueue } = require("../src/server/collections/dictionary-queue");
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
    const { openAttachmentDispatch } = require("../src/server/g2b/repository/attachment-dispatch");
    const { openAttachmentQueue } = require("../src/server/g2b/repository/attachment-queue");
    const { readAttachmentResultUnit } = require("../src/server/g2b/repository/attachment-results");
    const { readAttachmentExtractionSettings, writeAttachmentExtractionSettings } = require("../src/server/g2b/repository/attachment-extraction-settings");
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
    assert.equal(await attachments.finish(claim, { hash: "stage2-fixture-hash", extraction: {
      format: "pdf", version: "local", result: { units: ["첫 페이지", ""] },
    } }), true);
    const saved = await attachments.status(file.id);
    assert.equal(saved.status, "succeeded");
    assert.deepEqual(await readAttachmentResultUnit(db, Number(saved.resultId), 1), { unitNumber: 1, text: "첫 페이지" });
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

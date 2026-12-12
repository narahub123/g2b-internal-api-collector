// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** PostgreSQL 목록의 실제 생성 SQL과 공개 응답에서 수집 이력 의존이 제거되는지 확인한다. */
test("PostgreSQL 공고 목록은 공개 조회와 관리자 이력을 분리한다", async () => {
  // 실제 저장소의 페이지 SQL을 생성하고 드라이버에서 최종 문장과 반환 열을 확인한다.
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../../src/server/g2b/repository/notice-list-page");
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
  // 공개 목록은 이미 연결된 저장 원본에서 연계기관의 불리언 값만 읽는다.
  assert.match(calls.at(-1), /saved\.data\) #> '\{documents,linkedInstitution\}'\) = 'true'::jsonb/);
  assert.equal(Object.hasOwn(result.rows[0], "id"), false);
  for (const [page, where, values] of [[1, [], []], [10000, [], []], [10000, ["posted >= ?"], ["2026-01-01"]]]) {
    const admin = await queryNoticePage(db, { status: "total", page },
      { ...options, ascending: true, excludeMockNotices: false, where, values });
    assert.doesNotMatch(calls.at(-1), /latest_id/);
    // 관리자 목록과 날짜별 조회도 같은 위치에서 연계기관 값을 읽는다.
    assert.match(calls.at(-1), /AS "linkedInstitution"/);
    assert.match(calls.at(-1), /LEFT JOIN LATERAL[\s\S]+ORDER BY id DESC LIMIT 1/);
    assert.equal(admin.rows[0].id, 42);
  }
});

/** 실제 PostgreSQL에서 연계기관 원본 표시 값이 관리자와 공개 목록에 동일하게 전달되는지 확인한다. */
test("PostgreSQL 공고 목록은 저장 원본의 연계기관 여부를 반환한다", { skip: !testUrl }, async function verifyLinkedInstitution(t) {
  // 프로젝트 마이그레이션을 적용한 격리 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../../src/server/g2b/repository/notice-list-page");
  // 목록 조회와 픽스처 등록에 같은 격리 연결을 사용한다.
  const pool = new Pool({ connectionString: localUrl });
  try {
    // 연계기관, 일반, 과거 저장본과 문자열 플래그를 구분한다.
    await pool.query(`INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES
      ('LINKED', '000', '2026-01-03', '{"documents":{"linkedInstitution":true}}', '{}'),
      ('NORMAL', '000', '2026-01-03', '{"documents":{"linkedInstitution":false}}', '{}'),
      ('LEGACY', '000', '2026-01-03', '{}', '{}'),
      ('TEXT', '000', '2026-01-03', '{"documents":{"linkedInstitution":"true"}}', '{}')`);
    // 저장 원본이 없는 수집 시도를 추가해 관리자 목록의 미수집 행을 검증한다.
    await pool.query(`INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at)
      VALUES ('notices', 'PENDING', '000', '', '{}', '2026-01-03')`);
    // 실제 화면과 같은 관리자 전체 및 공개 수집 목록을 조회한다.
    const db = new G2bDatabase(new PostgresDatabase(pool));
    const options = { where: [], values: [], order: "posted", ascending: false, excludeMockNotices: false, grams: [] };
    const admin = await queryNoticePage(db, { status: "total", page: 1 }, options);
    const published = await queryNoticePage(db, { status: "collected", page: 1 }, { ...options, publicView: true });
    // 불리언 true가 들어 있는 공고에만 표시 값이 설정되어야 한다.
    for (const { rows } of [admin, published]) {
      // 정렬 조건과 무관하게 번호별 표시 값을 비교한다.
      const flags = Object.fromEntries(rows.map(
        /** @param row 목록 행. @returns 공고번호와 표시 값의 쌍. */
        function flagByNumber(row) { return [row.number, row.linkedInstitution]; },
      ));
      assert.deepEqual(flags, rows === admin.rows
        ? { LINKED: true, NORMAL: false, LEGACY: false, TEXT: false, PENDING: false }
        : { LINKED: true, NORMAL: false, LEGACY: false, TEXT: false });
    }
  } finally {
    // 성공 여부와 관계없이 격리 DB 연결을 종료한다.
    await pool.end();
  }
});

/** 실제 PostgreSQL에서 이력 전환, 목록 행 버전과 삭제·재등록 경합을 검증한다. */
test("PostgreSQL 공고 목록은 이력만 바뀔 때 동일한 목록 행을 유지한다", { skip: !testUrl, timeout: 15000 }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../../src/server/g2b/repository/notice-list-page");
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
test("PostgreSQL 공고 날짜 구간의 범위·수집 건수·페이지 경계를 유지한다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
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
test("PostgreSQL 미수집 공고의 빈 날짜 순서와 페이지 경계를 유지한다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const list = openNoticeList(db);
  const cleanup = new Error("미수집 페이지 픽스처 정리");
  try {
    await assert.rejects(db.transaction(async () => {
      // 검색·필터 없이 미수집 전용 날짜순 경로를 실행한다.
      const query = { filters: {}, search: { field: "title", query: "" }, sort: "posted-asc", status: "uncollected", page: 1 };
      // 수집 완료 공고가 건수에 포함되고 미수집 결과에서는 제외되는지 확인할 원본을 등록한다.
      await db.execute(`INSERT INTO notices VALUES ('PAGE-COLLECTED','000','2026-11-25','{}','{"fields":{"posted":"2026-11-25"}}')`);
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

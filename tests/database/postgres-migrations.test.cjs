// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase, migratePostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 002 중간 파일에서 충돌시켜 앞서 실행한 SQL과 버전 기록의 롤백을 확인한다. */
test("002 마이그레이션 실패는 해당 버전 전체를 롤백하고 재실행할 수 있다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl, false);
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
    // 아직 처리하지 않은 재시도 이벤트가 있으면 013에서 전환을 멈춘다.
    await client.query("INSERT INTO g2b_attachment_events(section, number, revision, completion_id, available_at) VALUES ('notices', 'WAIT', '000', 1, 9999999999)");
    const blocked = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    assert.equal(blocked.status, 1, blocked.stderr);
    assert.match(blocked.stderr, /P0001/);
    assert.ok((await readSchema()).triggers.some(({ trigger }) => trigger === "g2b_attachment_notice_completed"));
    // 테스트 이벤트를 소진한 뒤 트리거 제거를 다시 적용한다.
    await client.query("DELETE FROM g2b_attachment_events WHERE number = 'WAIT'");
    // 마이그레이션 전에 저장한 사업자도 통합단체번호 없이 유지되어야 한다.
    await client.query("INSERT INTO businesses(registration_number) VALUES ('6078178313')");
    const retried = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    assert.ifError(retried.error);
    assert.equal(retried.status, 0, retried.stderr);
    const after = await readSchema();
    // 명시적 삭제 버전은 건너뛰고 일반 마이그레이션을 끝까지 적용한다.
    assert.deepEqual(after.versions, Array.from({ length: 19 }, (_, index) => ({ version: index + 1 })).filter(({ version }) => version !== 14));
    assert.deepEqual((await client.query("SELECT unty_grp_no FROM businesses WHERE registration_number = '6078178313'")).rows, [{ unty_grp_no: null }]);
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
test("로컬 PostgreSQL 초기 설치와 큐 집계가 일관된다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl, false);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  // 최초 설치와 재실행에서 같은 마이그레이션 진입점을 사용한다.
  migratePostgresTestDatabase(localUrl);
  migratePostgresTestDatabase(localUrl);

  // 실제 연결로 테스트 행을 쓰고 모든 변경을 마지막에 롤백한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new PostgresDatabase(pool);
  try {
    const { rows: versions } = await db.execute("SELECT version FROM g2b_schema_migrations ORDER BY version");
    // 빈 DB의 초기 설치와 재실행을 거쳐도 각 버전이 한 번씩만 기록되어야 한다.
    assert.deepEqual(versions, Array.from({ length: 19 }, (_, index) => ({ version: index + 1 })).filter(({ version }) => version !== 14));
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
      // 완료 처리로 집계는 갱신되며 이전 이벤트 생성 트리거는 제거되어 있다.
      await db.execute("UPDATE g2b_notice_jobs SET status = 'succeeded' WHERE id = $1", [job.id]);
      const { rows: [counts] } = await db.execute("SELECT pending, completed FROM g2b_notice_queue_counts");
      assert.deepEqual(counts, { pending: "0", completed: "1" });
      assert.equal((await db.execute("SELECT 1 FROM g2b_attachment_events WHERE number = $1", ["FOUNDATION-TEST"])).rowsAffected, 0);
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

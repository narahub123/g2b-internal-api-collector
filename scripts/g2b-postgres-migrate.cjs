const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { Pool } = require("pg");
require("./register-project-typescript.cjs");
const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");

// 버전별 파일 순서를 고정하고 목록 투영의 공통 함수를 각 업무보다 먼저 적용한다.
const migrations = [
  { version: 1, files: ["001-initial.sql"] },
  { version: 2, files: [
    "002-list-projections/00-json.sql",
    "002-list-projections/01-notices.sql",
    "002-list-projections/02-order-plans.sql",
    "002-list-projections/03-prior-specs.sql",
    "002-list-projections/04-contract-requests.sql",
    "002-list-projections/05-contracts.sql",
    "002-list-projections/06-opening-results.sql",
  ] },
  { version: 3, files: ["003-search-and-filters.sql"] },
  { version: 4, files: ["004-cross-stage-links.sql"] },
  { version: 5, files: ["005-notice-visit-order.sql"] },
  { version: 6, files: ["006-search-json-nul.sql"] },
  // 업무 원본과 별도로 공통 식별자 및 직접 관계를 설치한다.
  { version: 7, files: ["007-work-relations.sql"] },
];

/**
 * 명시적으로 지정된 로컬 PostgreSQL에 미적용 스키마 버전을 순서대로 적용한다.
 * @throws 연결 설정이 없거나 로컬 주소가 아니거나 스키마 적용에 실패한 경우.
 */
async function main() {
  // 현재 단계에서는 셸에서 명시적으로 전달한 로컬 연결만 사용한다.
  const connectionString = process.env.DATABASE_URL_UNPOOLED?.trim();
  const url = connectionString ? new URL(connectionString) : null;
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol)
    || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.search) {
    throw new Error("DATABASE_URL_UNPOOLED에 쿼리 매개변수가 없는 로컬 루프백 주소를 설정하세요.");
  }

  // SQL 파일은 프로젝트의 고정된 스키마 경로에서 읽는다.
  const directory = join(__dirname, "../src/server/g2b/repository/postgres");
  const pool = new Pool({ connectionString });
  const db = new PostgresDatabase(pool);
  try {
    // 각 버전을 독립적으로 완료해 실패 시 해당 버전부터 다시 적용할 수 있게 한다.
    for (const { version, files } of migrations) {
      /** 동시 실행을 직렬화하고 한 버전의 SQL과 기록을 함께 반영한다. */
      await db.transaction(async () => {
        // 잠금 안에서 적용 이력을 조회해 같은 파일의 중복 적용을 막는다.
        await db.execute("SELECT pg_advisory_xact_lock(722152106001::bigint)");
        await db.execute("CREATE TABLE IF NOT EXISTS g2b_schema_migrations (version integer PRIMARY KEY)");
        const applied = await db.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = $1", [version]);
        if (applied.rows.length) return;

        // 파일 중 하나라도 실패하면 설치 내용과 이력 기록을 함께 롤백한다.
        for (const file of files) {
          const schema = await readFile(join(directory, file), "utf8");
          await db.execute(schema);
        }
        await db.execute("INSERT INTO g2b_schema_migrations (version) VALUES ($1)", [version]);
      });
    }
    console.log("로컬 PostgreSQL 스키마 적용 완료");
  } finally {
    // 스키마 적용 성공 여부와 관계없이 연결을 종료한다.
    await pool.end();
  }
}

/** 연결 문자열이나 서버 상세 오류를 출력하지 않고 실패를 알린다. */
main().catch((error) => {
  console.error("로컬 PostgreSQL 스키마 적용 실패", error.code ?? error.name);
  process.exitCode = 1;
});

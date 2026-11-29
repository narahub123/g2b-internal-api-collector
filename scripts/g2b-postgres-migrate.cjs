const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { Pool } = require("pg");
require("./register-project-typescript.cjs");
const { PostgresDatabase } = require("../src/server/g2b/repository/postgres-database");

/**
 * 명시적으로 지정된 로컬 PostgreSQL에 초기 스키마를 한 번 적용한다.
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

  // 초기 파일을 읽어 스키마 본문과 설치 이력을 같은 트랜잭션으로 반영한다.
  const schema = await readFile(join(__dirname, "../src/server/g2b/repository/postgres/001-initial.sql"), "utf8");
  const pool = new Pool({ connectionString });
  const db = new PostgresDatabase(pool);
  try {
    /** 동시에 시작된 설치를 잠금으로 직렬화하고 버전이 없을 때만 스키마를 설치한다. */
    await db.transaction(async () => {
      // 설치 대상의 동시 실행은 한 트랜잭션만 허용한다.
      await db.execute("SELECT pg_advisory_xact_lock(722152106001::bigint)");
      await db.execute("CREATE TABLE IF NOT EXISTS g2b_schema_migrations (version integer PRIMARY KEY)");
      // 이미 성공한 설치는 재실행해도 영향을 주지 않는다.
      const applied = await db.execute("SELECT 1 FROM g2b_schema_migrations WHERE version = 1");
      if (applied.rows.length) return;
      // 초기 스키마 전체를 실행한 뒤 성공한 버전을 기록한다.
      await db.execute(schema);
      await db.execute("INSERT INTO g2b_schema_migrations (version) VALUES (1)");
    });
    console.log("로컬 PostgreSQL 초기 스키마 적용 완료");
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

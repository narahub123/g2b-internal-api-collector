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
  // 통합 결과로 전환한 뒤 남아 있는 빈 구형 PDF 스키마를 제거한다.
  { version: 8, files: ["008-drop-legacy-pdf.sql"] },
  // 구형 추출 본문을 구조화 문서 저장소로 옮기고 구형 단위 테이블을 제거한다.
  { version: 9, files: ["009-consolidate-attachment-result-units.sql"] },
  // 새 이력은 기존 목록의 표시 데이터를 다시 만들지 않고 최신 이력만 연결한다.
  { version: 10, files: ["010-attempt-list-fast-path.sql"] },
  // 공고 관계 저장의 두 SQL과 실패 격리를 하나의 서버 호출에 묶는다.
  { version: 11, files: ["011-notice-work-relations.sql"] },
  // 공고 목록은 대상 키와 표시값만 유지하고 최신 이력은 관리자 조회로 옮긴다.
  { version: 12, files: ["012-notice-list-membership.sql"] },
  // 수집 성공 시 첨부 파일 작업을 직접 등록하도록 이벤트 생성을 중단한다.
  { version: 13, files: ["013-stop-attachment-events.sql"] },
  // 전환 검증 후 명시적으로 요청할 때에만 빈 이벤트 테이블을 삭제한다.
  { version: 14, files: ["014-drop-attachment-events.sql"] },
  // 공고와 첨부 Job이 공유하는 등록 진행 상태를 설치한다.
  { version: 15, files: ["015-notice-attachment-runs.sql"] },
  // 기존 사업자에는 통합단체번호를 비워 두고 필요한 요청에서 채운다.
  { version: 16, files: ["016-business-group-number.sql"] },
  // 기존 공고의 민간 업무구분을 원본 코드로 보정한다.
  { version: 17, files: ["017-private-notice-business.sql"] },
  // 저장된 외화 선택지를 조회할 때 원화와 레거시 공고를 읽지 않도록 부분 인덱스를 추가한다.
  { version: 18, files: ["018-notice-currency-options.sql"] },
  // 지역·업종 사전 수집이 종료된 뒤 전용 테이블과 일정 설정을 제거한다.
  { version: 19, files: ["019-drop-dictionary-collection.sql"] },
  // 비축 안내문은 원본 첨부의 NUL 이스케이프를 보존하며 DB 내부에서 제거한다.
  { version: 20, files: ["020-remove-reserve-attachment-notice.sql"] },
  // 원본 HTML 결과를 구조화 문서와 분리해 저장할 테이블을 추가한다.
  { version: 21, files: ["021-attachment-html-originals.sql"] },
  // 추천 결과, 공고 변경 번호와 지역코드 역색인을 설치한다.
  { version: 22, files: ["022-notice-recommendations.sql"] },
  // 사업자 원본을 재사용하는 추천 버전 컬럼과 공통 비교 쿼리를 설치한다.
  { version: 23, files: ["023-business-recommendation-data.sql"] },
];

/** 비밀값 없이 운영자가 확인할 수 있는 접속 대상 검증 오류다. */
class MigrationTargetError extends Error {}

/**
 * 명시된 로컬 또는 Neon 직접 연결을 검증한 뒤 PostgreSQL 풀 설정을 만든다.
 * @param connectionString 실행 셸에서 받은 직접 연결 URL.
 * @param env 대상 확인에 사용할 실행 환경 변수.
 * @returns 마이그레이션 연결에 사용할 풀 설정.
 * @throws 옵션 형식이나 승인된 연결 대상이 일치하지 않는 경우.
 */
function migrationTarget(connectionString, env) {
  // 잘못된 URL의 원문을 오류로 출력하지 않고 PostgreSQL 프로토콜만 허용한다.
  const url = connectionString ? URL.parse(connectionString) : null;
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new MigrationTargetError("DATABASE_URL_UNPOOLED에 PostgreSQL 직접 연결 주소를 설정하세요.");
  }

  // 옵션 없는 로컬 실행은 기존 루프백 주소와 쿼리 제한을 그대로 적용한다.
  if (["127.0.0.1", "[::1]"].includes(url.hostname)) {
    if (url.search) throw new MigrationTargetError("쿼리 매개변수가 없는 로컬 루프백 주소를 설정하세요.");
    return { connectionString };
  }

  // 외부 연결은 명시적인 허용 값과 별도로 지정한 호스트·DB 확인값이 모두 필요하다.
  const expectedHost = env.G2B_MIGRATION_EXPECTED_HOST?.trim();
  const expectedDatabase = env.G2B_MIGRATION_EXPECTED_DATABASE?.trim();
  if (env.G2B_MIGRATION_ALLOW_NEON !== "true" || !expectedHost || !expectedDatabase) {
    throw new MigrationTargetError("Neon 연결은 명시적 대상 확인이 필요합니다.");
  }

  // Neon 컴퓨트의 직접 엔드포인트와 표준 PostgreSQL 포트만 받아 풀러나 임의 호스트를 차단한다.
  const host = url.hostname;
  if (!/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/.test(host) ||
      host.split(".")[0].endsWith("-pooler") || (url.port && url.port !== "5432")) {
    throw new MigrationTargetError("Neon 직접 연결 주소가 필요합니다.");
  }

  // pg가 읽는 것과 같은 방식으로 DB 경로를 해석한 뒤 확인값과 정확히 대조한다.
  let database;
  try {
    database = decodeURI(url.pathname.slice(1));
  } catch {
    throw new MigrationTargetError("Neon DB 이름을 URL 경로에서 확인할 수 없습니다.");
  }
  if (!database || host !== expectedHost || database !== expectedDatabase) {
    throw new MigrationTargetError("Neon 호스트 또는 DB 이름이 일치하지 않습니다.");
  }

  // 접속 대상이나 TLS를 우회할 수 있는 옵션과 중복 설정을 거부한다.
  const params = url.searchParams;
  const channelBinding = params.get("channel_binding");
  if (url.hash || [...params.keys()].some((key) =>
    !["sslmode", "channel_binding"].includes(key) || params.getAll(key).length !== 1) ||
    !["require", "verify-full"].includes(params.get("sslmode")) ||
    (channelBinding !== null && !["require", "prefer"].includes(channelBinding))) {
    throw new MigrationTargetError("허용된 Neon TLS 연결 옵션을 확인하세요.");
  }

  // 드라이버가 서버 인증서와 호스트를 검증하도록 설정하고 환경의 기본 포트에 의존하지 않는다.
  url.searchParams.set("sslmode", "verify-full");
  url.port = "5432";
  // pg는 채널 바인딩을 URL이 아닌 풀 옵션으로 활성화한다.
  return { connectionString: url.href, enableChannelBinding: channelBinding !== null };
}

/**
 * 확인된 PostgreSQL 대상에 미적용 스키마 버전을 순서대로 적용한다.
 * @throws 대상 확인 또는 연결·스키마 적용에 실패한 경우.
 */
async function main() {
  // 단계별 전환을 위해 정리 옵션을 단독으로 지정한 경우만 허용한다.
  const dropAttachmentEvents = process.argv.length === 3 && process.argv[2] === "--drop-attachment-events";
  // 알 수 없는 옵션은 기존 대상 확인 규칙에 따라 거부한다.
  if (process.argv.length > 2 && !dropAttachmentEvents) {
    throw new MigrationTargetError("Neon 대상 확인값은 환경 변수로 설정하세요.");
  }
  // 정상 연결에만 풀을 생성하고 실패 시 대상 검사 단계에서 종료한다.
  const target = migrationTarget(process.env.DATABASE_URL_UNPOOLED?.trim(), process.env);

  // SQL 파일은 프로젝트의 고정된 스키마 경로에서 읽는다.
  const directory = join(__dirname, "../src/server/g2b/repository/postgres");
  const pool = new Pool(target);
  const db = new PostgresDatabase(pool);
  try {
    // 각 버전을 독립적으로 완료해 실패 시 해당 버전부터 다시 적용할 수 있게 한다.
    for (const { version, files } of migrations) {
      // 기본 실행에서는 검증과 보관이 필요한 테이블 삭제를 보류한다.
      if (version === 14 && !dropAttachmentEvents) continue;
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
        // 버전 기록과 스키마 및 데이터 변경을 함께 커밋한다.
        await db.execute("INSERT INTO g2b_schema_migrations (version) VALUES ($1)", [version]);
      });
    }
    console.log("PostgreSQL 스키마 적용 완료");
  } finally {
    // 스키마 적용 성공 여부와 관계없이 연결을 종료한다.
    await pool.end();
  }
}

/** 연결 문자열이나 서버 상세 오류를 출력하지 않고 실패를 알린다. */
main().catch((error) => {
  // 직접 작성한 대상 확인 메시지와 DB 오류 코드만 출력한다.
  console.error("PostgreSQL 스키마 적용 실패", error instanceof MigrationTargetError ? error.message : error.code ?? error.name);
  process.exitCode = 1;
});

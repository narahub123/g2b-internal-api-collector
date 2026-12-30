// 실제 마이그레이션과 독립 DB에서 변경 전후 저장 내용을 비교한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Client } = require("pg");
const { createPostgresTestDatabase, migratePostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");

// 운영 DB와 분리된 로컬 서버가 있을 때만 마이그레이션을 검증한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 업그레이드 시 비축 안내문만 지우고 원본 첨부, 다른 유형, 수집 메타데이터를 유지하는지 확인한다.
 * @param {import("node:test").TestContext} t 독립 DB를 정리할 테스트 컨텍스트.
 */
async function verifyReserveAttachmentNoticeMigration(t) {
  // 정식 스키마를 설치한 임시 DB에 이전 버전의 저장본을 재현한다.
  const url = await createPostgresTestDatabase(t, testUrl);
  // 픽스처 저장과 버전 적용 결과를 직접 조회할 연결이다.
  const db = new Client({ connectionString: url });
  // 픽스처 작업 전에 격리 DB 연결을 완료한다.
  await db.connect();
  try {
    // 이 임시 DB에서 데이터 정리 버전만 미적용 상태로 되돌린다.
    await db.query("DELETE FROM g2b_schema_migrations WHERE version = 20");
    // 안내문이 있는 두 비축 유형, 다른 유형, 안내문이 없는 비축 유형을 각각 저장한다.
    const fixtures = [
      ["RESERVE-12", "12", { notice: "기존 안내문" }],
      ["RESERVE-13", "13", null],
      ["OTHER", "01", { notice: "다른 유형의 안내문" }],
      ["NO-NOTICE", "12", undefined],
    ];
    // NUL이 있는 저장본과 일반 저장본을 각각 만들고 비공개 첨부도 보존되는지 확인한다.
    for (const [number, code, reserveAttachmentNotice] of fixtures) {
      // 업무 코드와 삭제 대상 필드를 제외한 나머지 저장 데이터를 비교할 원본이다.
      const data = {
        payload: { dlBidPbancM: { prcmBsneSeCd: code, description: "원본 값" } },
        documents: {
          reserveAttachmentNotice,
          attachments: {
            dlUntyAtchFileL: [{
              scrnIndtYn: "N",
              orgnlAtchFileNm: code === "12" ? "첨부\0파일.pdf" : "첨부파일.pdf",
              originalText: "\\u0000 ~0 ~1 \u0001 tildeEscapeFixture",
              originalKey: code === "12" ? { "~0": "물결표", "\0": "NUL" } : { "~0": "물결표" },
            }],
          },
        },
      };
      // NUL이 있는 행에는 연속 이스케이프와 유니코드 이스케이프로 적힌 물결표도 섞는다.
      const rawData = JSON.stringify(data).replace("tildeEscapeFixture",
        code === "12" ? String.raw`\u007E0 \\u007e \\\u0000` : "일반 첨부");
      // 공고 내용과 별도로 보존해야 할 수집일 및 조회용 값도 지정한다.
      await db.query("INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES ($1, '000', '2026-12-01T09:00:00Z', $2, '{}')",
        [number, rawData]);
    }
    // 수집일과 조회용 데이터를 포함한 원래 행을 읽는다.
    const before = (await db.query("SELECT * FROM notices ORDER BY number")).rows;
    // 정식 CLI를 통해 데이터 정리 버전을 적용한다.
    migratePostgresTestDatabase(url);
    // 갱신 대상 두 행은 기존 값에서 안내문 필드만 빼고 비교한다.
    const expected = before.map(({ data, ...row }) => {
      // 대상 유형 외에는 저장 문자열까지 동일해야 한다.
      if (!row.number.startsWith("RESERVE-")) return { ...row, data };
      // 기존 원본을 읽어 기대 결과에서 안내문만 제거한다.
      const notice = JSON.parse(data);
      // 실제 첨부와 원본 필드는 모두 비교 대상으로 유지한다.
      delete notice.documents.reserveAttachmentNotice;
      // 수집일과 조회용 데이터를 포함한 기대 행을 반환한다.
      return { ...row, data: notice };
    });
    // JSONB가 정리한 두 행은 파싱해 값으로 비교하고 비대상 행은 원본 문자열까지 확인한다.
    const after = (await db.query("SELECT * FROM notices ORDER BY number")).rows;
    assert.deepEqual(after.map(({ data, ...row }) => ({
      ...row, data: row.number.startsWith("RESERVE-") ? JSON.parse(data) : data,
    })), expected);
    // 다시 실행한 뒤에는 전체 저장 문자열까지 같아야 한다.
    migratePostgresTestDatabase(url);
    assert.deepEqual((await db.query("SELECT * FROM notices ORDER BY number")).rows, after);
    // 다른 버전과 같은 이력 테이블에 버전이 한 번만 기록되어야 한다.
    assert.deepEqual((await db.query("SELECT version FROM g2b_schema_migrations WHERE version = 20")).rows, [{ version: 20 }]);
  } finally {
    // 검증 연결을 닫아 테스트 종료 시 임시 DB를 정리할 수 있게 한다.
    await db.end();
  }
}

// 업그레이드와 재실행을 격리 PostgreSQL에서 검증한다.
test("비축 안내문 마이그레이션은 실제 첨부와 다른 공고를 보존한다", { skip: !testUrl }, verifyReserveAttachmentNoticeMigration);

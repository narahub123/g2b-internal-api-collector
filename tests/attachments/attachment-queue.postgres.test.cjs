// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 첨부 설정을 저장하고, 워커의 작업 선점 경쟁 이후 구조화된 결과 단위를 조회한다. */
test("PostgreSQL 첨부 워커는 한 번만 선점하고 결과 단위를 저장한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openAttachmentDispatch } = require("../../src/server/g2b/repository/attachment-dispatch");
  const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
  const { readAttachmentResultUnit } = require("../../src/server/g2b/repository/attachment-results");
  const { readAttachmentExtractionSettings, writeAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 첨부 작업은 실행권을 가진 워커만 선점하고 배치 본문을 저장한다.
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
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

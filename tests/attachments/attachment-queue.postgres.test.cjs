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
  // 저장 단계에서 실행한 SQL 수와 앱 경과 시간만 수집한다.
  const measurements = [];
  // 풀에서 새 연결을 만들 때 트랜잭션 내부 명령까지 계측할 수 있게 한다.
  let queryCount = 0;
  /** @param {import("pg").PoolClient} client SQL 실행을 계측할 테스트 연결. */
  pool.on("connect", (client) => {
    // 원래 실행기에 연결을 바인딩해 드라이버의 동작을 유지한다.
    const query = client.query.bind(client);
    /**
     * 테스트 연결에서 호출된 SQL을 집계한 뒤 그대로 실행한다.
     * @param {...unknown} args 원래 쿼리와 바인딩 인수.
     * @returns 드라이버가 반환하는 실행 결과.
     * @throws 드라이버가 동기 오류를 전달하는 경우.
     */
    client.query = (...args) => {
      // 트랜잭션 제어문을 포함해 호출 한 번을 기록한다.
      queryCount += 1;
      // 실제 PostgreSQL 실행 결과를 반환한다.
      return query(...args);
    };
  });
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
    // 트랜잭션 제어문을 포함해 작업 연장이 세 번의 DB 호출로 끝나는지 확인한다.
    const beforeRenew = queryCount;
    assert.equal(await attachments.renew(claim), true);
    assert.equal(queryCount - beforeRenew, 3);
    // 첫 페이지에 본문과 두 번째에 빈 단위를 제공해 배치 저장을 검사한다.
    const firstUnit = { blocks: [{ id: "1", kind: "paragraph", text: "첫 페이지" }] };
    /**
     * 선점한 작업의 저장 SQL 호출 수와 완료까지 걸린 시간을 기록한다.
     * @param {typeof claim} target 저장을 완료할 작업.
     * @param {string} hash 결과 재사용 키에 포함할 해시.
     * @param {object[] | undefined} units 저장할 본문 단위. 재사용 시 생략한다.
     * @returns 저장 확정 여부.
     * @throws 저장 실패를 호출자에게 전달한다.
     */
    async function finish(target, hash, units) {
      // 결과가 없는 재사용 요청과 신규 추출 요청에 맞춰 완료 데이터를 구성한다.
      const extraction = units
        ? { format: "pdf", version: "local", result: { document: { schemaVersion: 1, units } } }
        : { format: "pdf", version: "local", resultId: await attachments.findExtractionId(hash, { format: "pdf", version: "local" }) };
      // 선점과 검증 조회에서 발생한 호출을 저장 계측에서 제외한다.
      const before = queryCount;
      const started = performance.now();
      // 저장 완료 또는 오류 전파까지 대기한다.
      const completed = await attachments.finish(target, { hash, extraction });
      // 성공 경로별 SQL 횟수와 시간을 남긴다.
      measurements.push({ hash, sqlCalls: queryCount - before, elapsedMs: performance.now() - started });
      // 결과 및 상태 검증에 완료 여부를 전달한다.
      return completed;
    }
    // 한 배치에 들어가는 두 단위를 저장한다.
    assert.equal(await finish(claim, "stage2-fixture-hash", [firstUnit, { blocks: [] }]), true);
    const saved = await attachments.status(file.id);
    assert.equal(saved.status, "succeeded");
    // 저장한 첫 단위는 구조화 문서와 스키마 버전으로 조회되어야 한다.
    assert.deepEqual(await readAttachmentResultUnit(db, Number(saved.resultId), 1),
      { unitNumber: 1, document: { schemaVersion: 1, ...firstUnit } });
    // 추가 작업은 같은 실행권과 연결 풀에서 순차로 선점한다.
    /**
     * 파일 식별자를 바꿔 별도 추출 작업을 선점한다.
     * @param {string} id 시나리오별 고유 파일 식별자.
     * @returns 저장에 사용할 선점 정보.
     * @throws 작업을 접수하거나 선점하지 못한 경우.
     */
    async function claimFile(id) {
      // 동일한 추출기 설정을 사용하는 별도 파일을 접수한다.
      await attachments.enqueue({ ...file, id }, true);
      // 다음 저장에 사용할 실행권을 확보하고 대상 파일을 확인한다.
      const target = await attachments.claim();
      assert.equal(target?.file.id, id);
      // 호출자가 저장 시나리오를 실행하도록 선점 결과를 전달한다.
      return target;
    }
    // 빈 본문은 작업에 결과 ID를 연결하되 본문 행을 만들지 않는다.
    assert.equal(await finish(await claimFile("empty"), "empty-hash", []), true);
    const empty = await attachments.status("empty");
    assert.ok(empty.resultId);
    assert.equal(empty.unitCount, "0");
    assert.equal((await pool.query("SELECT 1 FROM g2b_attachment_document_units WHERE result_id = $1", [empty.resultId])).rowCount, 0);
    // 두 단위가 각각 개별 배치에 들어가도록 큰 본문 뒤에 두 번째 단위를 둔다.
    const largeUnit = { blocks: [{ id: "large", kind: "paragraph", text: "가".repeat(44_000) }] };
    assert.equal(await finish(await claimFile("multi"), "multi-hash", [largeUnit, firstUnit]), true);
    const multi = await attachments.status("multi");
    // 같은 결과 ID에서 원래 순서와 실제 본문 내용을 확인한다.
    assert.deepEqual(await readAttachmentResultUnit(db, Number(multi.resultId), 1),
      { unitNumber: 1, document: { schemaVersion: 1, ...largeUnit } });
    assert.deepEqual(await readAttachmentResultUnit(db, Number(multi.resultId), 2),
      { unitNumber: 2, document: { schemaVersion: 1, ...firstUnit } });
    // 재사용은 결과 ID만 연결하고 추가 본문을 만들지 않는다.
    assert.equal(await finish(await claimFile("reuse"), "multi-hash"), true);
    assert.equal((await attachments.status("reuse")).resultId, multi.resultId);
    assert.equal((await pool.query("SELECT 1 FROM g2b_attachment_document_units WHERE result_id = $1", [multi.resultId])).rowCount, 2);
    // 다른 버전의 결과 ID를 전달하면 작업을 완료하지 않고 기존 선점을 유지한다.
    const wrongKey = await claimFile("wrong-key");
    await assert.rejects(attachments.finish(wrongKey, {
      hash: "multi-hash", extraction: { format: "pdf", version: "different", resultId: multi.resultId },
    }), /재사용할 첨부 추출 결과/);
    assert.equal((await attachments.status("wrong-key")).status, "running");
    // 재시도 예정 시각에 도달한 수동 작업과 만료된 자동 작업을 같은 선점에서 복구한다.
    await attachments.enqueue({ ...file, id: "due-retry" }, true);
    await attachments.enqueue({ ...file, id: "expired-limit" }, false);
    await attachments.enqueue({ ...file, id: "expired-retry" }, false);
    await pool.query("UPDATE g2b_attachment_jobs SET status = 'retry_wait', available_at = 0, error = '재시도 원인' WHERE id = 'due-retry'");
    await pool.query(`UPDATE g2b_attachment_jobs SET status = 'running', token = 'stale', expires_at = 1,
      attempts = CASE WHEN id = 'expired-limit' THEN 4 ELSE 1 END WHERE id IN ('expired-limit', 'expired-retry')`);
    // 수동 재시도가 먼저 선점되고 자동 작업은 시도 한도에 따라 대기와 실패로 나뉜다.
    const dueRetry = await attachments.claim();
    assert.equal(dueRetry.file.id, "due-retry");
    assert.equal((await attachments.status("due-retry")).error, "재시도 원인");
    assert.equal((await attachments.status("expired-limit")).status, "failed");
    assert.equal((await attachments.status("expired-retry")).error, "첨부 작업 선점 만료");
    // 재선점할 수 있는 작업의 시도 횟수는 실제로 다시 선점할 때만 증가한다.
    const reclaimed = await attachments.claim();
    assert.equal(reclaimed.file.id, "expired-retry");
    assert.equal(reclaimed.attempts, 2);
    // 이전 작업 토큰은 같은 워커에서도 연장할 수 없다.
    assert.equal(await attachments.renew({ ...reclaimed, token: "stale" }), false);
    // 저장소가 두 번째 본문 행을 기록할 때 DB 제약 위반이 발생하도록 격리 DB를 구성한다.
    await pool.query("ALTER TABLE g2b_attachment_document_units ADD CHECK (unit_number <> 2) NOT VALID");
    const failingClaim = await claimFile("rollback");
    // 두 번째 배치 실패가 호출자에게 전달돼야 한다.
    await assert.rejects(finish(failingClaim, "rollback-hash", [largeUnit, firstUnit]), { code: "23514" });
    // 메타데이터와 첫 배치까지 롤백되고 선점 상태는 유지되어야 한다.
    assert.equal((await pool.query("SELECT 1 FROM g2b_attachment_results WHERE hash = $1", ["rollback-hash"])).rowCount, 0);
    assert.equal((await pool.query("SELECT 1 FROM g2b_attachment_document_units")).rowCount, 4);
    assert.equal((await attachments.status("rollback")).status, "running");
    // 변경 전후 같은 시나리오의 시간과 호출 수를 비교할 수 있도록 출력한다.
    t.diagnostic(JSON.stringify(measurements));
    // 재사용은 키 검사를 작업 갱신에 포함해 독립 조회를 한 번 줄인다.
    assert.deepEqual(measurements.map(({ sqlCalls }) => sqlCalls), [8, 8, 9, 6]);
    // 작업 행 변경 도중 워커 실행권이 만료되도록 갱신 문장에만 지연을 주입한다.
    await pool.query(`CREATE FUNCTION delay_attachment_renew() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(2); RETURN NEW; END $$;
      CREATE TRIGGER delay_attachment_renew BEFORE UPDATE OF expires_at ON g2b_attachment_jobs
      FOR EACH ROW WHEN (OLD.id = 'rollback') EXECUTE FUNCTION delay_attachment_renew()`);
    // 연장 전 선점 만료 시각을 저장하고 현재 워커의 실행권만 먼저 만료되게 한다.
    const { rows: [expiry] } = await pool.query("SELECT expires_at FROM g2b_attachment_jobs WHERE id = 'rollback'");
    await pool.query("UPDATE g2b_attachment_dispatch SET worker_expires_at = floor(extract(epoch FROM clock_timestamp()))::bigint + 2 WHERE id = 1");
    // 실행권 만료는 오류로 전파되고 이미 수행한 갱신도 롤백된다.
    await assert.rejects(attachments.renew(failingClaim), /첨부 워커 실행권/);
    assert.deepEqual((await pool.query("SELECT expires_at FROM g2b_attachment_jobs WHERE id = 'rollback'")).rows, [expiry]);
    // 새 실행권이 발급된 뒤에도 이전 워커가 완료 상태를 저장하지 못해야 한다.
    await pool.query("UPDATE g2b_attachment_dispatch SET worker_token = 'replacement', worker_expires_at = 4102444800 WHERE id = 1");
    await assert.rejects(attachments.finish(failingClaim, { error: "이전 워커", retry: true }), /첨부 워커 실행권/);
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

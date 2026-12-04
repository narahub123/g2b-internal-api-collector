const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../scripts/register-project-typescript.cjs");
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");

/** 후보가 없는 완료 처리에서 DB를 전혀 호출하지 않는지 확인한다. */
test("빈 첨부 후보는 설정 조회와 등록을 건너뛴다", async () => {
  const { registerAutomaticAttachments } = require("../../src/server/g2b/repository/attachment-auto-registration");
  // DB 접근이 발생하면 실패하도록 조회 및 쓰기 진입점을 막는다.
  const db = { dialect: "postgres", prepare: () => assert.fail("빈 후보에서 DB를 호출했습니다.") };
  // 완료 트랜잭션에 후보가 없는 경우를 실행한다.
  await registerAutomaticAttachments(db, []);
});

/** 세 업무의 이미 확보한 원본을 기존 조회 경로와 동일한 ID로 변환한다. */
test("메모리 원본에서 파일 ID와 PDF 우선 대상을 동일하게 계산한다", async () => {
  const { buildAttachmentRegistrationCandidates, listAttachmentJobs, preferredPdfFiles } =
    require("../../src/features/download-g2b-attachment/server/attachment-catalog");
  const { findAttachmentExtractor } = require("../../src/shared/model/g2b/attachment-extraction");
  // 같은 이름의 PDF에 밀리는 HWP와 분류가 없는 파일을 후보에서 제외한다.
  const group = "18ea67ca-9f82-4e49-843a-eb199eea1e92";
  const number = "R26BK01830378";
  const attachments = { dlUntyAtchFileL: ["same.pdf", "same.hwp", "unclassified.pdf"].map((filename, index) => ({
    untyAtchFileNo: group, atchFileSqno: index + 1, orgnlAtchFileNm: filename, scrnIndtYn: "Y",
    atchFileKndCd: index === 2 ? undefined : "첨020297",
  })) };
  const notice = { number, revision: "000", payload: { dmItemMap: {
    bidPbancNo: number, bidPbancOrd: "000", prcmBsneSeCd: "03", untyAtchFileNo: group,
  } }, documents: { attachments } };
  const plan = { number, payload: { dlOderPlanM: { oderPlanUntyAtchFileNo: group } }, attachments };
  const spec = { number, payload: { dlBfSpecM: { untyAtchFileNo: group } }, attachments };
  // 기존 조회 함수가 이미 저장한 것과 동일한 원본을 받도록 저장소를 구성한다.
  const repository = { find: async () => notice, findOrderPlan: async () => plan, findPriorSpec: async () => spec };
  for (const { section, record } of [{ section: "notices", record: notice },
    { section: "order-plans", record: plan }, { section: "prior-specs", record: spec }]) {
    // 전체 목록에 기존 자동 인계 조건을 적용한 결과가 직접 판별과 일치해야 한다.
    const files = await listAttachmentJobs({ section, number, revision: record.revision ?? "" }, repository);
    const eligible = files.filter((file) => file.documentKind && findAttachmentExtractor(file.filename)
      && !preferredPdfFiles(file, files).length);
    assert.deepEqual(eligible.map(({ filename }) => filename), ["same.pdf"]);
    const candidates = buildAttachmentRegistrationCandidates({ section, record });
    assert.deepEqual(candidates.map(({ file }) => file.id), eligible.map(({ id }) => id));
  }
});

/** 실제 완료 API와 삭제 마이그레이션을 함께 검증한다. */
test("이벤트 테이블 삭제 후 세 업무의 성공 확정만 첨부를 등록한다",
  { skip: !process.env.G2B_POSTGRES_TEST_URL }, async (t) => {
    // 이 테스트가 소유한 DB에 기본 마이그레이션과 명시적 삭제 단계를 적용한다.
    const url = await createPostgresTestDatabase(t, process.env.G2B_POSTGRES_TEST_URL);
    const { Pool } = require("pg");
    const { execFileSync } = require("node:child_process");
    const { G2bDatabase } = require("../../src/server/g2b/repository/database");
    const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
    const { openNoticeQueue } = require("../../src/server/g2b/repository/notice-queue");
    const { openCollectionAttempts } = require("../../src/server/g2b/repository/collection-attempts");
    const { writeAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
    const { openAttachmentDispatch } = require("../../src/server/g2b/repository/attachment-dispatch");
    const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
    const pool = new Pool({ connectionString: url });
    try {
      const db = new G2bDatabase(new PostgresDatabase(pool));
      // 보관 전 실패 행이 남아 있으면 마이그레이션을 거부한다.
      await db.prepare("INSERT INTO g2b_attachment_events(section, number, revision, completion_id, failed_at) VALUES ('notices', 'old', '000', 1, 1)").run();
      /** 테스트 연결에서 정리 마이그레이션을 실행한다. */
      function dropEvents() {
        execFileSync(process.execPath, ["scripts/g2b-postgres-migrate.cjs", "--drop-attachment-events"],
          { env: { ...process.env, DATABASE_URL_UNPOOLED: url }, stdio: "pipe" });
      }
      assert.throws(dropEvents, /P0001/);
      // 테스트에서는 실패 행의 운영 보관을 흉내 내고 빈 테이블만 삭제한다.
      await db.prepare("DELETE FROM g2b_attachment_events WHERE failed_at IS NOT NULL").run();
      dropEvents();
      assert.equal((await db.prepare("SELECT to_regclass('public.g2b_attachment_events') AS name").get()).name, null);
      // PDF 공고서만 허용하고 작업과 시도 완료에 전달할 후보를 준비한다.
      await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: ["첨020297"], fileFormats: ["pdf"] });
      /** 편의상 업무마다 고유 파일 ID를 가진 후보를 구성한다. */
      function candidate(section, number, filename = "fixture.pdf") {
        return { documentKind: "첨020297", format: filename.split(".").at(-1), file: { id: number, filename,
          owner: { section, number, revision: section === "notices" ? "000" : "" },
          source: section, group: "group", seq: "1" } };
      }
      const jobs = openNoticeQueue(db);
      const history = openCollectionAttempts(db);
      const [id] = await jobs.enqueue([{ number: "NOTICE", revision: "000", methodCode: "" }], false);
      const job = await jobs.claim(0);
      assert.equal(job.id, id);
      const plan = candidate("order-plans", "SAVED-PLAN");
      const attempt = await history.start({ section: "order-plans", number: "REQUESTED-PLAN" }, id);
      const notice = candidate("notices", "NOTICE");
      const success = { kind: "success", related: [], result: {}, attachmentCandidates: [notice, notice] };
      const attempts = [{ id: attempt, status: "succeeded", error: null, finishedAt: new Date().toISOString(),
        attachmentNumber: "SAVED-PLAN", attachmentCandidates: [plan] }];
      // 등록을 강제로 실패시켜 공고와 부가 시도 모두 완료되기 전 상태로 복원되는지 확인한다.
      await db.prepare("ALTER TABLE g2b_attachment_jobs ADD CONSTRAINT reject_fixture CHECK (id <> 'NOTICE')").run();
      await assert.rejects(jobs.finish(id, success, 0, attempts, job.executions), { code: "23514" });
      assert.equal((await jobs.get(id)).status, "running");
      assert.equal((await db.prepare("SELECT status FROM g2b_collection_attempts WHERE id = ?").get(attempt)).status, "pending");
      assert.equal(await openAttachmentQueue(db).status(plan.file.id), undefined);
      // 실패 조건을 제거한 뒤 동일 완료를 재시도하고 중복 완료도 한 번만 반영한다.
      await db.prepare("ALTER TABLE g2b_attachment_jobs DROP CONSTRAINT reject_fixture").run();
      assert.equal(await jobs.finish(id, success, 0, attempts, job.executions), true);
      assert.equal(await jobs.finish(id, success, 0, attempts, job.executions), false);
      // 단독 시도는 실패, 미선택 형식을 건너뛰고 선택한 사전규격 파일만 등록한다.
      const failed = await history.start({ section: "prior-specs", number: "FAILED" });
      await history.finish(failed, "failed", "부분 수집 실패", undefined, undefined, undefined, [candidate("prior-specs", "FAILED")]);
      const spec = await history.start({ section: "prior-specs", number: "SPEC" });
      await history.finish(spec, "succeeded", null, undefined, undefined, undefined,
        [candidate("prior-specs", "SPEC"), candidate("prior-specs", "SKIP", "fixture.hwp")]);
      assert.deepEqual((await db.prepare("SELECT id FROM g2b_attachment_jobs ORDER BY id").all()).map(({ id }) => id),
        ["NOTICE", "SAVED-PLAN", "SPEC"]);
      // 테이블 삭제 후에도 수동 등록과 파일 큐 예약은 동작한다.
      await openAttachmentQueue(db).enqueue(candidate("notices", "MANUAL").file, true);
      const dispatch = openAttachmentDispatch(db);
      const lease = await dispatch.acquireWorker(await dispatch.reserve());
      const worker = openAttachmentQueue(db, lease.token);
      const claim = await worker.claim();
      assert.equal(claim.file.id, "MANUAL");
      // 파일 실패는 이미 커밋된 공고 성공 상태에 영향을 주지 않는다.
      assert.equal(await worker.finish(claim, { retry: true, error: "추출 실패" }), true);
      assert.equal((await worker.status("MANUAL")).status, "retry_wait");
      assert.equal((await jobs.get(id)).status, "succeeded");
      await lease.release();
    } finally {
      // 테스트 DB 정리 전에 풀을 닫는다.
      await pool.end();
    }
  });

require("../../scripts/register-project-typescript.cjs");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chooseNoticePair, noticePairs } = require("../../src/shared/model/g2b/notice-attachment-preference");

/** 양쪽 모두 크기 제한을 넘기면 어떤 정책도 상대 파일을 추천하지 않아야 한다. */
test("둘 다 추출할 수 없는 공고서 쌍에는 선택 대상이 없다", async () => {
  const { attachmentSelections } = require("../../src/features/download-g2b-attachment/server/attachment-catalog");
  const owner = { section: "notices", number: "R26BK01883534", revision: "000" };
  const bytes = 51 * 1024 * 1024;
  const files = [
    { id: "a", owner, source: "notice", filename: "공고서.hwpx", documentKind: "첨020297", bytes },
    { id: "b", owner, source: "notice", filename: "공고서.pdf", documentKind: "첨020417", bytes },
  ];
  // 관리자가 어느 정책을 골라도 두 행에 모두 추출 불가 상태를 반환한다.
  for (const policy of ["original", "pdf", "smallest"]) {
    const rows = await attachmentSelections(files, async () => ({ noticeFilePreference: policy, fileFormats: ["hwp", "pdf"] }));
    assert.deepEqual(rows.map(({ alternatives, pairUnavailable }) => ({ alternatives, pairUnavailable })), [
      { alternatives: [], pairUnavailable: true }, { alternatives: [], pairUnavailable: true },
    ]);
  }
  // 한쪽만 제한을 통과할 때는 정책보다 추출 가능 여부를 우선한다.
  const rows = await attachmentSelections([{ ...files[0], bytes: 10 }, files[1]], async () => ({ noticeFilePreference: "pdf", fileFormats: ["hwp", "pdf"] }));
  assert.deepEqual(rows.map(({ alternatives }) => alternatives.map(({ id }) => id)), [[], ["a"]]);
  // HTML 공고서 원본은 형식을 활성화했을 때만 원본 우선 정책의 대상이 된다.
  const htmlPair = [{ ...files[0], filename: "공고서.htm", bytes: 10 }, { ...files[1], bytes: 20 }];
  const disabled = await attachmentSelections(htmlPair, async () => ({ noticeFilePreference: "original", fileFormats: ["pdf"] }));
  const enabled = await attachmentSelections(htmlPair, async () => ({ noticeFilePreference: "original", fileFormats: ["html", "pdf"] }));
  // 형식을 선택하기 전에는 PDF, 선택한 뒤에는 HTML 원본이 각 쌍에서 우선한다.
  assert.deepEqual(disabled.map(({ alternatives }) => alternatives.map(({ id }) => id)), [["b"], []]);
  assert.deepEqual(enabled.map(({ alternatives }) => alternatives.map(({ id }) => id)), [[], ["a"]]);
});

/** 공고 본문 원본과 변환본으로 정책과 범위 제한을 검증한다. */
test("공고서 쌍의 우선순위, 크기 폴백과 모호한 쌍", () => {
  const owner = { section: "notices", number: "R26BK01883534", revision: "000" };
  const original = { id: "a", owner, source: "notice", filename: "공고서.hwpx", documentKind: "첨020297", bytes: 50 };
  const pdf = { id: "b", owner, source: "notice", filename: "공고서.pdf", documentKind: "첨020417", bytes: 80 };
  const pair = noticePairs([original, pdf]).get(original.id);
  assert.equal(chooseNoticePair(pair, "original").id, "a");
  assert.equal(chooseNoticePair(pair, "pdf").id, "b");
  assert.equal(chooseNoticePair(pair, "smallest").id, "a");
  assert.equal(chooseNoticePair({ original, pdf: { ...pdf, bytes: 50 } }, "smallest").id, "b");
  assert.equal(chooseNoticePair({ original: { ...original, bytes: undefined }, pdf }, "smallest").id, "b");
  assert.equal(noticePairs([original]).size, 0);
  assert.equal(noticePairs([pdf]).size, 0);
  assert.equal(noticePairs([original, { ...pdf, source: "proposal" }]).size, 0);
  assert.equal(noticePairs([original, { ...pdf, documentKind: "첨020300" }]).size, 0);
  assert.equal(noticePairs([original, pdf, { ...pdf, id: "c" }]).size, 0);
});

/** 격리 PostgreSQL에서 설정 저장과 조기·완료 등록이 같은 공고서 선택을 유지하는지 확인한다. */
test("공고서 쌍은 설정 한 번으로 조기·완료 등록에서 하나만 남는다",
  { skip: !process.env.G2B_POSTGRES_TEST_URL }, async (t) => {
    const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
    const { getG2bDatabase, closeG2bDatabase } = require("../../src/server/g2b/repository");
    const { registerAutomaticAttachments } = require("../../src/server/g2b/repository/attachment-auto-registration");
    const { readAttachmentExtractionSettings, writeAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
    const { acquireNoticeWorkerLease } = require("../../src/server/g2b/repository/notice-worker-lease");
    const { executeNoticeJob } = require("../../src/features/collect-g2b/api/collect-and-save-notice");
    const { runAttachmentWorker } = require("../../src/features/download-g2b-attachment/server/attachment-worker");
    const { success, session, mockFetch, group } = require("../helpers/g2b-test-fixtures.cjs");
    // 프로젝트 마이그레이션을 적용해 운영과 같은 설정 행·큐를 준비한다.
    const previous = process.env.DATABASE_URL;
    const previousToken = process.env.ATTACHMENT_MANUAL_TOKEN;
    const previousMode = process.env.ATTACHMENT_WORKER_MODE;
    process.env.DATABASE_URL = await createPostgresTestDatabase(t, process.env.G2B_POSTGRES_TEST_URL);
    const db = getG2bDatabase();
    const lease = await acquireNoticeWorkerLease(db);
    try {
      assert.ok(lease);
      assert.equal((await readAttachmentExtractionSettings(db)).noticeFilePreference, "original");
      const { parseAttachmentExtractionSettings } = require("../../src/shared/model/g2b/attachment-extraction-settings");
      assert.equal(parseAttachmentExtractionSettings(true, [], [], "unsupported"), undefined);
      const docs = ["첨020297", "첨020417"];
      const formats = ["hwp", "pdf"];
      let downloads = 0;
      let oversized = false;
      // 본문 조회는 하나의 응답에서 동일한 이름의 원본과 변환본을 보낸다.
      mockFetch(t, (path, options) => {
        if (path === "/") return session();
        if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
        if (path.endsWith("/selectItemAnncMngV.do")) {
          const { bidPbancNo } = JSON.parse(options.body).dmItemMap;
          return success({ dmItemMap: { bidPbancNo, bidPbancOrd: "000", bidPbancNm: "회귀 공고",
            prcmBsneSeCd: "03", itemPbancUntyAtchFileNo: group } });
        }
        if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
        if (path.endsWith("/downloadFile.do")) {
          // 원본 다운로드까지 도달했는지만 확인하고 실제 문서 파싱은 실행하지 않는다.
          downloads++;
          return new Response(null, { status: 404 });
        }
        if (path.endsWith("/selectUntyAtchFileList.do")) return success({ dlUntyAtchFileL: formats.map((format, index) => ({
          untyAtchFileNo: group, atchFileSqno: index + 1, orgnlAtchFileNm: "공고서." + format,
          scrnIndtYn: "Y", atchFileKndCd: docs[index], fileSz: oversized ? 51 * 1024 * 1024 : index ? 10 : 20,
        })) });
        assert.fail(path);
      });
      const prepare = db.prepare.bind(db);
      let reads = 0;
      // DB는 그대로 쓰고 기존 설정 조회 문장만 계수한다.
      t.mock.method(db, "prepare", (sql) => {
        if (sql.startsWith("SELECT enabled, options_json FROM collection_schedule_settings")) reads++;
        return prepare(sql);
      });
      for (const [index, policy, allowed, expected] of [
        [1, "original", formats, "hwp"], [2, "pdf", formats, "pdf"],
        [3, "smallest", formats, "pdf"], [4, "pdf", ["hwp"], "hwp"],
      ]) {
        const number = "R26BK9999000" + index;
        const settings = { enabled: true, documentKinds: docs, fileFormats: allowed, noticeFilePreference: policy };
        await writeAttachmentExtractionSettings(db, settings);
        assert.deepEqual(await readAttachmentExtractionSettings(db), settings);
        const before = reads;
        const outcome = await executeNoticeJob({ id: null, force: true, executions: 1,
          input: { number, revision: "000", methodCode: "", lookup: { businessCode: "03" } } }, lease.token);
        assert.equal(outcome.kind, "success", JSON.stringify(outcome));
        // 완료 직전에 설정을 변경해도 이미 선택한 공고서의 반대편을 등록하지 않는다.
        await writeAttachmentExtractionSettings(db, { ...settings, noticeFilePreference: expected === "hwp" ? "pdf" : "original" });
        await registerAutomaticAttachments(db, outcome.attachmentCandidates);
        const jobs = await prepare("SELECT file FROM g2b_attachment_jobs WHERE file::jsonb->'owner'->>'number' = ?").all(number);
        assert.deepEqual(jobs.map(({ file }) => JSON.parse(String(file)).filename), ["공고서." + expected]);
        assert.equal(JSON.parse(String(jobs[0].file)).noticePreferenceResolved, true);
        assert.equal(reads - before, 1);
      }
      // 관리자 수동 요청의 허용 대상과 상세 화면의 선택 대상이 일치해야 한다.
      const manualToken = "attachment-policy-test";
      process.env.ATTACHMENT_MANUAL_TOKEN = manualToken;
      process.env.ATTACHMENT_WORKER_MODE = "local";
      const accessModule = require.resolve("../../src/server/auth/business-access");
      require.cache[accessModule] = { exports: { checkAdminAction: async () => null } };
      const { loadAttachmentJobs } = require("../../src/_pages/admin/g2b/ui/attachment-preview-data");
      const { requestAttachment } = require("../../src/_pages/admin/g2b/ui/attachment-request");
      const owner = { section: "notices", number: "R26BK99990001", revision: "000" };
      const form = new FormData();
      form.set("token", manualToken);
      await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: docs, fileFormats: formats,
        noticeFilePreference: "original" });
      const beforePreview = reads;
      const displayed = await loadAttachmentJobs(owner.section, owner.number, owner.revision);
      const original = displayed.find(({ file }) => file.filename.endsWith(".hwp"));
      const pdf = displayed.find(({ file }) => file.filename.endsWith(".pdf"));
      assert.equal(reads - beforePreview, 1);
      assert.deepEqual(original.alternatives, []);
      assert.equal(pdf.alternatives[0].id, original.file.id);
      assert.match(await requestAttachment(owner, pdf.file.id, "", form), /원본 우선/);
      assert.equal(await requestAttachment(owner, original.file.id, "", form), "수동 처리 대기");
      // 주소가 없는 구형 형태에서도 새 정책을 확정한 원본은 다시 PDF 우선으로 제외하지 않는다.
      await db.prepare(`UPDATE g2b_attachment_jobs SET file = (file::jsonb - 'download')::text
        WHERE file::jsonb->'owner'->>'number' = ?`).run("R26BK99990001");
      const beforeWorker = reads;
      await runAttachmentWorker(new AbortController().signal, { once: true });
      assert.equal(downloads, 4);
      assert.equal(reads, beforeWorker);

      // 양쪽을 추출할 수 없는 새 공고는 자동·수동 등록 모두 큐에 쓰지 않는다.
      oversized = true;
      const unavailableOwner = { ...owner, number: "R26BK99990005" };
      const outcome = await executeNoticeJob({ id: null, force: true, executions: 1,
        input: { number: unavailableOwner.number, revision: "000", methodCode: "", lookup: { businessCode: "03" } } }, lease.token);
      assert.equal(outcome.kind, "success", JSON.stringify(outcome));
      await registerAutomaticAttachments(db, outcome.attachmentCandidates);
      const unavailable = await loadAttachmentJobs(unavailableOwner.section, unavailableOwner.number, unavailableOwner.revision);
      assert.equal(unavailable.length, 2);
      for (const { file, pairUnavailable } of unavailable) {
        assert.equal(pairUnavailable, true);
        assert.equal(await requestAttachment(unavailableOwner, file.id, "", form),
          "공고서 원본과 PDF 변환본 모두 추출할 수 없습니다.");
      }
      assert.deepEqual(await prepare("SELECT id FROM g2b_attachment_jobs WHERE file::jsonb->'owner'->>'number' = ?")
        .all(unavailableOwner.number), []);
    } finally {
      // 테스트의 워커 실행권과 DB 연결을 해제한다.
      await lease?.release();
      await closeG2bDatabase();
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      if (previousToken === undefined) delete process.env.ATTACHMENT_MANUAL_TOKEN;
      else process.env.ATTACHMENT_MANUAL_TOKEN = previousToken;
      if (previousMode === undefined) delete process.env.ATTACHMENT_WORKER_MODE;
      else process.env.ATTACHMENT_WORKER_MODE = previousMode;
    }
  });

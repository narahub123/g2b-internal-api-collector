// 공개 목록과 기존 큐 후보를 같은 입력으로 비교한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../scripts/register-project-typescript.cjs");
// 프로젝트 스키마를 적용할 로컬 테스트 DB 도구다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** PDF는 출처별로 알리고 비PDF는 필요한 출처가 모두 끝났을 때만 알린다. */
test("조기 등록은 늦게 발견한 동명 PDF를 반영한다", async () => {
  // 수집 중 사용할 첨부 집계와 기존 완료 후보 생성기를 불러온다.
  const { createNoticeAttachmentProgress } = require("../../src/features/collect-g2b/api/notice-attachment-progress");
  const { buildAttachmentRegistrationCandidates } = require("../../src/features/download-g2b-attachment/server/attachment-catalog");
  // 기존 공개 공고 파일 조건에 맞는 원본 목록을 구성한다.
  const base = { number: "R26TEST", revision: "000", title: "시험", collectedAt: "2026-12-06",
    payload: { dmItemMap: { bidPbancNo: "R26TEST", bidPbancOrd: "000", itemPbancUntyAtchFileNo: "18ea67ca-9f82-4e49-843a-eb199eea1e92", prcmBsneSeCd: "01" } } };
  /** @param {string} filename 원본 파일명. @param {number} seq 그룹 내 파일 순번. */
  const row = (filename, seq) => ({ untyAtchFileNo: base.payload.dmItemMap.itemPbancUntyAtchFileNo, atchFileSqno: seq, orgnlAtchFileNm: filename,
    scrnIndtYn: "Y", dwnldPrmsYn: "Y", atchFileKndCd: "첨023001", atchFilePathNm: "/data/Attachfiles/" + filename });
  const first = { documents: { attachments: { dlUntyAtchFileL: [row("same.hwp", 1), row("unique.hwp", 2)] } } };
  const last = { posts: { list: {}, entries: [{ bbsNo: "B", pstNo: "3",
    detail: { dlPstM: { untyAtchFileNo: base.payload.dmItemMap.itemPbancUntyAtchFileNo } },
    attachments: { dlUntyAtchFileL: [row("same.pdf", 3)] } }] } };
  const batches = [];
  /** 등록할 후보를 DB 대신 테스트 배열에 보관한다. */
  const progress = createNoticeAttachmentProgress(base, ["body", "posts"], async (files) => { batches.push(...files); });
  // 첫 목록만 확보하면 비PDF를 확정하지 않는다.
  progress.report(first);
  progress.finish("body", true);
  assert.deepEqual(batches, []);
  // 마지막 출처의 PDF는 바로 등록하고 같은 이름의 HWP는 제거한다.
  progress.report(last);
  progress.finish("posts", true);
  await progress.flush();
  assert.deepEqual(batches.map(({ file }) => file.filename).sort(), ["same.pdf", "unique.hwp"]);
  // 조기 후보는 기존 완료 등록과 동일한 파일 ID와 직접 다운로드 정보를 보존한다.
  const final = buildAttachmentRegistrationCandidates({ section: "notices", record: { ...base, ...last } });
  assert.equal(batches.find(({ file }) => file.filename === "same.pdf").file.id, final[0].file.id);
  assert.equal(batches[0].file.download.kind, "public");
  // 출처 목록에 실패가 있으면 확보한 PDF만 유지하고 비PDF는 최종 등록에 맡긴다.
  batches.length = 0;
  const incomplete = createNoticeAttachmentProgress(base, ["body", "posts"], async (files) => { batches.push(...files); });
  incomplete.report(first);
  incomplete.report(last);
  incomplete.finish("body", true);
  incomplete.finish("posts", false);
  await incomplete.flush();
  assert.deepEqual(batches.map(({ file }) => file.filename), ["same.pdf"]);
});

/** 외부 조회가 진행 중인 공고의 PDF를 DB에 등록하고 저장 전에 워커에서 끝낸다. */
test("PostgreSQL 조기 후보는 공고 저장 없이 다운로드하고 마지막 목록에서 비PDF를 확정한다",
  { skip: !testUrl, timeout: 20_000 }, async (t) => {
    // 작업과 원본을 함께 확인할 격리 DB를 준비한다.
    const url = await createPostgresTestDatabase(t, testUrl);
    const previousUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = url;
    const { createHash } = require("node:crypto");
    const { getG2bDatabase, getG2bRepository, closeG2bDatabase } = require("../../src/server/g2b/repository");
    const { acquireNoticeWorkerLease } = require("../../src/server/g2b/repository/notice-worker-lease");
    const { writeAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
    const { registerEarlyNoticeAttachments, registerAutomaticAttachments } = require("../../src/server/g2b/repository/attachment-auto-registration");
    const { buildAttachmentRegistrationCandidates } = require("../../src/features/download-g2b-attachment/server/attachment-catalog");
    const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
    const { runAttachmentWorker } = require("../../src/features/download-g2b-attachment/server/attachment-worker");
    const { findAttachmentExtractor } = require("../../src/shared/model/g2b/attachment-extraction");
    const { loadAttachmentJobs } = require("../../src/_pages/admin/g2b/ui/attachment-preview-data");
    const { success, session, mockFetch, key, group, noticeDetail } = require("../helpers/g2b-test-fixtures.cjs");
    // 파일 목록과 별개의 발주계획 조회를 멈춰 등록 시점을 원본 저장 시점과 구분한다.
    const posts = Promise.withResolvers();
    const related = Promise.withResolvers();
    const pdfReady = Promise.withResolvers();
    const otherReady = Promise.withResolvers();
    const { collectNotice } = require("../../src/features/collect-g2b/api/notices");
    const db = getG2bDatabase();
    const store = getG2bRepository();
    const queue = openAttachmentQueue(db);
    const documentKind = "첨020297";
    const bytes = "다운로드 본문";
    const hash = createHash("sha256").update(bytes).digest("hex");
    let downloads = 0;
    let collection;
    const lease = await acquireNoticeWorkerLease(db);
    try {
      assert.ok(lease);
      // 동일한 원본의 캐시를 마련해 다운로드 후 결과 연결까지 실제 워커 경로로 확인한다.
      const extractor = findAttachmentExtractor("body.pdf");
      await db.prepare(`INSERT INTO g2b_attachment_results(hash, format, extractor_version, unit_count, character_count)
        VALUES (?, ?, ?, 1, 0)`).run(hash, extractor.format, extractor.version);
      await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: [documentKind], fileFormats: ["pdf", "hwp"] });
      /** 수집 API 일부를 대기시키고 첨부 다운로드는 실제 워커에 응답한다. */
      mockFetch(t, (path) => {
        if (path === "/") return session();
        if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
        if (path.endsWith("/selectItemAnncMngV.do")) return noticeDetail({
          prcmBsneSeCd: "03", itemPbancUntyAtchFileNo: group, oderPlanNo: "R26DD00000001",
        });
        if (path.endsWith("/selectOderPlan.do")) return related.promise;
        if (path.endsWith("/selectNtcPstList.do")) return posts.promise;
        if (path.endsWith("/selectUntyAtchFileList.do")) return success({ dlUntyAtchFileL: ["body.pdf", "other.hwp"].map((filename, index) => ({
          untyAtchFileNo: group, atchFileSqno: index + 1, orgnlAtchFileNm: filename,
          scrnIndtYn: "Y", dwnldPrmsYn: "Y", atchFileKndCd: documentKind,
        })) });
        if (path.endsWith("/downloadFile.do")) {
          downloads++;
          return new Response(bytes, { headers: { "content-type": "application/pdf" } });
        }
        assert.fail(path);
      });
      // 공고가 존재하지 않는 상태에서 본문 PDF가 먼저 큐에 등록될 때까지 기다린다.
      collection = collectNotice(key, "", undefined, { businessCode: "03" }, async (files) => {
        await registerEarlyNoticeAttachments(db, lease.token, files);
        if (files[0].format === "pdf") pdfReady.resolve(files[0]);
        else otherReady.resolve(files[0]);
      });
      const pdf = await Promise.race([pdfReady.promise, collection.then(() => assert.fail("조기 PDF 등록 없이 수집이 끝났습니다."))]);
      assert.equal(await store.find(key), null);
      assert.deepEqual(await loadAttachmentJobs("notices", key.number, key.revision), []);
      assert.equal((await queue.status(pdf.file.id)).status, "pending");
      await runAttachmentWorker(AbortSignal.timeout(8_000), { once: true });
      assert.equal(downloads, 1);
      assert.equal((await queue.status(pdf.file.id)).status, "succeeded");
      assert.equal(await store.find(key), null);
      assert.equal(Number((await db.prepare("SELECT count(*) AS n FROM g2b_attachment_jobs").get()).n), 1);
      // 정상 빈 공지 목록만 풀면 발주계획 조회가 남아 있어도 비PDF가 등록된다.
      posts.resolve(success({ dlPstL: [] }));
      const other = await otherReady.promise;
      assert.equal((await queue.status(other.file.id)).status, "pending");
      assert.equal(await store.find(key), null);
      related.resolve(success({ dlOderPlanM: { oderPlanNo: "R26DD00000001" } }));
      const { notice } = await collection;
      // 원본 저장을 생략한 경우 공개 후보가 생기지 않으며, 최종 등록은 같은 ID의 결과를 보존한다.
      assert.deepEqual(await loadAttachmentJobs("notices", key.number, key.revision), []);
      await store.save(notice);
      await registerAutomaticAttachments(db, buildAttachmentRegistrationCandidates({ section: "notices", record: notice }));
      assert.equal(Number((await db.prepare("SELECT count(*) AS n FROM g2b_attachment_jobs").get()).n), 2);
      assert.equal((await queue.status(pdf.file.id)).status, "succeeded");
      // 설정을 끄면 새로운 조기 후보는 등록하지 않는다.
      const disabled = { ...pdf, file: { ...pdf.file, id: "disabled-candidate" } };
      await writeAttachmentExtractionSettings(db, { enabled: false, documentKinds: [documentKind], fileFormats: ["pdf", "hwp"] });
      await registerEarlyNoticeAttachments(db, lease.token, [disabled]);
      assert.equal(await queue.status(disabled.file.id), undefined);
      // 구형 수동 대기 행에는 다운로드 정보만 더하고 수동 우선순위를 유지한다.
      const { download, ...legacy } = pdf.file;
      legacy.id = "legacy-manual";
      await queue.enqueue(legacy, true);
      await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: [documentKind], fileFormats: ["pdf", "hwp"] });
      await registerEarlyNoticeAttachments(db, lease.token, [{ ...pdf, file: { ...legacy, download } }]);
      const manual = await db.prepare("SELECT priority, status, file FROM g2b_attachment_jobs WHERE id = ?").get(legacy.id);
      assert.equal(Number(manual.priority), 1);
      assert.equal(manual.status, "pending");
      assert.deepEqual(JSON.parse(String(manual.file)).download, download);
      // 만료된 공고 워커는 조기 상태를 갱신할 수 없다.
      await lease.release();
      await assert.rejects(registerEarlyNoticeAttachments(db, lease.token, [pdf]), /실행권/);
    } finally {
      // 실패해도 대기 중인 수집을 깨워 테스트 연결을 정리한다.
      posts.resolve(success({ dlPstL: [] }));
      related.resolve(success({ dlOderPlanM: { oderPlanNo: "R26DD00000001" } }));
      await collection?.catch(() => {});
      await lease?.release();
      await closeG2bDatabase();
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    }
  });

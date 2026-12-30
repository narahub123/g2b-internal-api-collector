// 실제 프로젝트 모듈과 검증 도구를 불러온다.
require("../../scripts/register-project-typescript.cjs");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
const { getG2bDatabase, closeG2bDatabase } = require("../../src/server/g2b/repository");
const { runAttachmentWorker } = require("../../src/features/download-g2b-attachment/server/attachment-worker");
const { openAttachmentQueue } = require("../../src/server/g2b/repository/attachment-queue");
const { registerAutomaticAttachments } = require("../../src/server/g2b/repository/attachment-auto-registration");
const { readAttachmentHtmlOriginal } = require("../../src/server/g2b/repository/attachment-results");
const { readAttachmentExtractionSettings, writeAttachmentExtractionSettings } = require("../../src/server/g2b/repository/attachment-extraction-settings");
const { selectAttachmentRegistrationCandidates } = require("../../src/features/download-g2b-attachment/server/attachment-catalog");
const { renderAttachmentHtmlPreview } = require("../../src/features/download-g2b-attachment/server/attachment-html-preview");

// 테스트용 PostgreSQL이 제공된 경우에만 격리한 데이터베이스를 생성한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 기존 해시 작업의 승격, 원본 바이트 저장 및 다른 파일에서의 결과 재사용을 검증한다.
 * @param t 격리 DB와 풀을 닫을 테스트 컨텍스트.
 */
async function verifyOriginalStorage(t) {
  // 프로젝트 마이그레이션 전체를 실행한 격리 DB로 첨부를 저장한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 실제 워커와 테스트 조회가 이 격리 DB를 공유하게 한다.
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  const db = getG2bDatabase();
  const queue = openAttachmentQueue(db);
  try {
    // 초기 상태에 HTML이 없으며 대문자 HTM도 설정 후보가 되는지 확인한다.
    const settings = await readAttachmentExtractionSettings(db);
    assert.equal(settings.fileFormats.includes("html"), false);
    const file = { id: "html-1", filename: "공고.HTM", documentKind: settings.documentKinds[0],
      owner: { section: "notices", number: "LOCAL", revision: "000" }, source: "notice", group: "1", seq: "1",
      download: { kind: "direct", href: "https://www.g2b.go.kr/html-fixture" } };
    const candidates = selectAttachmentRegistrationCandidates([file], true);
    assert.equal(candidates[0]?.format, "html");
    // HTML을 선택하기 전에는 자동 등록하지 않고 수동 요청은 해시 확인만 접수한다.
    await registerAutomaticAttachments(db, candidates);
    assert.equal(await queue.status(file.id), undefined);
    assert.equal((await queue.enqueue(file, true)).job.mode, "hash_only");
    const hashOnly = await queue.claim();
    // HTML을 추가하고 기존 해시 확인이 실행 중일 때 보관 모드로 승격한다.
    await writeAttachmentExtractionSettings(db, { ...settings, fileFormats: [...settings.fileFormats, "html"] });
    await registerAutomaticAttachments(db, candidates);
    assert.equal((await queue.status(file.id)).mode, "store_original");
    assert.equal((await queue.status(file.id)).status, "running");
    assert.equal(await queue.finish(hashOnly, { hash: "previous-hash" }), true);
    assert.equal((await queue.status(file.id)).status, "pending");
    // CP949 바이트로 작성된 원본을 저장하고 동일 바이트를 다시 확인한다.
    const body = Buffer.concat([Buffer.from("<p>"), Buffer.from([0xb0, 0xa1]), Buffer.from("</p>")]);
    const hash = createHash("sha256").update(body).digest("hex");
    // 실제 외부 서비스 대신 바이트가 고정된 응답으로 워커의 다운로드 경로를 검증한다.
    const download = t.mock.method(globalThis, "fetch",
      /**
       * 격리 테스트에서 확보한 주소에만 HTML 바이트를 반환한다.
       * @param input 워커가 다운로드하려는 주소.
       * @returns 응답에 고정된 원본 바이트와 문자 인코딩.
       */
      function respond(input) {
        // 등록된 다운로드 주소가 그대로 사용되는지 확인한다.
        assert.equal(String(input), file.download.href);
        // 리스트의 확장자와 응답 헤더에 따라 원본 저장을 실행하게 한다.
        return new Response(body, { headers: { "Content-Type": "text/html; charset=euc-kr" } });
      });
    // 큐를 한 번 실행해 원본을 내려받고 완료 트랜잭션을 확정한다.
    await runAttachmentWorker(AbortSignal.timeout(8000), { once: true });
    const saved = await queue.status(file.id);
    assert.equal(saved.format, "html");
    assert.equal(saved.hash, hash);
    assert.deepEqual(await readAttachmentHtmlOriginal(db, Number(saved.resultId)), { body, charset: "euc-kr" });
    // 같은 바이트를 가진 다른 HTML 첨부가 별도 보관 없이 이전 결과 ID를 공유한다.
    const copy = { ...file, id: "html-2", filename: "공고.html", seq: "2" };
    await registerAutomaticAttachments(db, selectAttachmentRegistrationCandidates([copy], true));
    // 두 번째 실행은 다운로드한 바이트의 해시로 같은 결과 ID를 찾아야 한다.
    await runAttachmentWorker(AbortSignal.timeout(8000), { once: true });
    assert.equal((await queue.status(copy.id)).resultId, saved.resultId);
    assert.equal(download.mock.callCount(), 2);
    // 저장소에는 원본이 한 건만 남아야 한다.
    assert.equal((await db.prepare("SELECT 1 FROM g2b_attachment_html_originals").all()).length, 1);
  } finally {
    // 검증에 사용한 연결을 닫아 테스트 컨텍스트가 격리 DB를 정리할 수 있게 한다.
    await closeG2bDatabase();
    // 테스트 시작 전 DB 연결 설정을 복구한다.
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
}

/** 한글, 내부 CSS, 내장 이미지를 보존하고 활성 문서 요소와 외부 이미지 주소를 제거하는지 확인한다. */
function verifyPreview() {
  // 레거시 한글 인코딩과 내부 서식에 외부 리소스 태그가 섞인 문서를 준비한다.
  const embeddedImage = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const body = Buffer.concat([
    Buffer.from('<meta charset="euc-kr"><style>#cell { color: red }</style><link rel="stylesheet" href="/external.css">'
      + '<table><tr><td id="cell" class="title" colspan="2" style="font-weight:bold" onclick="noop()">'),
    Buffer.from([0xb0, 0xa1]),
    Buffer.from(`</td></tr></table><img src="${embeddedImage}" alt="embedded"><img src="/external.png">
      <a href="https://example.test/">link</a><img src="https://example.test/a"><img src="data:text/html,invalid"><script>noop()</script>`),
  ]);
  // 스타일 태그와 선택자, 인라인 스타일, 데이터 이미지는 격리 프레임에서 사용할 수 있어야 한다.
  const preview = renderAttachmentHtmlPreview(body);
  assert.match(preview, /<style>#cell \{ color: red \}<\/style>/);
  assert.match(preview, /<td id="cell" class="title" colspan="2" style="font-weight:bold">가<\/td>/);
  assert.ok(preview.includes(`<img src="${embeddedImage}" alt="embedded"`));
  // 네트워크 연결 태그와 스크립트, 이벤트 속성은 결과 본문에 포함되지 않아야 한다.
  assert.doesNotMatch(preview, /external\.|example\.test|onclick|script|noop|data:text/);
}

// 실제 원본 저장과 인코딩·표시 정책을 각각 실행한다.
test("PostgreSQL은 HTML 작업을 승격하고 원본을 그대로 저장해 재사용한다", { skip: !testUrl }, verifyOriginalStorage);
test("HTML 미리보기는 내부 CSS와 내장 이미지를 보존하고 스크립트와 외부 리소스 태그를 제거한다", verifyPreview);

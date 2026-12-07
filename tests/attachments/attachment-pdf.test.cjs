require('../../scripts/register-project-typescript.cjs');
require("../helpers/mock-business-session.cjs").mockBusinessSession();
const test = require('node:test');
const assert = require('node:assert/strict');
const { writeFile, readFile, readdir, mkdtemp, unlink, rmdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { runExtractionProcess, temporaryAttachmentPath, removeTemporaryAttachment } =
  require('../../src/features/download-g2b-attachment/server/extraction-process');
const { findAttachmentExtractor } = require("../../src/shared/model/g2b/attachment-extraction");
const { hashAttachmentBody, runAttachmentWorker } = require('../../src/features/download-g2b-attachment/server/attachment-worker');

/**
 * ToUnicode 폰트와 페이지별 콘텐츠 스트림으로 실제 추출에 쓸 PDF를 생성한다.
 * @param {{stream: string, secondStream?: string}} options 첫 페이지와 선택적인 두 번째 페이지의 본문 명령.
 * @returns {Buffer} Kordoc에 전달할 PDF 원본.
 */
function fixture({ stream, secondStream }) {
  // 두 번째 콘텐츠가 있을 때만 페이지를 추가한다.
  const pageCount = secondStream === undefined ? 1 : 2;
  // 글리프 A와 B를 한글로 변환하는 폰트 매핑과 페이지 트리를 작성한다.
  const unicode = '1 begincodespacerange\n<00> <FF>\nendcodespacerange\n2 beginbfchar\n<41> <D55C>\n<42> <AE00>\nendbfchar';
  const pages = Array.from({ length: pageCount }, (_, index) => index ? '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /Contents 8 0 R >>'
    : '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>');
  const kids = pages.map((_, index) => `${index + 6} 0 R`).join(' ');
  // 문서, 페이지 트리, 공통 폰트와 첫 페이지 콘텐츠를 참조 순서대로 배치한다.
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} /MediaBox [0 0 600 800] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 4 0 R >>',
    `<< /Length ${unicode.length} >>\nstream\n${unicode}\nendstream`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ...pages,
  ];
  // 두 번째 페이지의 별도 본문을 페이지 객체 뒤에 배치한다.
  if (secondStream !== undefined) objects.push(`<< /Length ${secondStream.length} >>\nstream\n${secondStream}\nendstream`);
  // 교차 참조표에 넣을 ASCII 객체 바이트 위치를 기록한다.
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  // 교차 참조표와 트레일러를 붙여 파서가 읽는 바이트를 반환한다.
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

// 실제 등록 경로로 두 페이지를 추출하여 본문 순서와 원본 바이트를 확인한다.
test('Kordoc PDF는 페이지 순서와 한글을 보존한다', async () => {
  // OCR 없이 처리할 수 있도록 각 페이지에 서로 다른 충분한 텍스트를 넣는다.
  const bytes = fixture({
    stream: 'BT /F1 10 Tf 20 700 Td <' + '4142'.repeat(24) + '> Tj ET',
    secondStream: 'BT /F1 18 Tf 180 400 Td <' + '4241'.repeat(36) + '> Tj ET',
  });
  // 등록된 Kordoc 추출기에 다운로드 원본을 그대로 전달한다.
  const extractor = findAttachmentExtractor('test.pdf');
  const path = temporaryAttachmentPath();
  const signal = new AbortController().signal;
  try {
    // 다운로드한 바이트의 해시와 파일 내용을 확인한다.
    const hash = await hashAttachmentBody(new Response(bytes).body, signal, bytes.length, { path, extractor });
    assert.deepEqual(await readFile(path), bytes);
    assert.match(hash, /^[a-f0-9]{64}$/);
    // 등록된 추출기 자식 프로세스에서 구조화 문서를 얻는다.
    const { document } = await runExtractionProcess(extractor, path, signal);
    // 구조화 결과에 페이지 번호와 해당 본문이 같은 순서로 있어야 한다.
    assert.deepEqual(document.units.map((unit) => unit.location.number), [1, 2]);
    assert.match(document.units[0].blocks[0]?.text ?? '', /한글/, JSON.stringify(document));
    assert.match(document.units[1].blocks[0]?.text ?? '', /^글한/, JSON.stringify(document));
  } finally {
    // 단언이 실패해도 다운로드 원본을 정리한다.
    await removeTemporaryAttachment(path);
  }
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

// 실행기의 크기 제한과 취소가 현재 PDF 등록 설정으로도 동작하는지 확인한다.
test('첨부 실행기는 50 MiB 초과 파일과 취소를 처리한다', async () => {
  // 등록된 추출기로 임시 원본의 제한 초과와 실행 취소를 확인한다.
  const extractor = findAttachmentExtractor('test.pdf');
  const path = temporaryAttachmentPath();
  const abort = new AbortController();
  try {
    await assert.rejects(hashAttachmentBody(new Response(new Uint8Array(extractor.maxBytes + 1)).body,
      abort.signal, undefined, { path, extractor }), /50 MiB/);
    // 제한 이내의 원본으로 바꾼 뒤 추출 완료 전에 취소한다.
    await writeFile(path, '%PDF-1.4');
    const extraction = runExtractionProcess(extractor, path, abort.signal);
    abort.abort();
    await assert.rejects(extraction, /abort/i);
  } finally {
    // 두 경로 모두 임시 원본을 제거한다.
    await removeTemporaryAttachment(path);
  }
});

test('일회 워커가 수동 호출 실패를 복구하고 선점 기한 이후 남은 PDF를 다음 실행에 넘긴다', async (t) => {
  const { getG2bDatabase, closeG2bDatabase } = require('../../src/server/g2b/repository');
  const { migrateG2bDatabase } = require('../../src/server/g2b/repository/migrations');
  // 기본 회귀 테스트는 메모리 SQLite를 사용하고, 명시한 루프백 DB에서는 실제 PostgreSQL 경로를 실행한다.
  const localUrl = process.env.G2B_ATTACHMENT_POSTGRES_TEST_URL;
  if (localUrl) {
    // 테스트 데이터를 넣기 전에 원격 주소 및 접속 옵션을 거부한다.
    const url = new URL(localUrl);
    assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
    assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname) && !url.search);
    process.env.DATABASE_URL = localUrl;
  } else {
    // 기본 실행에서 앱의 기존 연결 설정을 읽지 않도록 테스트 연결을 주입한다.
    require('../helpers/use-sqlite-repository.cjs').useSqliteRepository();
  }
  // 통합 미리보기 요청에 전용 서명 키를 제공한다.
  process.env.ATTACHMENT_PREVIEW_SIGNING_SECRET = 'pdf-preview-test';
  const db = getG2bDatabase();
  const stop = new AbortController();
  const originalFetch = global.fetch;
  const bytes = fixture({ stream: `BT /F1 10 Tf 20 700 Td <${'4142'.repeat(24)}> Tj ET` });
  try {
    // PostgreSQL은 마이그레이션을 적용한 전용 빈 DB를 제공해야 한다.
    if (localUrl) {
      const existing = await db.prepare('SELECT COUNT(*) AS count FROM notices').get();
      assert.equal(Number(existing.count), 0);
    } else {
      // 메모리 SQLite의 테이블은 각 실행에서 초기화한다.
      await migrateG2bDatabase(db.client);
    }
    const { requestAttachment } = require('../../src/_pages/admin/g2b/ui/attachment-request');
    const { listAttachmentJobs } = require('../../src/features/download-g2b-attachment/server/attachment-catalog');
    const { openAttachmentQueue } = require('../../src/server/g2b/repository/attachment-queue');
    const queue = openAttachmentQueue(db);
    const empty = performance.now();
    await runAttachmentWorker(stop.signal, { once: true });
    assert.ok(performance.now() - empty < 4500, '빈 큐의 일회 실행은 유휴 대기하지 않는다');
    const group = '18ea67ca-9f82-4e49-843a-eb199eea1e92';
    for (const number of ['R26BK01830377', 'R26BK01830378']) {
      const notice = {
        payload: { dmItemMap: { bidPbancNo: number, bidPbancOrd: '000', prcmBsneSeCd: '03', untyAtchFileNo: group } },
        documents: { attachments: { dlUntyAtchFileL: [{
          untyAtchFileNo: group, atchFileSqno: 1, orgnlAtchFileNm: 'test.pdf', scrnIndtYn: 'Y', fileSz: bytes.length,
          atchFileKndCd: '첨020297',
        }, ...(number === 'R26BK01830377' ? [
          // 문서 종류 또는 형식만 일치하는 파일과 미분류·미지원·PDF 대체 후보를 추가한다.
          { atchFileSqno: 2, orgnlAtchFileNm: '규격서.pdf', atchFileKndCd: '첨020033' },
          { atchFileSqno: 3, orgnlAtchFileNm: '별도.docx', atchFileKndCd: '첨020297' },
          { atchFileSqno: 4, orgnlAtchFileNm: '미분류.pdf' },
          { atchFileSqno: 5, orgnlAtchFileNm: '공고.zip', atchFileKndCd: '첨020297' },
          { atchFileSqno: 6, orgnlAtchFileNm: '규격서.HWP', atchFileKndCd: '첨020297' },
        ].map((row) => ({ untyAtchFileNo: group, scrnIndtYn: 'Y', ...row })) : [])] } },
      };
      await db.prepare("INSERT INTO notices(number,revision,collected_at,data,query_data) VALUES (?,'000','test',?,'{}')")
        .run(number, JSON.stringify(notice));
      await db.prepare("INSERT INTO g2b_notice_jobs(number,revision,input,force,status) VALUES (?,'000','{}',0,'pending')")
        .run(number);
    }
    // 공고서와 PDF·HWP만 허용해 두 조건과 기존의 PDF 우선 규칙을 함께 검증한다.
    const { writeAttachmentExtractionSettings } = require('../../src/server/g2b/repository/attachment-extraction-settings');
    await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: ['첨020297'], fileFormats: ['pdf', 'hwp'] });
    const owner = { section: 'notices', number: 'R26BK01830378', revision: '000' };
    const { buildAttachmentRegistrationCandidates } = require('../../src/features/download-g2b-attachment/server/attachment-catalog');
    const { registerAutomaticAttachments } = require('../../src/server/g2b/repository/attachment-auto-registration');
    /**
     * PostgreSQL은 저장된 픽스처 원본에서 후보를 구성해 직접 등록한다.
     * @param {string} number 자동 등록을 시험할 공고 번호.
     */
    async function registerFixture(number) {
      const row = await db.prepare("SELECT data FROM notices WHERE number = ? AND revision = '000'").get(number);
      const record = { ...JSON.parse(row.data), number, revision: '000' };
      const candidates = buildAttachmentRegistrationCandidates({ section: 'notices', record });
      await db.transaction(() => registerAutomaticAttachments(db, candidates));
    }
    // SQLite는 완료 트리거를 통해 등록하고 PostgreSQL은 직접 등록 경로를 실행한다.
    await db.prepare("UPDATE g2b_notice_jobs SET status = 'succeeded'").run();
    if (localUrl) {
      await registerFixture('R26BK01830377');
      await registerFixture(owner.number);
    }
    const [manualFile] = await listAttachmentJobs(owner);
    process.env.ATTACHMENT_WORKER_MODE = 'github-actions';
    process.env.ATTACHMENT_MANUAL_TOKEN = 'test-admin';
    process.env.NOTICE_GITHUB_REPOSITORY = 'example/project';
    process.env.NOTICE_GITHUB_REF = 'main';
    process.env.NOTICE_GITHUB_TOKEN = 'test-actions-token';
    const form = new FormData();
    form.set('token', 'test-admin');
    let dispatches = 0;
    global.fetch = async (url, request) => {
      assert.match(String(url), /\/attachment-processing\.yml\/dispatches$/);
      assert.equal(request.method, 'POST');
      assert.equal(Number((await queue.status(manualFile.id)).priority), 1);
      dispatches++;
      return new Response(null, { status: 503 });
    };
    const responses = await Promise.all(Array.from({ length: 3 }, () => requestAttachment(owner, manualFile.id, '', form)));
    assert.deepEqual(responses, ['수동 처리 대기', '수동 처리 대기', '수동 처리 대기']);
    assert.equal(dispatches, 1);
    let now = 0;
    const clock = t.mock.method(performance, 'now', () => now);
    global.fetch = async (url) => {
      assert.match(String(url), /R26BK01830378/);
      now = 300_001;
      return new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } });
    };
    // 실제 파서를 실행하면서 워커가 자식을 생성하고 종료했는지 기록한다.
    const parserFork = t.mock.method(require('node:child_process'), 'fork');
    await runAttachmentWorker(stop.signal, { once: true });
    assert.equal(parserFork.mock.callCount(), 1);
    // 일회 워커가 반환된 시점에는 파서가 닫혀 임시 원본을 계속 참조하지 않는다.
    const parserPid = parserFork.mock.calls[0].result.pid;
    assert.throws(() => process.kill(parserPid, 0), { code: 'ESRCH' });
    clock.mock.restore();
    assert.equal((await queue.status(manualFile.id)).status, 'succeeded');
    assert.equal(Number((await db.prepare("SELECT COUNT(*) AS count FROM g2b_attachment_jobs WHERE status = 'pending'").get()).count), 1);
    // 기존 대기 작업은 계속 실행하되, 다음 자동 이벤트는 비활성 설정으로 빈 목록을 등록한다.
    await writeAttachmentExtractionSettings(db, { enabled: false, documentKinds: ['첨020297'], fileFormats: ['pdf', 'hwp'] });
    if (localUrl) await registerFixture(owner.number);
    else await db.prepare("INSERT INTO g2b_attachment_events(section,number,revision,completion_id) VALUES ('notices',?,'000',1)")
      .run(owner.number);
    global.fetch = async (url) => {
      assert.match(String(url), /R26BK01830377/);
      return new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } });
    };
    await runAttachmentWorker(stop.signal, { once: true });
    // 동일 해시와 버전으로 저장된 문서를 재사용하면 새 파서를 시작하지 않는다.
    assert.equal(parserFork.mock.callCount(), 1);
    parserFork.mock.restore();
    // 제외 파일을 받거나 해시만 남긴 작업이 없고 이벤트는 정상 소비됐다.
    assert.equal(Number((await db.prepare("SELECT COUNT(*) AS count FROM g2b_attachment_jobs").get()).count), 2);
    if (!localUrl) assert.equal(Number((await db.prepare("SELECT COUNT(*) AS count FROM g2b_attachment_events").get()).count), 0);
    assert.equal(await requestAttachment(owner, manualFile.id, '', form), '추출 완료');
    assert.equal(dispatches, 1);
    const jobs = await db.prepare("SELECT status, hash, result_id FROM g2b_attachment_jobs WHERE status = 'succeeded'").all();
    assert.equal(jobs.length, 2);
    assert.ok(jobs[0].result_id);
    assert.equal(jobs[0].result_id, jobs[1].result_id);
    assert.equal(jobs[0].hash, jobs[1].hash);
    assert.equal(Number((await db.prepare('SELECT COUNT(*) AS count FROM g2b_attachment_results').get()).count), 1);
    const { readAttachmentResultUnit } = require('../../src/server/g2b/repository/attachment-results');
    const stored = await readAttachmentResultUnit(db, jobs[0].result_id, 1);
    assert.equal(stored.document.schemaVersion, 1);
    assert.match(stored.document.blocks[0].text, /한글/);
    const { signAttachmentResult } = require('../../src/features/download-g2b-attachment/server/attachment-preview-access');
    const { GET } = require('../../app/api/g2b/attachment-results/[resultId]/pages/[page]/route');
    // PostgreSQL bigint과 SQLite 정수에서 같은 숫자 ID로 미리보기를 요청한다.
    const resultId = Number(jobs[0].result_id);
    /**
     * 실제 미리보기 핸들러를 호출해 저장된 결과의 접근 제어와 응답을 확인한다.
     * @param {number} target 서명을 적용할 추출 결과 ID.
     * @param {string} page 요청할 단위 번호.
     * @param {string} [signature] 접근 제어를 검사할 때 전달할 서명.
     * @returns {Promise<Response>} 미리보기 응답.
     */
    const requestPreview = (target, page, signature) => {
      // 지정한 결과와 단위로 서명 유무를 반영한 요청을 보낸다.
      return GET(new Request('http://localhost', {
        headers: signature ? { 'X-Attachment-Pdf-Signature': signature } : undefined,
      }), { params: Promise.resolve({ resultId: String(target), page }) });
    };
    // 잘못된 경로, 누락·불일치 서명, 미저장 단위의 HTTP 상태를 확인한다.
    const signature = signAttachmentResult(resultId);
    assert.equal((await requestPreview(resultId, '0')).status, 400);
    assert.equal((await requestPreview(resultId, '1')).status, 403);
    assert.equal((await requestPreview(resultId + 1, '1', signature)).status, 403);
    assert.equal((await requestPreview(resultId, '999', signature)).status, 404);
    // 키가 없거나 발급 키가 변경되어도 미리보기 접근을 허용하지 않는다.
    const signingSecret = process.env.ATTACHMENT_PREVIEW_SIGNING_SECRET;
    try {
      delete process.env.ATTACHMENT_PREVIEW_SIGNING_SECRET;
      assert.equal(signAttachmentResult(resultId), undefined);
      assert.equal((await requestPreview(resultId, '1', signature)).status, 403);
      process.env.ATTACHMENT_PREVIEW_SIGNING_SECRET = 'rotated-preview-test-key';
      assert.equal((await requestPreview(resultId, '1', signature)).status, 403);
    } finally {
      // 뒤따르는 정상 조회와 DOCX 미리보기에는 테스트 서명 키를 복원한다.
      process.env.ATTACHMENT_PREVIEW_SIGNING_SECRET = signingSecret;
    }
    // 정상 서명은 저장한 구조화 본문을 캐시 없이 반환해야 한다.
    const response = await requestPreview(resultId, '1', signature);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { pageNumber: 1, document: stored.document });

    await t.test('일반 문서 추출기는 자동·수동 큐와 미리보기를 공유한다', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'attachment-extractor-test-'));
      const entrypoint = join(directory, 'extract.cjs');
      try {
        // 등록 추출기와 같은 IPC 형태로 문단 한 개와 빈 단위를 반환한다.
        await writeFile(entrypoint, "const text = require('node:fs').readFileSync(process.argv[2], 'utf8');\n" +
          "process.send({ result: { document: { schemaVersion: 1, units: [{ blocks: [{ id: '1', kind: 'paragraph', text }] }, { blocks: [] }] } } }, () => process.disconnect());\n");
        // 등록된 DOCX에 테스트 추출기를 연결해 파일 형식 필터와 공통 처리 흐름을 확인한다.
        // 이 테스트 진입점은 경로 인자를 받는 기존 단건 프로토콜만 지원한다.
        const extractor = { ...findAttachmentExtractor('test.docx'), version: 'v1', entrypoint, reuseProcess: false };
        const resolveExtractor = (filename) => /\.docx$/i.test(filename) ? extractor : undefined;
        const testQueue = openAttachmentQueue(db, undefined, resolveExtractor);
        const text = 'test document';
        const numbers = ['R26BK01830379', 'R26BK01830380'];
        for (const number of numbers) {
          const notice = {
            payload: { dmItemMap: { bidPbancNo: number, bidPbancOrd: '000', prcmBsneSeCd: '03', untyAtchFileNo: group } },
            documents: { attachments: { dlUntyAtchFileL: [{
              untyAtchFileNo: group, atchFileSqno: 1, orgnlAtchFileNm: 'test.DOCX', scrnIndtYn: 'Y', fileSz: Buffer.byteLength(text),
              atchFileKndCd: number === numbers[0] ? '첨020297' : undefined,
            }] } },
          };
          await db.prepare("INSERT INTO notices(number,revision,collected_at,data,query_data) VALUES (?,'000','test',?,'{}')")
            .run(number, JSON.stringify(notice));
        }
        // 빈 목록으로 한 이벤트를 소비한 뒤 DOCX를 선택한 다음 이벤트만 접수한다.
        await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: [], fileFormats: ['docx'] });
        if (localUrl) await registerFixture(numbers[0]);
        else await db.prepare("INSERT INTO g2b_attachment_events(section,number,revision,completion_id) VALUES ('notices',?,'000',1)")
          .run(numbers[0]);
        global.fetch = async () => assert.fail('빈 선택의 파일을 다운로드했다');
        await runAttachmentWorker(stop.signal, { once: true, resolveExtractor });
        const [autoFile] = await listAttachmentJobs({ ...owner, number: numbers[0] });
        assert.ok(!(await testQueue.status(autoFile.id)));
        await writeAttachmentExtractionSettings(db, { enabled: true, documentKinds: ['첨020297'], fileFormats: ['docx'] });
        if (localUrl) await registerFixture(numbers[0]);
        else await db.prepare("INSERT INTO g2b_attachment_events(section,number,revision,completion_id) VALUES ('notices',?,'000',2)")
          .run(numbers[0]);
        const manualOwner = { ...owner, number: numbers[1] };
        const [testFile] = await listAttachmentJobs(manualOwner);
        assert.equal((await testQueue.enqueue(testFile, true)).job.mode, 'extract');
        global.fetch = async () => new Response(text);
        await runAttachmentWorker(stop.signal, { once: true, resolveExtractor });
        const manual = await testQueue.status(testFile.id);
        const automatic = await testQueue.status(autoFile.id);
        assert.equal(manual.status, 'succeeded');
        assert.equal(automatic.status, 'succeeded');
        assert.equal(automatic.resultId, manual.resultId);
        const { loadAttachmentPreviewLookup } = require('../../src/_pages/admin/g2b/ui/attachment-preview-data');
        const lookup = await loadAttachmentPreviewLookup(manualOwner);
        const preview = lookup(testFile.source, testFile.group, testFile.seq);
        assert.equal(preview.format, 'docx');
        assert.equal(preview.unitCount, 2);
        const { GET } = require('../../app/api/g2b/attachment-results/[resultId]/pages/[page]/route');
        const response = await GET(new Request('http://localhost', {
          headers: { 'X-Attachment-Pdf-Signature': preview.signature },
        }), { params: Promise.resolve({ resultId: String(preview.resultId), page: '1' }) });
        assert.equal(response.status, 200);
        // 일반 문서도 PDF와 같은 단위 응답으로 표시할 수 있어야 한다.
        assert.deepEqual(await response.json(), { pageNumber: 1,
          document: { schemaVersion: 1, blocks: [{ id: '1', kind: 'paragraph', text }] } });
      } finally {
        await unlink(entrypoint).catch((error) => { if (error.code !== 'ENOENT') throw error; });
        await rmdir(directory);
      }
    });
  } finally {
    stop.abort();
    global.fetch = originalFetch;
    // 선택한 DB 연결을 종료하고 테스트 프로세스가 종료될 수 있게 한다.
    if (localUrl) {
      await closeG2bDatabase();
    } else {
      db.client.close();
    }
  }
  assert.ok(!(await readdir(tmpdir())).some((name) => name.startsWith(`g2b-attachment-source-${process.pid}-`)));
});

const assert = require('node:assert/strict');
const { after, beforeEach, mock, test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { registerHooks, Module } = require('node:module');
const { transformSync } = require('next/dist/build/swc');

// 앱과 같은 SWC로 TypeScript와 JSX를 불러오고 테스트 프로세스에서만 별칭을 해석한다.
for (const extension of ['.ts', '.tsx']) {
  Module._extensions[extension] = (module, filename) => {
    const { code } = transformSync(readFileSync(filename, 'utf8'), {
      filename,
      jsc: { parser: { syntax: 'typescript', tsx: extension === '.tsx' }, transform: { react: { runtime: 'automatic' } } },
      module: { type: 'commonjs' },
    });
    module._compile(code, filename);
  };
}
async function renderMarkup(element) {
  const { renderToReadableStream } = require('react-dom/server');
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}

const aliasHook = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('@/') ? join(__dirname, '../src', specifier.slice(2)) : specifier, context);
  },
});
// Next.js 요청 컨텍스트 없이 기존 업무 및 화면 동작을 검증한다.
require("./mock-business-session.cjs").mockBusinessSession();

// 관심 기능이 상세 화면에서 직접 사용하는 사용자 확인 모듈의 캐시 키를 찾는다.
const currentUserFilename = require.resolve('../src/server/auth/current-user.ts');

/**
 * Next.js 요청 없이 상세 화면을 렌더링할 때 현재 사용자 상태를 제공한다.
 * @returns 요청 세션이 없는 상태로 완료되는 Promise. 관심 상태 DB 조회를 건너뛴다.
 */
async function verifyCurrentUserWithoutRequest() {
  // 상세 테스트는 수집 결과와 링크를 검증하므로 사용자별 관심 상태는 조회하지 않는다.
  return { status: 'unauthenticated' };
}

// 상세 UI를 불러오기 전에 사용자 확인 모듈을 대체해 실제 세션 로딩을 막는다.
require.cache[currentUserFilename] = {
  id: currentUserFilename,
  filename: currentUserFilename,
  loaded: true,
  exports: { verifyCurrentUser: verifyCurrentUserWithoutRequest },
};

const { createClient } = require('@libsql/client');
const { G2bDatabase } = require('../src/server/g2b/repository/database');
const { migrateG2bDatabase } = require('../src/server/g2b/repository/migrations');
async function testDatabase() {
  const client = createClient({ url: ':memory:' });
  await migrateG2bDatabase(client);
  return new G2bDatabase(client);
}
const { G2bMaintenanceError, assertNotMaintenance, findMaintenance, maintenanceResponse } = require('../src/shared/api/g2b/g2b-maintenance');
const { collectContractRequest, collectOrderPlan, collectPriorSpec } = require('../src/features/collect-g2b/server');
const { getG2bRepository } = require('../src/server/g2b/repository');
const { openCollectionAttempts } = require('../src/server/g2b/repository/collection-attempts');
const { noticeListHref, parseNoticeListQuery } = require('../src/entities/notice/model/notice-list-query');
const { orderPlanListHref, parseOrderPlanListQuery } = require('../src/entities/order-plan/model/order-plan-list-query');
const { parseContractRequestListQuery } = require('../src/entities/contract-request/model/contract-request-list-query');
const { parsePriorSpecListQuery } = require('../src/entities/prior-spec/model/prior-spec-list-query');
const { parseOpeningResultListQuery } = require('../src/entities/opening-result/model/opening-result-list-query');
const { parseContractListQuery } = require('../src/entities/contract/model/contract-list-query');
const { POST: postNotice } = require('../app/api/notices/route');
const { POST: postOpeningResults } = require('../app/api/opening-results/[number]/[revision]/route');
const { GET: getOrderPlanAttachment } = require('../app/api/order-plans/[number]/attachments/[seq]/route');
const { collectNotice } = require('../src/features/collect-g2b/api/notices');
const { getNoticeDisplay, getNoticeAttachmentFiles } = require('../src/entities/notice/model/notice-display');

test('관련공고는 상세 응답의 번호와 차수를 원본 순서로 연관정보에 표시한다', async () => {
  const display = (relaPbancNo) => getNoticeDisplay({ dmItemMap: { relaPbancNo } }, undefined, () => undefined)
    .find(({ title }) => title === '연관정보');

  assert.deepEqual(display('R26BK01815045-001,R26BK01815045-000').relatedNotices, [
    { number: 'R26BK01815045', revision: '001' },
    { number: 'R26BK01815045', revision: '000' },
  ]);
  assert.deepEqual(display('R26BK01795517-000').relatedNotices, [
    { number: 'R26BK01795517', revision: '000' },
  ]);
  assert.equal(display(' , , '), undefined);
  assert.equal(display(undefined), undefined);
});

test('사용자 상세의 목록 복귀 주소는 같은 업무의 홈 조회 조건만 허용한다', async () => {
  const { userDetailPath, userListReturnHref } = require('../src/_pages/g2b/config/routes');
  assert.equal(userDetailPath('order-plans', { number: 'PLAN-1', revision: '' }), '/g2b/order-plans/PLAN-1');
  assert.equal(userDetailPath('opening-results', { number: 'R26BK00001', revision: '000' }), '/g2b/opening-results/R26BK00001/000');
  const from = '/?section=notices&q=test&region=A&region=B&sort=title-asc&page=2';
  assert.equal(userListReturnHref('notices', from), from);
  for (const invalid of [undefined, [from], '//example.com/?section=notices', '/admin?section=notices',
    '/?section=contracts', '/?section=notices&section=contracts']) {
    assert.equal(userListReturnHref('notices', invalid), '/?section=notices');
  }
});

// 실제 점검 응답의 제목과 중단 문구를 재현해 HTTP 200에서도 판별하는지 확인한다.
const interruption = '현재 웹서비스가 중단되고 있음을 알려드립니다.';
const maintenanceHtml = `<html><title>시스템 점검 안내</title><h2>시스템점검안내</h2><p>${interruption}</p></html>`;
const maintenancePage = () => new Response(maintenanceHtml);
const success = (data = {}) => Response.json({ ErrorCode: 0, ...data });
const session = () => new Response('<html>정상</html>', { headers: { 'Set-Cookie': 'SESSION=test; Path=/' } });
const group = '00000000-0000-0000-0000-000000000001';
const collectedAt = '2026-11-01T00:00:00.000Z';
const key = { number: 'R26BK00000001', revision: '000' };
// 저장소가 작업 디렉터리를 기준으로 DB를 열므로 테스트는 임시 디렉터리로 격리한다.
// 기존 회귀 사례는 격리 SQLite 연결로 실행한다.

require('./use-sqlite-repository.cjs').useSqliteRepository();
const { getG2bDatabase } = require('../src/server/g2b/repository');
const db = getG2bDatabase();
const repository = getG2bRepository();
const { executeNoticeJob } = require('../src/features/collect-g2b/server');
const queue = repository.noticeQueue;

beforeEach(async () => {
  await migrateG2bDatabase(db.client);
  await db.client.executeMultiple('DELETE FROM g2b_notice_walk_visits; DELETE FROM g2b_notice_runs; DELETE FROM g2b_notice_walks; DELETE FROM g2b_notice_jobs; UPDATE g2b_notice_queue SET manual = 0, maintenance = 0');
});

async function drainNoticeJobs() {
  for (let job; (job = await queue.claim(Date.now())); ) {
    await queue.finish(job.id, await executeNoticeJob(job), Date.now());
  }
}

async function acceptedJob(response) {
  assert.equal(response.status, 202);
  const { jobId } = await response.json();
  await drainNoticeJobs();
  return await queue.get(jobId);
}

async function submitNotice(request) {
  return acceptedJob(await postNotice(request));
}

async function collectSingleNotice(input, allowPartial = false) {
  const [id] = await queue.enqueue([input], true);
  const job = await queue.claim(Date.now());
  assert.equal(job.id, id);
  const outcome = await executeNoticeJob(job);
  await queue.finish(id, outcome, Date.now());
  if (!allowPartial && outcome.kind !== 'success') throw new Error(outcome.error);
}
after(() => {
  aliasHook.deregister();
  db.client.close();
});

function mockFetch(t, respond, noticeList = () => []) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'https://www.g2b.go.kr');
    const path = new URL(url).pathname;
    if (path.endsWith('/selectBidPbacScrollTypeList.do')) return success({ result: noticeList(JSON.parse(options.body).dlBidPbancLstM) });

    return respond(path, options);
  });
}

test('통합공고는 목록에서 원본 차수를 복원해 기존 실패 이력의 저장 키로 재수집한다', async (t) => {
  const number = 'E012608144';
  const input = { number, revision: '000', methodCode: '' };
  const row = { bidPbancUntyNo: number, bidPbancUntyOrd: '00', untyBidPbancRegTyCd: '통050001', prcmBsneSeCd: '03' };
  let listed = [row];
  let detail = { ...row, bidPbancNm: '통합공고' };
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    assert.ok(path.endsWith('/selectUntyBidPbancDtlInfo.do'), path);
    const map = JSON.parse(options.body).dlUntyBidPbancM;
    assert.deepEqual([map.bidPbancUntyNo, map.bidPbancUntyOrd, map.prcmBsneSeCd], [number, '00', '03']);
    return success({ dlUntyBidPbancM: detail });
  }, ({ bidPbancNo, startIndex }) => bidPbancNo === number && startIndex === 1 ? listed : []);
  listed = [row, row];
  await assert.rejects(collectNotice(input, ''), /여러 개/);
  listed = [row];
  for (const invalid of [{}, { ...detail, bidPbancUntyOrd: '000' }]) {
    detail = invalid;
    await assert.rejects(collectNotice(input, ''), /상세 응답/);
  }
  detail = { ...row, bidPbancNm: '통합공고' };
  const history = repository.collectionAttempts;
  const id = await history.start({ section: 'notices', ...input });
  await history.finish(id, 'failed');
  const { POST: retry } = require('../app/api/g2b/collection-attempts/[id]/retry/route');
  const response = await retry(new Request('http://localhost', { method: 'POST' }), {
    params: Promise.resolve({ id: String(id) }),
  });
  assert.equal(response.status, 202);
  const job = await acceptedJob(response);
  assert.equal(job.status, 'succeeded');
  assert.deepEqual((await repository.find(input)).payload.dlUntyBidPbancM, detail);
  assert.equal(await repository.find({ number, revision: '00' }), null);
});

test('코드 99는 요청 번호와 일치하는 사전규격 상세만 저장한다', async (t) => {
  const number = 'TESTSPEC99';
  let detail = { bfSpecRegNo: number, bfSpecNm: '사전규격 테스트' };
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/selectBfSpec.do')) {
      return Response.json({ ErrorCode: '99', ErrorMsg: '정상적으로 조회되었습니다.', dlBfSpecM: detail });
    }
    assert.ok(path.endsWith('/selectOderPlan.do'));
    return Response.json({ ErrorCode: '99', dlOderPlanM: { oderPlanNo: number } });
  });

  await collectPriorSpec(number);
  const saved = await repository.findPriorSpec(number);
  assert.deepEqual(saved.payload.dlBfSpecM, detail);
  assert.equal(saved.payload.ErrorCode, '99');

  for (const invalidDetail of [undefined, { bfSpecRegNo: 'OTHER' }]) {
    detail = invalidDetail;
    await assert.rejects(collectPriorSpec(number, true));
    assert.deepEqual(await repository.findPriorSpec(number), saved);
  }
  await assert.rejects(collectOrderPlan(number));
  assert.equal(await repository.findOrderPlan(number), null);
});

test('사전규격 미수집 집계는 조회 불가 공고만 인덱스로 읽는다', async () => {
  const database = await testDatabase();
  const queries = [];
  const prepare = database.prepare.bind(database);
  database.prepare = (sql) => {
    if (sql.includes('unavailable_prior_spec_candidates') && sql.includes('COUNT(*) AS total')) queries.push(sql);
    return prepare(sql);
  };
  try {
    const attempts = openCollectionAttempts(database);
    await attempts.counts('prior-specs');
    assert.equal(queries.length, 1);
    const { rows } = await database.client.execute({
      sql: 'EXPLAIN QUERY PLAN ' + queries[0], args: ['prior-specs'],
    });
    const plan = rows.map(({ detail }) => detail).join('\n');
    assert.match(plan, /SCAN notices USING INDEX g2b_notice_prior_spec_unavailable/);
    assert.doesNotMatch(plan, /SCAN notices\s*(?:\n|$)/);
  } finally {
    database.client.close();
  }
});

test('사전규격 상세 조회 불가는 공고를 정상 저장하고 재수집 성공 시 링크를 복구한다', async (t) => {
  const noticeKey = { number: 'R26BK01828765', revision: '000' };
  const number = 'R26BD00000001';
  const detail = {
    bidPbancNo: noticeKey.number, bidPbancOrd: noticeKey.revision, bidPbancNm: '사전규격 조회 불가 공고',
    bfSpecRegNo: number,
  };
  const message = '조회하는데 에러가 발생하였습니다.';
  const unavailable = { number, status: 'unavailable' };
  let priorSpecResponse = () => Response.json({ ErrorCode: -1, ErrorMsg: message }, { status: 500 });
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/selectItemAnncMngV.do')) return success({ dmItemMap: detail });
    assert.ok(path.endsWith('/selectBfSpec.do'), path);
    return priorSpecResponse();
  });

  const recollectNotice = () => collectSingleNotice({ ...noticeKey, methodCode: '' });
  const { POST } = require('../app/api/prior-specs/[number]/route');
  const { POST: retry } = require('../app/api/g2b/collection-attempts/[id]/retry/route');
  const collectDirectly = () => POST(new Request('http://localhost'), { params: Promise.resolve({ number }) });
  const history = repository.collectionAttempts;
  const countsBefore = await history.counts('prior-specs');
  const listByNumber = (status, q = number) => history.priorSpecList.page(parsePriorSpecListQuery({
    field: 'number', q, status, page: '2',
  }, []));
  const { G2bDetailPage } = require('../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { createElement } = require('react');
  const href = new RegExp(`href="[^"]*prior-specs/${number}`);
  const renderDetails = async () => {
    const params = Promise.resolve(noticeKey);
    const pages = [
      await NoticeDetailPage({ params }),
      await G2bDetailPage({ section: 'notices', params, searchParams: Promise.resolve({}) }),
    ];
    return Promise.all(pages.map((page) => {
      const body = page.props.children.find((child) => child?.props?.notice);
      return renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    }));
  };

  await recollectNotice();
  const saved = await repository.find(noticeKey);
  assert.equal(saved.priorSpecStatus, 'unavailable');
  assert.deepEqual(saved.payload.dmItemMap, detail);
  assert.equal(await repository.findPriorSpec(number), null);
  assert.ok(!(await history.overview('prior-specs')).failures.some((row) => row.number === number));
  assert.deepEqual(await history.counts('prior-specs'), countsBefore);
  assert.deepEqual((await history.overview('prior-specs')).counts, countsBefore);
  for (const status of ['total', 'uncollected']) {
    const result = await listByNumber(status);
    assert.deepEqual(result.counts, { total: 0, collected: 0, uncollected: 0 });
    assert.deepEqual(result.rows, []);
  }
  for (const html of await renderDetails()) {
    assert.match(html, new RegExp(number));
    assert.ok(html.includes('나라장터에서 해당 사전규격 정보를 조회할 수 없습니다.'));
    assert.doesNotMatch(html, href);
  }

  priorSpecResponse = () => Response.json({ ErrorCode: '-1', ErrorMsg: message }, { status: 500 });
  const directResponse = await collectDirectly();
  assert.equal(directResponse.status, 200);
  assert.deepEqual(await directResponse.json(), unavailable);
  const id = await history.start({ section: 'prior-specs', number });
  await history.finish(id, 'failed');
  const retryResponse = await retry(new Request('http://localhost'), { params: Promise.resolve({ id: String(id) }) });
  assert.equal(retryResponse.status, 200);
  assert.deepEqual(await retryResponse.json(), unavailable);

  for (const [status, code, description] of [[502, -1, message], [500, -2, message], [500, -1, '다른 오류']]) {
    priorSpecResponse = () => Response.json({ ErrorCode: code, ErrorMsg: description }, { status });
    assert.equal((await collectDirectly()).status, 502);
  }
  const failedNumber = 'R26BD00000002';
  const failedId = await history.start({ section: 'prior-specs', number: failedNumber });
  await history.finish(failedId, 'failed', '일반 조회 실패');
  assert.equal((await listByNumber('uncollected', failedNumber)).rows[0].id, failedId);
  priorSpecResponse = () => { throw new DOMException('응답 제한 시간 초과', 'TimeoutError'); };
  assert.equal((await collectDirectly()).status, 502);
  priorSpecResponse = () => success({ dlBfSpecM: { bfSpecRegNo: number } });
  await recollectNotice();
  assert.equal((await repository.find(noticeKey)).priorSpecStatus, undefined);
  for (const html of await renderDetails()) assert.match(html, href);
  assert.equal((await listByNumber('collected')).rows[0].number, number);

  const storedSpec = { ...await repository.findPriorSpec(number), attachments: { dlFileL: [] } };
  await repository.savePriorSpec(storedSpec);
  priorSpecResponse = () => Response.json({ ErrorCode: -1, ErrorMsg: message }, { status: 500 });
  assert.deepEqual(await (await collectDirectly()).json(), unavailable);
  assert.deepEqual(await repository.findPriorSpec(number), storedSpec);
  await repository.save({ ...saved, revision: '001' });
  assert.equal((await listByNumber('collected')).rows[0].number, number);

  priorSpecResponse = maintenancePage;
  assert.equal((await collectDirectly()).status, 503);
});

test('발주계획 미존재 422는 공고를 정상 저장하고 재수집 성공 시 상태를 해제한다', async (t) => {
  const noticeKey = { number: 'R26BK01828764', revision: '000' };
  const number = 'R26DD20928824';
  const detail = {
    bidPbancNo: noticeKey.number, bidPbancOrd: noticeKey.revision, bidPbancNm: '발주계획 미존재 공고',
    oderPlanUntyNo: number,
  };
  let status = 422;
  let message = '발주계획정보가 존재하지 않습니다.';
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/selectItemAnncMngV.do')) return success({ dmItemMap: detail });
    assert.ok(path.endsWith('/selectOderPlan.do'), path);
    return status === 200 && !message
      ? success({ dlOderPlanM: { oderPlanNo: number } })
      : Response.json({ ErrorCode: -1, ErrorMsg: message }, { status });
  });

  const { POST } = require('../app/api/order-plans/[number]/route');
  const history = repository.collectionAttempts;
  const countsBefore = await history.counts('order-plans');
  const listByNumber = async (status, q = number) => await history.orderPlanList.page(parseOrderPlanListQuery({
    field: 'number', q, status, page: '2',
  }, []));
  const collectDirectly = () => POST(new Request('http://localhost'), { params: Promise.resolve({ number }) });
  const response = await collectDirectly();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { number, status: 'unprocessable-entity' });
  assert.equal((await listByNumber('uncollected')).counts.uncollected, 1);
  const recollect = () => collectSingleNotice({ ...noticeKey, methodCode: '' });
  await recollect();
  const saved = await repository.find(noticeKey);
  assert.equal(saved.orderPlanStatus, 'unprocessable-entity');
  assert.deepEqual(saved.payload.dmItemMap, detail);
  assert.equal(await repository.findOrderPlan(number), null);
  assert.ok(!(await repository.collectionAttempts.overview('order-plans')).failures.some((row) => row.number === number));
  await repository.save({ ...saved, revision: '001' });
  assert.deepEqual(await history.counts('order-plans'), countsBefore);
  assert.deepEqual((await history.overview('order-plans')).counts, countsBefore);
  for (const status of ['total', 'uncollected']) {
    const result = (await listByNumber(status));
    assert.deepEqual(result.counts, { total: 0, collected: 0, uncollected: 0 });
    assert.deepEqual(result.rows, []);
    assert.equal(result.totalPages, 0);
    assert.equal(result.page, 1);
  }

  const failedNumber = 'R26DD20928825';
  const failedId = await history.start({ section: 'order-plans', number: failedNumber });
  await history.finish(failedId, 'failed', '일반 조회 실패');
  assert.equal((await listByNumber('uncollected', failedNumber)).rows[0].id, failedId);

  const { G2bDetailPage } = require('../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { createElement } = require('react');

  const params = Promise.resolve(noticeKey);
  const admin = await NoticeDetailPage({ params });
  const user = await G2bDetailPage({ section: 'notices', params, searchParams: Promise.resolve({}) });
  for (const page of [admin, user]) {
    const body = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    assert.match(html, /R26DD20928824/);
    assert.match(html, /나라장터에서 해당 발주계획 정보를 찾을 수 없습니다\./);
    assert.doesNotMatch(html, /href="[^"]*order-plans\/R26DD20928824/);
  }

  status = 500;
  assert.equal((await collectDirectly()).status, 502);
  status = 422;
  message = '다른 오류';
  assert.equal((await collectDirectly()).status, 502);
  status = 200;
  message = '';
  await recollect();
  const updated = await repository.find(noticeKey);
  assert.equal(updated.orderPlanStatus, undefined);
  assert.equal(updated.orderPlanNumber, number);
  const collected = (await listByNumber('collected'));
  assert.deepEqual(collected.counts, { total: 1, collected: 1, uncollected: 0 });
  assert.equal(collected.rows[0].number, number);
  const savedPlan = await repository.findOrderPlan(number);
  status = 422;
  message = '발주계획정보가 존재하지 않습니다.';
  assert.deepEqual(await (await collectDirectly()).json(), { number, status: 'unprocessable-entity' });
  assert.deepEqual(await repository.findOrderPlan(number), savedPlan);
});

test('공고의 호출 번호를 표시하고 저장된 발주계획 응답 번호로 연결한다', async (t) => {
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { G2bDetailPage } = require('../src/_pages/g2b/ui/G2bDetailPage');
  const { createElement } = require('react');

  const noticeKey = { number: 'R26BK01824855', revision: '000' };
  const detail = {
    bidPbancNo: noticeKey.number, bidPbancOrd: noticeKey.revision, bidPbancNm: '발주계획 연결 공고',
    oderPlanUntyNo: 'P81202600BB1-00',
  };
  const responseNumber = 'R26DD20926396';
  let returnedNumber;
  let attachmentStatus = 500;
  let planCalls = 0;
  let attachmentCalls = 0;
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/selectItemAnncMngV.do')) return success({ dmItemMap: detail });
    if (path.endsWith('/selectOderPlan.do')) {
      assert.equal(JSON.parse(options.body).dlParamM.oderPlanNo, detail.oderPlanUntyNo);
      planCalls++;
      return success({ dlOderPlanM: { oderPlanNo: returnedNumber, oderPlanUntyAtchFileNo: group } });
    }
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'), path);
    attachmentCalls++;
    return attachmentStatus === 500
      ? new Response(null, { status: 500 })
      : success({ dlUntyAtchFileL: [] });
  });

  const recollect = () => collectSingleNotice({ ...noticeKey, methodCode: '' }, true);
  const history = repository.collectionAttempts;
  const initialCounts = await history.counts('order-plans');
  for (returnedNumber of [undefined, 'R26BK20926396']) {
    await recollect();
    assert.equal((await repository.find(noticeKey)).orderPlanNumber, undefined);
    assert.equal(await repository.findOrderPlan('R26BK20926396'), null);
  }

  returnedNumber = responseNumber;
  await recollect();
  assert.equal(planCalls, 3);
  assert.equal(attachmentCalls, 1);
  const saved = await repository.find(noticeKey);
  assert.deepEqual(saved.payload.dmItemMap, detail);
  assert.equal(saved.orderPlanNumber, responseNumber);
  assert.equal((await repository.findOrderPlan(responseNumber)).attachments, undefined);
  assert.equal(await repository.findOrderPlan(detail.oderPlanUntyNo), null);
  assert.deepEqual(await history.counts('order-plans'), {
    total: initialCounts.total + 1, collected: initialCounts.collected + 1, uncollected: initialCounts.uncollected,
  });
  const failure = (await history.overview('order-plans')).failures.find(({ number }) => number === responseNumber);
  assert.equal(failure.hasData, true);
  assert.deepEqual(await history.retryTarget(failure.id), { section: 'order-plans', number: responseNumber });
  assert.deepEqual((await history.orderPlanList.page(parseOrderPlanListQuery({
    field: 'number', q: detail.oderPlanUntyNo, status: 'uncollected',
  }, []))).rows, []);
  const linkedNotices = async () => (await repository.findNoticesForOrderPlan(responseNumber)).map((row) => ({ ...row }));
  assert.deepEqual((await linkedNotices()), [noticeKey]);
  assert.deepEqual(await repository.findNoticesForOrderPlan(detail.oderPlanUntyNo), []);
  await assert.rejects(collectOrderPlan(detail.oderPlanUntyNo, true), /발주계획의 상세 응답/);

  attachmentStatus = 200;
  detail.oderPlanUntyNo = 'R26DD20926397';
  await recollect();
  assert.ok((await repository.findOrderPlan(responseNumber)).attachments);
  const collected = await repository.findOrderPlan(responseNumber);
  await recollect();
  assert.deepEqual(await repository.findOrderPlan(responseNumber), collected);
  assert.equal(attachmentCalls, 2);

  const anotherKey = { number: 'R26BK01824857', revision: '000' };
  await repository.save({ ...(await repository.find(noticeKey)), ...anotherKey });
  detail.oderPlanUntyNo = 'P81202600BB1-00';
  await recollect();
  assert.equal(await history.retryTarget(failure.id), 'conflict');
  assert.equal((await history.counts('order-plans')).uncollected, initialCounts.uncollected);
  const admin = await NoticeDetailPage({ params: Promise.resolve(noticeKey) });
  const user = await G2bDetailPage({
    section: 'notices', params: Promise.resolve(noticeKey), searchParams: Promise.resolve({}),
  });
  for (const [page, prefix] of [[admin, '/admin'], [user, '']]) {
    const body = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    assert.ok(html.includes(`href="${prefix}/g2b/order-plans/${responseNumber}">${detail.oderPlanUntyNo}</a>`));
  }

  const legacyKey = { number: 'R26BK01824856', revision: '000' };
  await repository.save({
    ...saved, ...legacyKey, orderPlanNumber: undefined,
    payload: { dmItemMap: { ...detail, oderPlanUntyNo: responseNumber } },
  });
  assert.deepEqual((await linkedNotices()), [noticeKey, legacyKey, anotherKey]);
  const orderPlanPage = await G2bDetailPage({
    section: 'order-plans', params: Promise.resolve({ number: responseNumber }), searchParams: Promise.resolve({}),
  });
  const orderPlanBody = orderPlanPage.props.children.find((child) => child?.props?.plan);
  assert.equal(orderPlanBody.props.noticePath(noticeKey), '/g2b/notices/R26BK01824855/000');
  assert.ok(orderPlanBody.props.notices.some(({ number }) => number === noticeKey.number));
});

test('민간공고 21~24는 원본 상세 API를 사용하고 응답을 보존한다', async (t) => {
  const key = { number: 'R26BK01827103', revision: '001' };
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '외부시설물 설치공사' };
  const result = { bidPbancMap: detail, pbancOrgMap: { onbsPlacNm: '현장' }, bidPbancItemlist: [] };
  let businessCode = '21';
  mockFetch(t, (path, options) => {
    if (path === '/') return new Response('', { headers: { 'Set-Cookie': 'test-session=1; Path=/' } });
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [{ prcmBsneSeCd: businessCode }] });
    if (path.endsWith('/selectBidPbancDetl.do')) {
      const input = JSON.parse(options.body).dlSrchCndtM;
      assert.deepEqual([input.bidPbancNo, input.bidPbancOrd], [key.number, key.revision]);
      return success({ result });
    }
    if (path.endsWith('/selectBidNoceDetl.do')) return success({ result: { noceList: [] } });
    assert.ok(!path.endsWith('/selectItemAnncMngV.do') && !path.endsWith('/selectFrcpBidPbacDtlInfo.do'));
    return success({});
  });
  for (businessCode of ['21', '22', '23', '24']) {
    const lookup = businessCode === '22' ? undefined :
      { registrationType: '통050002', businessCode, rawRevision: key.revision };
    const { notice } = await collectNotice(key, '낙030001', undefined, lookup);
    assert.equal(notice.title, detail.bidPbancNm);
    assert.deepEqual(notice.payload.result, result);
    assert.equal(notice.payload.dmItemMap.prcmBsneSeCd, businessCode);
    await getG2bRepository().save(notice);
  }

  const { createElement } = require('react');
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { G2bDetailPage } = require('../src/_pages/g2b/ui/G2bDetailPage');
  const admin = await NoticeDetailPage({ params: Promise.resolve(key) });
  const user = await G2bDetailPage({ section: 'notices', params: Promise.resolve(key), searchParams: Promise.resolve({}) });
  for (const page of [admin, user]) {
    const body = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    let previousIndex = -1;
    for (const heading of ['공고일반', '입찰 및 계약방법', '입찰진행', '현장설명회', '투찰제한', '입찰담당정보', '파일첨부']) {
      const index = html.indexOf(heading, previousIndex + 1);
      assert.ok(index > previousIndex, heading);
      previousIndex = index;
    }
    assert.ok(html.includes('NNBB002_01'));
    const fileTable = html.match(/<table[^>]+aria-label="파일첨부"[\s\S]*?<\/table>/)?.[0];
    assert.ok(fileTable?.includes('문서구분'));
    assert.ok(fileTable.includes('조회된 내역이 없습니다.'));
    assert.ok(!fileTable.includes('등록자명'));
  }
});

test('민간공고는 원본 조건에 따라 표시하고 빈 필드와 업무별 빈 표를 보존한다', async () => {
  const { getPrivateNoticeDisplay } = require('../src/entities/notice/model/private-notice-display');
  const result = {
    bidPbancMap: {
      prcmBsneSeCd: '조070004', bidMthdCd: '입180003', pnprRlsYn: 'N',
      evlcrtAmt: 123456, stdCtrtMthdCd: '계030002', cvlnPbancNmcptEtpsRlsYn: 'N',
      bidPrgrsOrd: -1, rgnLmtYn: 'Y', hsmpMngOfceTlphNo: '021234567',
    },
    bidPbancItemlist: [],
    bidLmtRgnList: [{ lgdngNm: '서울특별시' }],
    dmItemMap: { lcnsLmtYnNm: '공고서참조', intpLmtCn: '숨김 대상' },
  };
  const sections = getPrivateNoticeDisplay(result);
  const titles = sections.map(({ title }) => title);
  assert.ok(titles.includes('역경매진행'));
  for (const title of ['입찰금액', '기준금액', '지명경쟁업체', '입찰(재입찰)내역', '단지정보']) {
    assert.ok(!titles.includes(title));
  }
  const items = sections.find(({ title }) => title === '입찰상세내역');
  assert.deepEqual(items.columns, ['No', '공사명', '준공기한', '공사현장명']);
  assert.deepEqual(items.rows, []);
  assert.equal(sections.find(({ title }) => title === '공고일반').fields.find(({ label }) => label === '문서번호').value, '');
  assert.ok(!JSON.stringify(sections).includes('숨김 대상'));
});

test('민간 첨부의 저장된 코드표가 없어도 누리장터 문서구분을 표시한다', async () => {
  const { getPrivateNoticeAttachmentFiles } = require('../src/entities/notice/model/private-notice-display');
  const group = '11e81849-11c5-4dfb-92a9-4d73f48e5a47';
  const notice = {
    number: 'R26BK01830344', revision: '000',
    payload: { result: {
      bidPbancMap: { untyAtchFileNo: group },
      bidBsneCndtCrtrCdMap: { bsneCndt1Val: '20000101000000' },
    } },
    documents: { attachments: { dlUntyAtchFileL: ['첨020297', '첨020417', '첨020033', '첨020109'].map((code, index) => ({
      untyAtchFileNo: group, orgnlAtchFileNm: '첨부.pdf', atchFileSqno: index + 1, atchFileKndCd: code, scrnIndtYn: 'Y',
    })) } },
  };
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType),
    ['공고서(원본)', '공고서(변환본)', '규격서', '기타문서']);
  notice.privateCodeNames = { 첨02NN005: { 첨020109: '기타문서' }, '첨02NN005:supplement': { 첨020109: '' } };
  assert.equal(getPrivateNoticeAttachmentFiles(notice)[3].documentType, '기타문서');
});

test('민간 변경공고는 이전 차수의 공지 본문을 읽고 현재 차수로 표시한다', async (t) => {
  const { fetchPrivateNoticePosts } = require('../src/features/collect-g2b/api/private-notice');
  const { getPrivateNoticeDisplay } = require('../src/entities/notice/model/private-notice-display');
  const key = { number: 'R26BK01827103', revision: '001' };
  const row = { bbsNo: 'R23AB00000108', pstNo: '123', odn3ColCn: 'A', inptDt: '2026/11/13', pstNm: '변경공고사유' };
  mockFetch(t, (path, options) => {
    if (path.endsWith('/selectBidNoceDetl.do')) {
      assert.equal(JSON.parse(options.body).dlSrchCndtM.odn3ColCn, 'A');
      return success({ result: { noceList: [row] } });
    }
    assert.ok(path.endsWith('/selectBidNoceBulkPstCn.do'));
    assert.equal(JSON.parse(options.body).dlPstM.bidPbancOrd, '000');
    return success({ result: { noceMap: { odn3ColCn: 'A', bulkPstCn: '변경 내용' } } });
  });
  const posts = await fetchPrivateNoticePosts(key, '공400002', fetch);
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision };
  const [section] = getPrivateNoticeDisplay({ bidPbancMap: detail }, posts);
  assert.equal(section.title, '공지사항(변경,취소공고사유 등)');
  assert.equal(section.fields[0].details.find(({ label }) => label === '입찰공고차수').value, '001');
  assert.equal(section.fields[0].details.find(({ label }) => label === '내용').value, '변경 내용');
  assert.equal(await fetchPrivateNoticePosts({ ...key, revision: '000' }, '공400002', fetch), undefined);
});

test('민간공고 기준금액은 개찰 상태 전까지 비공개 값을 숨긴다', async () => {
  const { getPrivateNoticeDisplay } = require('../src/entities/notice/model/private-notice-display');
  const detail = { pnprRlsYn: 'N', evlcrtAmt: 123456, bidPbancPgstCd: '진010008' };
  const sections = () => getPrivateNoticeDisplay({ bidPbancMap: detail });
  const field = (title, label) => sections().find((s) => s.title === title).fields.find((f) => f.label === label).value;
  assert.equal(field('공고일반', '게시일시'), '공고게시이전입니다.');
  assert.equal(field('기준금액', '기준금액'), '원');
  detail.bidPbancPgstCd = '입160004';
  assert.equal(field('기준금액', '기준금액'), '123,456 원');
});

test('기타 공고는 업무진행을 한 번 조회하고 기타 상세와 공개 첨부를 수집한다', async (t) => {
  const key = { number: 'R26BK01792130', revision: '000' };
  const detail = {
    bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
    untyBidPbancNo: 'R26BM01014144', untyBidPbancOrd: '000',
    prcmBsneSeCd: '09', bidPbancNm: '기타 공고', untyAtchFileNo: group,
  };
  const calls = [];
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    calls.push(path.split('/').at(-1));
    const body = JSON.parse(options.body);
    if (path.endsWith('/srchWorkPrgs.do'))
      return success({ dlWorkPrgsL: [{ prcmBsneSeCd: '09' }] });
    if (path.endsWith('/selectUntyBidPbancDtlInfo.do')) {
      assert.equal(options.headers.submissionid, 'FIUA027_01_wframe_popupCnts_bidPbancWfrm_sbmBidPbacRqdc');
      assert.equal(body.dlUntyBidPbancM.bidPbancUntyNo, key.number);
      assert.equal(body.dlUntyBidPbancM.bidPbancOrd, key.revision);
      assert.equal(body.dlUntyBidPbancM.prcmBsneSeCd, '09');
      assert.equal(body.dlUntyBidPbancM.untyBidPbancNo, '');
      return success({ dlUntyBidPbancM: detail });
    }
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'), path);
    assert.equal(body.dlUntyAtchFileM.tblNm, 'PBANC_UNTY_BID_PBANC');
    assert.equal(body.dlUntyAtchFileM.colNm, 'UNTY_ATCH_FILE_NO');
    return success({ dlUntyAtchFileL: Array.from({ length: 6 }, (_, index) => ({
      untyAtchFileNo: group, atchFileSqno: index + 1,
      orgnlAtchFileNm: '공고문.pdf', scrnIndtYn: index === 5 ? 'N' : 'Y',
    })) });
  });
  const { notice, openingReport } = await collectNotice(key, '');
  assert.deepEqual(calls, ['srchWorkPrgs.do', 'selectUntyBidPbancDtlInfo.do', 'selectUntyAtchFileList.do']);
  assert.equal(notice.number, key.number);
  assert.deepEqual(notice.payload.dlUntyBidPbancM, detail);
  assert.deepEqual(openingReport.targetRevisions, []);
  assert.deepEqual(getNoticeDisplay(notice.payload, notice.documents, () => undefined).map(({ title }) => title),
    ['공고일반', '입찰집행', '기타', '파일첨부']);
  const files = getNoticeAttachmentFiles(notice.payload, notice.documents);
  assert.equal(files.length, 5);
  assert.deepEqual(Object.fromEntries(new URL(files[0].href).searchParams), {
    bidPbancNo: key.number, bidPbancOrd: key.revision, fileType: '', fileSeq: '1', prcmBsneSeCd: '09',
  });
});

test('기타 공고는 번호·차수가 다르면 저장하지 않고 업무진행 점검 시 상세를 호출하지 않는다', async (t) => {
  const key = { number: 'R26BK01792131', revision: '000' };
  const request = () => new Request('http://localhost/api/notices', {
    method: 'POST', body: JSON.stringify({ ...key, methodCode: '' }),
  });
  for (const override of [{ bidPbancUntyNo: 'R26BM01014144' }, { bidPbancUntyOrd: '001' }]) {
    const fetchMock = mockFetch(t, (path) => {
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do'))
        return success({ dlWorkPrgsL: [{ prcmBsneSeCd: '09' }] });
      assert.ok(path.endsWith('/selectUntyBidPbancDtlInfo.do'));
      return success({ dlUntyBidPbancM: {
        bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
        prcmBsneSeCd: '09', bidPbancNm: '기타 공고', ...override,
      } });
    });
    assert.equal((await submitNotice(request())).status, 'retry_wait');
    assert.equal(fetchMock.mock.callCount(), 4);
    fetchMock.mock.restore();
  }
  const fetchMock = mockFetch(t, (path) => {
    if (path === '/') return session();
    assert.ok(path.endsWith('/srchWorkPrgs.do'));
    return maintenancePage();
  });
  assert.equal((await submitNotice(request())).status, 'pending');
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.equal(await repository.find(key), null);
});

test('기타 첨부 목록 조회 실패 시 같은 그룹에 대해서만 기존 파일을 보존한다', async (t) => {
  const key = { number: 'R26BK01792132', revision: '000' };
  let currentGroup = group;
  let attachmentsAvailable = true;
  const attachments = { ErrorCode: 0, dlUntyAtchFileL: [] };
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do'))
      return success({ dlWorkPrgsL: [{ prcmBsneSeCd: '09' }] });
    if (path.endsWith('/selectUntyBidPbancDtlInfo.do'))
      return success({ dlUntyBidPbancM: {
        bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
        prcmBsneSeCd: '09', bidPbancNm: '기타 공고', untyAtchFileNo: currentGroup,
      } });
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'));
    return attachmentsAvailable ? Response.json(attachments) : new Response(null, { status: 500 });
  });
  const collect = () => submitNotice(new Request('http://localhost/api/notices', {
    method: 'POST', body: JSON.stringify({ ...key, methodCode: '' }),
  }));
  assert.equal((await collect()).status, 'succeeded');
  attachmentsAvailable = false;
  assert.equal((await collect()).status, 'retry_wait');
  assert.deepEqual((await repository.find(key)).documents.attachments, attachments);
  currentGroup = '00000000-0000-0000-0000-000000000002';
  assert.equal((await collect()).status, 'retry_wait');
  assert.equal((await repository.find(key)).documents.attachments, undefined);
});

function noticeRequest() {
  return new Request('http://localhost/api/notices', {
    method: 'POST',
    body: JSON.stringify({ ...key, methodCode: '' }),
  });
}

test('수집 이력은 기존 자료와 시도 대상을 합쳐 집계하고 늦게 끝난 시도로 최신 상태를 바꾸지 않는다', async () => {
  const target = { section: 'contracts', number: 'HISTORY-1', revision: '00' };
  await repository.saveContract({ number: 'LEGACY-1', revision: '00', collectedAt });
  const history = repository.collectionAttempts;
  const older = await history.start(target);
  const latest = await history.start(target);
  await history.finish(latest, 'failed', '조회 실패');
  await history.finish(older, 'succeeded');
  const { counts, failures } = await history.overview('contracts');
  assert.deepEqual(counts, { total: 2, collected: 1, uncollected: 1 });
  assert.deepEqual(await history.counts('contracts'), counts);
  assert.equal(failures[0].id, latest);
  assert.equal(failures[0].hasData, false);
  assert.deepEqual(await history.retryTarget(latest, failures[0].startedAt), target);
  assert.equal(await history.retryTarget(latest, '2020-01-01T00:00:00.000Z'), 'conflict');
  await repository.saveContract({ number: target.number, revision: target.revision, collectedAt });
  assert.equal((await history.overview('contracts')).failures[0].hasData, true);
  await history.finish(await history.start(target), 'succeeded');
  assert.equal((await history.overview('contracts')).failures.length, 0);
});

test('수집 폼에서 기존 번호 형식 밖의 공고를 제출한다', async (t) => {
  const { CollectG2bForm } = require('../src/features/collect-g2b/ui/CollectG2bForm');
  const errors = [];
  t.mock.method(require('react'), 'useRef', (current) => ({ current }));
  t.mock.method(require('react'), 'useEffect', () => {});
  t.mock.method(require('react'), 'useState', (initial) => [initial, (value) => {
    if (initial === '') errors.push(value);
  }]);
  const fields = new FormData();
  fields.set('number', ' E012608144 ');
  fields.set('revision', '000');
  fields.set('methodCode', '');
  t.mock.method(globalThis, 'FormData', function () { return fields; });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const collected = [];
  const form = CollectG2bForm({
    section: 'notices',
    onCollected: async (key) => { collected.push(key); },
    onFailure: () => assert.fail('수집 실패 처리 실행'),
  }).props.children[0];
  const submit = () => form.props.onSubmit({ preventDefault() {}, currentTarget: {} });

  await submit();
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), {
    number: 'E012608144', revision: '000', methodCode: '',
  });
  assert.deepEqual(collected, [{ number: 'E012608144', revision: '000' }]);
});

test('여섯 업무의 미저장 실패를 기록하고 이력의 입력으로 재수집한다', async (t) => {
  const { collectContract, collectOpeningResult } = require('../src/features/collect-g2b/server');
  const { POST: retry } = require('../app/api/g2b/collection-attempts/[id]/retry/route');
  const orderPlanNumber = 'R26DD00000010';
  const priorSpecNumber = 'R26BD00000010';
  const contractRequestNumber = 'RETRY-1';
  const contractNumber = 'R26TA00000010';
  const notice = { number: 'R26BK00000010', revision: '000', methodCode: 'METHOD' };
  const opening = { number: notice.number, revision: '001', openingRevision: '002' };
  const queries = [{ ...opening, classification: '1', businessCode: '업130020' }];
  let unavailable = true;
  const calls = mockFetch(t, (path, options) => {
    if (unavailable) return new Response(null, { status: 500 });
    if (path === '/') return session();
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectOderPlan.do')) return success({ dlOderPlanM: { oderPlanNo: orderPlanNumber } });
    if (path.endsWith('/selectBfSpec.do')) return success({ dlBfSpecM: { bfSpecRegNo: priorSpecNumber } });
    if (path.endsWith('/srchDmndSttusSql.do')) return success({ dlTotalSrchL: [{ bizNo: contractRequestNumber, bizOrd: 0 }] });
    if (path.endsWith('/srchDmndSttusItemSql.do')) return success({ dlTotalSrchItemL: [] });
    if (path.endsWith('/srchCtrtDtl.do')) return success({
      dlCtrtMngLstM: { ctrtNo: contractNumber, ctrtChgOrd: 0 },
      dlCtrtEtpsLstL: [], dlCtrtEtpsSvsLstL: [], dlCtrtItemLstL: [],
    });
    if (path.endsWith('/selectItemAnncMngV.do')) return noticeDetail({ bidPbancNo: notice.number });
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectOnbsRsltFbid.do')) {
      return success({ result: { bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: '새 결과' } } });
    }
    if (path.endsWith('/selectRsvePrceInfo.do')) return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    assert.fail(path);
  });
  const cases = [
    ['order-plans', orderPlanNumber, () => collectOrderPlan(orderPlanNumber, true)],
    ['prior-specs', priorSpecNumber, () => collectPriorSpec(priorSpecNumber, true)],
    ['contract-requests', contractRequestNumber, () => collectContractRequest({ number: contractRequestNumber, revision: '000' }, true)],
    ['contracts', contractNumber, () => collectContract({ number: contractNumber, revision: '00' }, true)],
    ['notices', notice.number, () => collectSingleNotice(notice)],
    ['opening-results', opening.number, () => collectOpeningResult(opening, queries, true)],
  ];
  const request = new Request('http://localhost', { method: 'POST' });
  for (const [section, number, collect] of cases) {
    unavailable = true;
    await assert.rejects(collect());
    const history = repository.collectionAttempts;
    const failed = (await history.overview(section)).failures.find((row) => row.number === number);
    assert.equal(failed.status, 'failed', section);
    assert.equal(failed.hasData, false, section);
    if (section === 'notices') assert.equal((await history.retryTarget(failed.id)).methodCode, notice.methodCode);
    if (section === 'opening-results') assert.deepEqual((await history.retryTarget(failed.id)).queries, queries);

    unavailable = false;
    const context = { params: Promise.resolve({ id: String(failed.id) }) };
    const response = await retry(request, context);
    if (section === 'notices') assert.equal((await acceptedJob(response)).status, 'succeeded');
    else assert.equal(response.status, 204, response.status === 204 ? section : await response.text());
    const updated = await history.overview(section);
    assert.deepEqual(await history.counts(section), updated.counts, section);
    assert.ok(updated.saved.some((row) => row.number === number), section);
    assert.ok(!updated.failures.some((row) => row.number === number), section);
    const count = calls.mock.callCount();
    assert.equal((await retry(request, context)).status, 409, section);
    assert.equal(calls.mock.callCount(), count, section);
  }
});

test('동시 수집 요청은 이력과 외부 요청을 공유하고 진행 중인 시도를 다시 실행하지 않는다', async (t) => {
  const { collectContract } = require('../src/features/collect-g2b/server');
  const { POST: retry } = require('../app/api/g2b/collection-attempts/[id]/retry/route');
  const target = { number: 'SHARED-1', revision: '00' };
  const upstream = Promise.withResolvers();
  const calls = mockFetch(t, () => upstream.promise);
  const first = collectContract(target, true);
  const second = collectContract(target, true);
  const pending = (await repository.collectionAttempts.overview('contracts')).failures.find(({ number }) => number === target.number);
  assert.equal(pending.status, 'pending');
  assert.equal((await retry(new Request('http://localhost', { method: 'POST' }), {
    params: Promise.resolve({ id: String(pending.id) }),
  })).status, 409);
  assert.equal(calls.mock.callCount(), 1);
  upstream.resolve(maintenancePage());
  await Promise.all([await assert.rejects(first, G2bMaintenanceError), await assert.rejects(second, G2bMaintenanceError)]);
  const deferred = (await repository.collectionAttempts.overview('contracts')).failures.find(({ number }) => number === target.number);
  assert.equal(deferred.id, pending.id);
  assert.equal(deferred.status, 'deferred');
});

function noticeDetail(extra = {}) {
  return success({ dmItemMap: {
    bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '새 공고',
    ...extra,
  } });
}

function relatedNoticeRequest(number, revision = '000') {
  return postNotice(new Request('http://localhost/api/notices', {
    method: 'POST', body: JSON.stringify({ number, revision, methodCode: '' }),
  }));
}

function mockRelatedNotices(t, onDetail) {
  return mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    assert.ok(path.endsWith('/selectItemAnncMngV.do'), path);
    const { dmItemMap } = JSON.parse(options.body);
    return onDetail(dmItemMap, (related) => noticeDetail({ ...dmItemMap, relaPbancNo: related }));
  });
}

test('발주계획과 입찰공고 어느 쪽에서 시작해도 계획의 미수집 공고를 순환 없이 수집한다', { timeout: 5000 }, async (t) => {
  const { POST: postOrderPlan } = require('../app/api/order-plans/[number]/route');
  for (const [index, startFromPlan] of [true, false].entries()) {
    const planNumber = `R26DD0000063${index}`;
    const a = `R26BK0000063${index}`, b = `R26BK0000064${index}`, c = `R26BK0000065${index}`;
    const key = { number: a, revision: '000' };
    if (startFromPlan) await repository.save({
      ...key, title: '기존 공고', collectedAt,
      payload: { dmItemMap: { bidPbancNo: a, bidPbancOrd: '000', oderPlanNo: planNumber } },
    });
    const calls = [];
    const mockRequest = mockFetch(t, (path, options) => {
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
      if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
      if (path.endsWith('/selectOderPlan.do')) {
        calls.push(planNumber);
        return success({ dlOderPlanM: {
          oderPlanNo: planNumber, bidPbancList: [a, b, b].map((number) => ({ bidPbancNo: number, bidPbancOrd: '000' })),
        } });
      }
      assert.ok(path.endsWith('/selectItemAnncMngV.do'), path);
      const { bidPbancNo, bidPbancOrd } = JSON.parse(options.body).dmItemMap;
      calls.push(bidPbancNo);
      return noticeDetail({
        bidPbancNo, bidPbancOrd, oderPlanNo: planNumber,
        relaPbancNo: bidPbancNo === b ? `${c}-000,${a}-000` : undefined,
      });
    });
    try {
      const response = startFromPlan
        ? await postOrderPlan(new Request('http://localhost', { method: 'POST' }), {
            params: Promise.resolve({ number: planNumber }),
          })
        : await relatedNoticeRequest(a);
      assert.equal(response.status, startFromPlan ? 200 : 202);
      await drainNoticeJobs();
      assert.deepEqual(calls, [...(startFromPlan ? [] : [a]), planNumber, b, c]);
      assert.ok(await repository.find({ number: c, revision: '000' }));
    } finally {
      mockRequest.mock.restore();
    }
  }
});

test('관련공고 수집은 정상 저장 건을 거쳐 미수집 차수까지 탐색하고 내부 링크를 표시한다', async (t) => {
  const a = 'R26BK00000601', b = 'R26BK00000602', c = 'R26BK00000603';
  const bKey = { number: b, revision: '000' };
  await repository.save({ ...bKey, title: '저장 공고', collectedAt, payload: { dmItemMap: {
    bidPbancNo: b, bidPbancOrd: 0, relaPbancNo: `${c}-000,${c}-001,${a}-000`,
  } } });
  const start = t.mock.method(repository.collectionAttempts, 'start');
  const calls = [];
  mockRelatedNotices(t, ({ bidPbancNo, bidPbancOrd, scsbdMthdCd }, detail) => {
    assert.equal(scsbdMthdCd, '');
    calls.push(`${bidPbancNo}-${bidPbancOrd}`);
    return detail(bidPbancNo === a ? `${a}-000,${b}-000,${b}-000,${c}-000` : undefined);
  });
  assert.equal((await acceptedJob(await relatedNoticeRequest(a))).status, 'succeeded');
  assert.deepEqual(calls, [`${a}-000`, `${c}-000`, `${c}-001`]);
  assert.ok(start.mock.calls.every(({ arguments: [target] }) => target.number !== b));

  const { createElement } = require('react');
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { G2bDetailPage } = require('../src/_pages/g2b/ui/G2bDetailPage');
  const params = Promise.resolve({ number: a, revision: '000' });
  const admin = await NoticeDetailPage({ params });
  const user = await G2bDetailPage({
    section: 'notices', params, searchParams: Promise.resolve({}),
  });
  for (const [page, prefix] of [[admin, '/admin'], [user, '']]) {
    const body = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    assert.ok(html.includes(`href="${prefix}/g2b/notices/${c}/000"`));
  }
});

test('모의공고는 사용자 목록과 상세 및 관련공고 내부 링크에서 제외된다', async () => {
  const { G2bDetailPage } = require('../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { loadCollectionList } = require('../src/server/g2b/repository/load-collection-list');
  const simulated = { number: 'R26BK00000991', revision: '000' };
  const regular = { number: 'T26BK00000992', revision: '000' };
  for (const [key, kind] of [[simulated, '모의공고&#40;등록공고&#41;'], [regular, '일반공고']]) {
    await repository.save({ ...key, collectedAt, title: key.number, payload: { dmItemMap: {
      bidPbancNo: key.number, bidPbancOrd: key.revision, pbancKndNm: kind,
    } } });
  }
  const query = { field: 'number', q: simulated.number };
  assert.equal((await loadCollectionList('notices', query)).result.rows[0].number, simulated.number);
  assert.deepEqual((await loadCollectionList('notices', query, 'collected', { excludeMockNotices: true })).result.rows, []);
  const userDetail = (key) => G2bDetailPage({
    section: 'notices', params: Promise.resolve(key), searchParams: Promise.resolve({}),
  });
  await assert.rejects(userDetail(simulated), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
  const admin = await NoticeDetailPage({ params: Promise.resolve(simulated) });
  assert.equal(admin.props.children.find((child) => child?.props?.notice).props.notice.number, simulated.number);
  const user = await userDetail(regular);
  const { links, notice } = user.props.children.find((child) => child?.props?.notice).props;
  assert.equal(notice.number, regular.number);
  assert.equal(await links.noticePath(simulated), undefined);
  assert.equal(await links.noticePath(regular), '/g2b/notices/T26BK00000992/000');
});

test('관련공고 수집은 손상된 상세를 복구하고 실패한 행을 보존하며 점검 시 중단한다', async (t) => {
  const [a, badJson, missing, mismatch, failed, next, deferred, skipped, lookupError, retryChild, failedShape] =
    Array.from({ length: 11 }, (_, index) => `R26BK${String(610 + index).padStart(8, '0')}`);
  const insert = db.prepare(`INSERT INTO notices VALUES (?, ?, ?, ?, '{}')`);
  const revision = '000';
  const wrongDetail = JSON.stringify({ payload: { dmItemMap: { bidPbancNo: a, bidPbancOrd: revision } } });
  for (const [number, data] of [
    [badJson, '{'], [missing, '{}'], [mismatch, wrongDetail], [failed, '{'], [failedShape, 'null'],
  ]) {
    await insert.run(number, revision, '2099-01-01T00:00:00.000Z', data);
  }
  const read = repository.findUsableNotice;
  t.mock.method(repository, 'findUsableNotice', async (key) => {
    if (key.number === lookupError) throw new Error('SQLite 조회 테스트 오류');
    return await read(key);
  });
  const calls = [];
  let retrying = false;
  mockRelatedNotices(t, ({ bidPbancNo }, detail) => {
    calls.push(bidPbancNo);
    if (bidPbancNo === failed) return retrying ? detail(`${retryChild}-000`) : new Response('', { status: 500 });
    if (bidPbancNo === failedShape) return new Response('', { status: 500 });
    if (bidPbancNo === deferred && !retrying) return maintenancePage();
    if (bidPbancNo === a) return detail([badJson, missing, mismatch, failed, failedShape, lookupError, next, deferred, skipped]
      .map((number) => `${number}-000`).join(','));
    return detail();
  });
  assert.equal((await acceptedJob(await relatedNoticeRequest(a))).status, 'succeeded');
  assert.deepEqual(calls, [a, badJson, missing, mismatch, failed, failedShape, next, deferred]);
  for (const number of [badJson, missing, mismatch, next]) {
    assert.equal((await repository.find({ number, revision })).payload.dmItemMap.bidPbancNo, number);
  }
  assert.equal((await db.prepare('SELECT data FROM notices WHERE number = ?').get(failed)).data, '{');
  assert.equal((await db.prepare('SELECT data FROM notices WHERE number = ?').get(failedShape)).data, 'null');
  assert.equal(await repository.find({ number: skipped, revision }), null);
  const failures = (await repository.collectionAttempts.overview('notices')).failures;
  const failedAttempt = failures.find(({ number }) => number === failed);
  assert.equal(failedAttempt.status, 'failed');
  await assert.doesNotReject(() => repository.collectionAttempts.noticeList.regions());
  await assert.doesNotReject(() => repository.collectionAttempts.noticeList.businesses());
  const { noticeList } = repository.collectionAttempts;
  await assert.doesNotReject(async () => await noticeList.page(parseNoticeListQuery({}, await noticeList.regions(), await noticeList.businesses())));
  assert.equal(failures.find(({ number }) => number === deferred).status, 'deferred');
  assert.match(failures.find(({ number }) => number === lookupError).diagnostics, /저장소 관련공고 조회/);
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const page = await NoticeDetailPage({ params: Promise.resolve({ number: a, revision }) });
  const body = page.props.children.find((child) => child?.props?.notice);
  assert.equal(await body.props.links.noticePath({ number: failed, revision }), undefined);
  const { POST: retry } = require('../app/api/g2b/collection-attempts/[id]/retry/route');
  retrying = true;
  await queue.clearMaintenance(await queue.maintenanceVersion());
  assert.equal((await acceptedJob(await retry(new Request('http://localhost', { method: 'POST' }), {
    params: Promise.resolve({ id: String(failedAttempt.id) }),
  }))).status, 'succeeded');
  assert.ok(calls.lastIndexOf(failed) < calls.indexOf(retryChild));
  assert.ok(calls.includes(skipped));
  assert.ok(await repository.find({ number: retryChild, revision }));
});

test('서로 참조하는 공고의 동시 접수는 큐에서 순차 실행된다', { timeout: 5000 }, async (t) => {
  const a = 'R26BK00000621', b = 'R26BK00000622';
  const calls = [];
  mockRelatedNotices(t, async ({ bidPbancNo }, detail) => {
    calls.push(bidPbancNo);
    return detail(`${bidPbancNo === a ? b : a}-000`);
  });
  const responses = await Promise.all([relatedNoticeRequest(a), relatedNoticeRequest(b)]);
  assert.deepEqual(responses.map(({ status }) => status), [202, 202]);
  assert.deepEqual(calls, []);
  await drainNoticeJobs();
  assert.deepEqual(calls, [a, b]);
});

test('명시적인 점검 화면만 판별한다', async () => {
  assert.throws(() => assertNotMaintenance(maintenanceHtml), G2bMaintenanceError);
  assert.throws(() => assertNotMaintenance(`<h1>시스템\n <span>점검</span>&nbsp;안내</h1><p>${interruption}</p>`), G2bMaintenanceError);
  for (const body of [
    '', JSON.stringify({ message: maintenanceHtml }),
    '<title>공지사항</title><p>시스템 점검 안내: 내일 점검 예정</p>',
    '<title>오류</title>', '<title>시스템 점검 안내</title>',
    `<!-- ${maintenanceHtml} -->`,
    `<title>시스템 점검 안내</title><script>${interruption}</script>`,
    `<script>"<h2>시스템점검안내</h2>"</script><p>${interruption}</p>`,
  ]) assert.doesNotThrow(() => assertNotMaintenance(body));
});

test('중첩된 점검만 503으로 반환한다', async () => {
  const error = new G2bMaintenanceError();
  const nested = new AggregateError([new Error('timeout'), new Error('wrapped', { cause: error })]);
  assert.equal(findMaintenance(nested), error);
  assert.equal(findMaintenance(new Error('timeout')), undefined);
  const response = maintenanceResponse(nested);
  assert.equal(response?.status, 503);
  assert.deepEqual(await response?.json(), { error: error.message, code: 'g2b_maintenance' });
});

test('공고 부가 조회 점검은 기존 행을 보존하고 다음 게시글 조회를 중단한다', async (t) => {
  const previous = { ...key, collectedAt, title: '기존 공고', payload: {} };
  await repository.save(previous);
  const calls = mockFetch(t, (path) => {
    if (path.endsWith('/selectItemAnncMngV.do')) return noticeDetail();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [
      { bbsNo: 'B', pstNo: '1' }, { bbsNo: 'B', pstNo: '2' },
    ] });
    if (path === '/') return session();
    if (path.endsWith('/selectPst.do')) return maintenancePage();
    assert.fail(path);
  });
  const job = await submitNotice(noticeRequest());
  assert.equal(job.status, 'pending');
  assert.ok(await queue.maintenanceVersion());
  assert.deepEqual(await repository.find(key), previous);
  assert.equal(calls.mock.calls.filter(({ arguments: [url] }) => new URL(url).pathname.endsWith('/selectPst.do')).length, 1);
});

test('일반 API 오류는 재시도 대기로 처리하고 정상 공고는 저장한다', async (t) => {
  const calls = mockFetch(t, () => new Response(null, { status: 503 }));
  for (const respond of [
    () => new Response(null, { status: 503 }),
    () => new Response('Forbidden', { status: 403 }),
    () => { throw new DOMException('timeout', 'TimeoutError'); },
  ]) {
    calls.mock.mockImplementation(respond);
    assert.equal((await submitNotice(noticeRequest())).status, 'retry_wait');
  }
  calls.mock.mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === '/') return session();
    if (path.endsWith('/selectBidPbacScrollTypeList.do')) return success({ result: [] });
    if (path.endsWith('/selectItemAnncMngV.do')) return noticeDetail();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    assert.fail(path);
  });
  assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
  const saved = await repository.find(key);
  assert.equal(saved.title, '새 공고');
  assert.notEqual(saved.collectedAt, collectedAt);
});

function mockNoticeContracts(t, rows, respondToContract) {
  const requested = [];
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/selectItemAnncMngV.do')) return noticeDetail();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: rows });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/srchCtrtDtl.do')) {
      const { ctrtNo, ctrtChgOrd } = JSON.parse(options.body).dlSrchParamM;
      requested.push({ number: ctrtNo, revision: ctrtChgOrd });
      return respondToContract(ctrtNo, ctrtChgOrd);
    }
    assert.fail(path);
  });
  return requested;
}

function linkedContract(number, revision = key.revision) {
  return { bidPbancNo: key.number, bidPbancOrd: revision, ctrtNo: number, ctrtChgOrd: 0 };
}

function contractDetail(number, revision) {
  return success({
    dlCtrtMngLstM: { ctrtNo: number, ctrtChgOrd: revision },
    dlCtrtEtpsLstL: [], dlCtrtEtpsSvsLstL: [], dlCtrtItemLstL: [],
  });
}

test('공고 수집은 연결된 계약 상세를 한 번 저장하고 재수집에서 재사용한다', async (t) => {
  const contract = { number: 'NOTICE-CONTRACT-1', revision: '00' };
  const rows = [linkedContract(contract.number), linkedContract(contract.number)];
  const requested = mockNoticeContracts(t, rows, contractDetail);

  assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
  assert.deepEqual((await repository.find(key)).contracts, [contract]);
  assert.deepEqual((await repository.findContract(contract))?.detail, {
    ctrtNo: contract.number, ctrtChgOrd: contract.revision,
  });
  assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
  assert.deepEqual(requested, [contract]);
});

test('기타 업무진행의 BM 번호·차수로 연결 계약을 찾는다', async (t) => {
  const key = { number: 'R26BK01792133', revision: '000' };
  const contract = { number: 'NOTICE-ETC-CONTRACT', revision: '00' };
  const detail = {
    bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
    untyBidPbancNo: 'R26BM01014144', untyBidPbancOrd: '000',
    prcmBsneSeCd: '09', bidPbancNm: '기타 공고',
  };
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) {
      const row = { ...linkedContract(contract.number), bidPbancNo: null, bidPbancOrd: null,
        prcmBsneSeCd: '09', untyBidPbancNo: detail.untyBidPbancNo };
      return success({ dlWorkPrgsL: [
        { ...row, untyBidPbancOrd: '001', ctrtNo: 'OTHER-ETC-CONTRACT' },
        { ...row, untyBidPbancOrd: '000' },
      ] });
    }
    if (path.endsWith('/selectUntyBidPbancDtlInfo.do'))
      return success({ dlUntyBidPbancM: detail });
    assert.ok(path.includes('/UntySrch/'), path);
    return contractDetail(contract.number, contract.revision);
  });
  const { notice } = await collectNotice(key, '');
  assert.deepEqual(notice.contracts, [contract]);
  assert.ok(await repository.findContract(contract));
});

test('일치하는 계약이 없으면 공고 수집에서 계약 상세를 조회하지 않는다', async (t) => {
  const rows = [];
  const requested = mockNoticeContracts(t, rows, contractDetail);
  for (const additionalRows of [[], [linkedContract('OTHER-REVISION', '001')]]) {
    rows.push(...additionalRows);
    assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
    assert.deepEqual((await repository.find(key)).contracts, []);
  }
  assert.deepEqual(requested, []);
});

test('계약 한 건의 조회 실패에도 공고와 정상 계약을 저장하고 실패 이력을 남긴다', async (t) => {
  const failed = { number: 'NOTICE-CONTRACT-FAIL', revision: '00' };
  const saved = { number: 'NOTICE-CONTRACT-OK', revision: '00' };
  mockNoticeContracts(t, [linkedContract(failed.number), linkedContract(saved.number)], (number, revision) =>
    number === failed.number ? new Response(null, { status: 500 }) : contractDetail(number, revision),
  );

  assert.equal((await submitNotice(noticeRequest())).status, 'retry_wait');
  assert.deepEqual((await repository.find(key)).contracts, [failed, saved]);
  assert.equal(await repository.findContract(failed), null);
  assert.equal((await repository.findContract(saved))?.detail.ctrtNo, saved.number);
  const attempt = (await repository.collectionAttempts.overview('contracts')).failures
    .find(({ number }) => number === failed.number);
  assert.equal(attempt?.status, 'failed');
});

test('연결된 계약 상세의 점검 응답은 공고 저장을 보류한다', async (t) => {
  await repository.save({ ...key, collectedAt, title: '기존 공고', payload: {} });
  // 저장소는 더 최근에 수집한 공고를 보존하므로 점검 직전의 실제 행을 기준으로 비교한다.
  const previous = await repository.find(key);
  assert.ok(previous);
  const number = 'NOTICE-CONTRACT-DEFER';
  mockNoticeContracts(t, [linkedContract(number)], maintenancePage);

  const job = await submitNotice(noticeRequest());
  assert.equal(job.status, 'pending');
  assert.ok(await queue.maintenanceVersion());
  assert.deepEqual(await repository.find(key), previous);
  const attempt = (await repository.collectionAttempts.overview('contracts')).failures
    .find((row) => row.number === number);
  assert.equal(attempt?.status, 'deferred');
});

test('계약요청 상세 점검 이후에는 다음 품목 페이지를 조회하지 않는다', async (t) => {
  const contractKey = { number: 'REQ1', revision: '000' };
  const previous = { ...contractKey, collectedAt, detail: {}, items: [] };
  await repository.saveContractRequest(previous);
  let itemCalls = 0;
  mockFetch(t, async (path) => {
    if (path.endsWith('/srchDmndSttusSql.do')) return maintenancePage();
    assert.ok(path.endsWith('/srchDmndSttusItemSql.do'), path);
    itemCalls++;
    await new Promise(setImmediate);
    return success({ dlTotalSrchItemL: Array.from({ length: 10 }, (_, index) => ({
      ctrtDmndRcptNo: contractKey.number, ctrtDmndRcptOrd: '0', index,
    })) });
  });
  await assert.rejects(collectContractRequest(contractKey, true), G2bMaintenanceError);
  assert.equal(itemCalls, 1);
  assert.deepEqual(await repository.findContractRequest(contractKey), previous);
});


test("계약요청 품목이 10건을 초과해도 한 번만 조회하고 전체 저장한다", async (t) => {
  const contractKey = { number: "REQ-ITEMS-18", revision: "000" };
  const items = Array.from({ length: 18 }, (_, index) => ({
    ctrtDmndRcptNo: contractKey.number,
    ctrtDmndRcptOrd: "0",
    index,
  }));

  let itemCalls = 0;

  mockFetch(t, (path) => {
    if (path.endsWith("/srchDmndSttusSql.do")) {
      return success({
        dlTotalSrchL: [
          {
            bizNo: contractKey.number,
            bizOrd: 0,
          },
        ],
      });
    }

    if (path.endsWith("/srchDmndSttusItemSql.do")) {
      itemCalls++;
      return success({ dlTotalSrchItemL: items });
    }

    assert.fail(path);
  });

  await collectContractRequest(contractKey, true);

  assert.equal(itemCalls, 1);
  assert.deepEqual((await repository.findContractRequest(contractKey))?.items, items);
});


test('발주계획과 사전규격의 첨부 점검은 저장과 대기 중인 재수집을 보류한다', async (t) => {
  let attachmentCalls = 0;
  let useMaintenance = true;
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    const number = JSON.parse(options.body).dlParamM;
    if (path.endsWith('/selectOderPlan.do')) return success({
      dlOderPlanM: { oderPlanNo: number.oderPlanNo, oderPlanUntyAtchFileNo: group },
    });
    if (path.endsWith('/selectBfSpec.do')) return success({
      dlBfSpecM: { bfSpecRegNo: number.bfSpecRegNo, untyAtchFileNo: group },
    });
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'), path);
    attachmentCalls++;
    return useMaintenance ? maintenancePage() : new Response(null, { status: 500 });
  });
  const pending = collectOrderPlan('PLAN1');
  const queued = collectOrderPlan('PLAN1', true);
  await Promise.all([
    await assert.rejects(pending, G2bMaintenanceError),
    await assert.rejects(queued, G2bMaintenanceError),
  ]);
  assert.equal(attachmentCalls, 1);
  assert.equal(await repository.findOrderPlan('PLAN1'), null);
  await assert.rejects(collectPriorSpec('SPEC1'), G2bMaintenanceError);
  assert.equal(await repository.findPriorSpec('SPEC1'), null);

  useMaintenance = false;
  await assert.rejects(collectOrderPlan('PLAN1'), /실패/);
  await assert.rejects(collectPriorSpec('SPEC1'), /실패/);
  const plan = await repository.findOrderPlan('PLAN1');
  const spec = await repository.findPriorSpec('SPEC1');
  assert.ok(plan && spec);
  assert.equal(plan.attachments, undefined);
  assert.equal(spec.attachments, undefined);

  useMaintenance = true;
  await assert.rejects(collectOrderPlan('PLAN1', true), G2bMaintenanceError);
  await assert.rejects(collectPriorSpec('SPEC1', true), G2bMaintenanceError);
  assert.deepEqual(await repository.findOrderPlan('PLAN1'), plan);
  assert.deepEqual(await repository.findPriorSpec('SPEC1'), spec);
});

test('유찰·입찰취소·재입찰과 구형 유찰의 일반·강제 수집은 예정가격을 조회하지 않는다', async (t) => {
  const { collectOpeningResult } = require('../src/features/collect-g2b/api/opening-results');
  let detailVersion = '최초 수집';
  const priceCalls = [];
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectRsvePrceInfo.do')) {
      priceCalls.push(input.dlSrchPbancInfoInM.bidPrgrsOrd);
      return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    if (path.endsWith('/selectOnbsRsltRbid.do')) {
      return success({ result: {
        bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: detailVersion },
        reBidInfo: [],
      } });
    }
    if (path.endsWith('/selectOnbsRsltFbid.do')) {
      return success({ result: { bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: detailVersion } } });
    }
    assert.ok(path.endsWith('/selectNtcPstList.do'), path);
    return success({ dlPstL: [] });
  });
  const cases = [
    ['001', '유찰'], ['002', '입찰취소'], ['003', '재입찰'], ['004', undefined],
  ];
  for (const force of [false, true]) {
    for (const [openingRevision, status] of cases) {
      const openingKey = { number: 'R26BK90000125', revision: '000', openingRevision };
      const query = { ...openingKey, classification: '1', businessCode: '01', ...(status ? { status } : {}) };
      await collectOpeningResult(openingKey, [query], force);
      const saved = await repository.findOpeningResult(openingKey);
      const { detail } = saved.results[0];
      assert.equal((status === '재입찰' ? detail.bidPrgrs : detail).prcsRsn, detailVersion);
      assert.equal(saved.notice, null);
    }
    detailVersion = '강제 재수집';
  }
  assert.deepEqual(priceCalls, []);
});

test('개찰완료 분류만 예정가격을 요청하며 강제 재수집 오류는 기존 가격을 보존하고 실패로 기록한다', async (t) => {
  const { collectOpeningResult } = require('../src/features/collect-g2b/api/opening-results');
  const openingKey = { number: 'R26BK90000124', revision: '000', openingRevision: '001' };
  const queries = [
    { ...openingKey, classification: '1', businessCode: '01', status: '유찰' },
    { ...openingKey, classification: '2', businessCode: '01', status: '개찰완료' },
    { ...openingKey, classification: '3', businessCode: '01', status: '개찰완료' },
  ];
  const priceCalls = [];
  let failPrice = false;
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectRsvePrceInfo.do')) {
      const pbancInfo = input.dlSrchPbancInfoInM;
      priceCalls.push(pbancInfo.bidClsfNo);
      return failPrice ? new Response(null, { status: 500 }) : success({ pbancInfo, rsvePrceList: [] });
    }
    if (path.endsWith('/selectOnbsRsltFbid.do')) {
      return success({ result: { bidPrgrs: input.dlSrchOnbsRsltBidInM } });
    }
    if (path.endsWith('/selectOnbsRsltSbidGods.do')) {
      return success({ result: { bidInfo: input.dlSrchOnbsRsltBidInM, etcData: {}, successBidInfo: [] } });
    }
    assert.ok(path.endsWith('/selectNtcPstList.do'), path);
    return success({ dlPstL: [] });
  });

  await collectOpeningResult(openingKey, queries);
  await collectOpeningResult(openingKey, queries);
  assert.deepEqual(priceCalls, ['2']);
  const price = (await repository.findOpeningResult(openingKey)).price;
  assert.equal(price.pbancInfo.bidClsfNo, '2');

  failPrice = true;
  await assert.rejects(collectOpeningResult(openingKey, queries, true), AggregateError);
  assert.deepEqual(priceCalls, ['2', '2']);
  assert.deepEqual((await repository.findOpeningResult(openingKey)).price, price);
  const failure = (await repository.collectionAttempts.overview('opening-results')).failures.find(
    ({ number, revision, openingRevision }) =>
      number === openingKey.number && revision === openingKey.revision && openingRevision === openingKey.openingRevision,
  );
  const [diagnostic] = JSON.parse(failure.diagnostics).errors;
  assert.equal(failure.status, 'failed');
  assert.match(diagnostic.message, /예정가격/);
  assert.equal(diagnostic.cause.response.status, 500);
  assert.match(diagnostic.cause.stack, /request\.ts:\d+:\d+/);
});

test('개찰차수의 점검은 부분 저장을 보류하고 일반 오류는 성공 자료를 저장한다', async (t) => {
  const openingKey = { ...key, openingRevision: '001' };
  const previous = {
    ...openingKey, collectedAt,
    results: ['1', '2'].map((classification) => ({
      query: { ...openingKey, classification, businessCode: '업130020' },
      detail: { prcsRsn: '기존 결과' },
    })),
  };
  await repository.saveOpeningResult(previous);
  let useMaintenance = true;
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/selectOnbsRsltFbid.do')) {
      const input = JSON.parse(options.body).dlSrchOnbsRsltBidInM;
      if (input.bidClsfNo === '2') return useMaintenance ? maintenancePage() : new Response(null, { status: 500 });
      return success({ result: { bidPrgrs: { ...input, prcsRsn: '새 결과' } } });
    }
    return success({ dlPstL: [] });
  });
  const request = new Request('http://localhost', { method: 'POST' });
  const context = { params: Promise.resolve(key) };
  const deferred = await postOpeningResults(request, context);
  assert.equal(deferred.status, 503);
  assert.deepEqual((await deferred.json()).failedRevisions, ['001']);
  assert.deepEqual(await repository.findOpeningResult(openingKey), previous);

  useMaintenance = false;
  t.mock.method(console, 'error', () => {});
  assert.equal((await postOpeningResults(request, context)).status, 502);
  const updated = await repository.findOpeningResult(openingKey);
  assert.notEqual(updated.collectedAt, collectedAt);
  assert.equal(updated.results.find(({ query }) => query.classification === '1').detail.prcsRsn, '새 결과');
  assert.equal(updated.results.find(({ query }) => query.classification === '2').detail.prcsRsn, '기존 결과');
  const failure = (await repository.collectionAttempts.overview('opening-results')).failures.find(
    ({ number, revision, openingRevision }) =>
      number === openingKey.number && revision === openingKey.revision && openingRevision === openingKey.openingRevision,
  );
  assert.equal(failure.status, 'failed');
  assert.equal(failure.hasData, true);
  const diagnostics = JSON.parse(failure.diagnostics);
  assert.equal(diagnostics.errors.length, 1);
  assert.equal(diagnostics.errors[0].details['개찰 분류'], '2');
  assert.equal(diagnostics.errors[0].cause.response.status, 500);
  assert.match(diagnostics.errors[0].cause.stack, /request\.ts:\d+:\d+/);
});

test('적격심사는 차수·분류별로 보충하고 재수집 오류 또는 점검에서 기존 자료를 보존한다', async (t) => {
  const { collectOpeningResult } = require('../src/features/collect-g2b/api/opening-results');
  const number = 'R26BK90000123';
  const openingKey = { number, revision: '000', openingRevision: '001' };
  const nextKey = { ...openingKey, openingRevision: '002' };
  const makeQueries = (key) => ['1', '2', '3'].map((classification) => ({
    ...key, classification, businessCode: '01', status: '개찰완료', endpoint: 'selectOnbsRsltSbidGods',
  }));
  const detail = (classification, title) => ({
    bidInfo: { bidPbancNo: number, bidPbancOrd: '000', bidPbancNm: title, scsbdMthdCd: classification === '3' ? '낙030002' : '낙030001' },
    etcData: {}, successBidInfo: [],
  });
  const queries = makeQueries(openingKey);
  for (const key of [openingKey, nextKey]) await repository.saveOpeningResult({
    ...key, collectedAt, notice: null, price: null,
    results: makeQueries(key).map((query) => ({ query, detail: detail(query.classification, '기존 공고') })),
  });
  let failure = '';
  const reviews = [];
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectOnbsRsltSbidGods.do')) {
      return success({ result: detail(input.dlSrchOnbsRsltBidInM.bidClsfNo, '새 공고') });
    }
    if (path.endsWith('/selectBidInfo.do')) return success({ bidPbanc: input.dlParamM });
    if (path.endsWith('/selectQlemRsltJdgmntList.do')) {
      const id = input.dlParamM;
      reviews.push([id.bidPrgrsOrd, id.bidClsfNo]);
      if (id.bidClsfNo === '1' && failure === 'maintenance') return maintenancePage();
      if (id.bidClsfNo === '1' && failure === 'error') return new Response(null, { status: 500 });
      return success({ dlSelectYnM: { selectYn: 'Y' }, qlemRsltJdgmntList: id.bidClsfNo === '2'
        ? [] : [{ ...id, grpNm: `업체-${id.bidPrgrsOrd}-${id.bidClsfNo}` }] });
    }
    if (path.endsWith('/selectRsvePrceInfo.do')) return success({
      pbancInfo: { bidPbancNo: number, bidPbancOrd: '000', bidClsfNo: '1', bidPrgrsOrd: '001' }, rsvePrceList: [],
    });
    return success({ dlPstL: [] });
  });
  await collectOpeningResult(openingKey, queries);
  await collectOpeningResult(openingKey, queries);
  await collectOpeningResult(nextKey, makeQueries(nextKey));
  assert.deepEqual(reviews.sort(), [['001', '1'], ['001', '2'], ['002', '1'], ['002', '2']]);
  const entries = async (key) => (await repository.findOpeningResult(key)).results;
  const first = (await entries(openingKey))[0].qualificationReview;
  assert.equal(first.judgmentResponse.qlemRsltJdgmntList[0].grpNm, '업체-001-1');
  assert.equal((await entries(nextKey))[0].qualificationReview.judgmentResponse.qlemRsltJdgmntList[0].grpNm, '업체-002-1');
  assert.equal((await entries(openingKey))[1].qualificationReview, null);
  assert.equal((await entries(openingKey))[2].qualificationReview, undefined);

  failure = 'error';
  await assert.rejects(collectOpeningResult(openingKey, queries, true), (error) =>
    error.errors.length === 1 && error.errors[0].message === '적격심사결과 조회 실패');
  assert.deepEqual((await entries(openingKey))[0].qualificationReview, first);
  assert.equal((await entries(openingKey))[0].detail.bidInfo.bidPbancNm, '새 공고');
  assert.equal(reviews.filter(([ord, clsf]) => ord === '001' && clsf === '2').length, 2);

  const beforeMaintenance = await repository.findOpeningResult(openingKey);
  failure = 'maintenance';
  await assert.rejects(collectOpeningResult(openingKey, queries, true), (error) => Boolean(findMaintenance(error)));
  assert.deepEqual(await repository.findOpeningResult(openingKey), beforeMaintenance);
});

test('연기공고의 HTTP 200 점검 HTML은 다른 공지 오류보다 우선하며 개찰차수를 보존한다', async (t) => {
  const noticeKey = { number: 'R26BK00000002', revision: '000' };
  await repository.save({ ...noticeKey, title: '저장된 공고', collectedAt, payload: {} });
  const openingKey = { ...noticeKey, openingRevision: '001' };
  const query = { ...openingKey, classification: '1', businessCode: '업130020' };
  const previous = {
    ...openingKey, collectedAt, results: [{ query, detail: { prcsRsn: '기존 결과' } }],
  };
  await repository.saveOpeningResult(previous);
  let postponementCalls = 0;
  mockFetch(t, async (path, options) => {
    if (path === '/') return session();
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectOnbsRsltFbid.do')) {
      return success({ result: { bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: '새 결과' } } });
    }
    if (path.endsWith('/selectRsvePrceInfo.do')) {
      return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    assert.ok(path.endsWith('/selectNtcPstList.do'), path);
    // 같은 API 경로에서 1182는 연기공고, 1727은 분류별 개찰 공지에 해당한다.
    if (input.dlPstM.clsfPritmSqno === '1182') {
      postponementCalls++;
      // 일반 오류가 먼저 완료돼도 나중에 확인한 점검이 우선해야 한다.
      await new Promise(setImmediate);
      return maintenancePage();
    }
    assert.equal(input.dlPstM.clsfPritmSqno, '1727');
    return new Response(null, { status: 500 });
  });

  const response = await postOpeningResults(new Request('http://localhost', { method: 'POST' }), {
    params: Promise.resolve(noticeKey),
  });
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.equal(result.code, 'g2b_maintenance');
  assert.deepEqual(result.failedRevisions, ['001']);
  assert.equal(postponementCalls, 1);
  assert.deepEqual(await repository.findOpeningResult(openingKey), previous);
});

test('미저장 공고의 전체 수집 결과를 개찰 요청에 공유하고 차수별 성공과 실패를 반환한다', async (t) => {
  const fetchedNotices = [];
  const fetchedOpenings = [];
  let failSecond = true;
  t.mock.method(console, 'error', () => {});
  mockFetch(t, async (path, options) => {
    if (path === '/') return session();
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectItemAnncMngV.do')) {
      const { bidPbancNo, bidPbancOrd, scsbdMthdCd } = input.dmItemMap;
      if (bidPbancNo === 'R26BK00000699') {
        return success({ dmItemMap: { bidPbancNo, bidPbancOrd, bidPbancNm: '관련 공고' } });
      }
      fetchedNotices.push({ bidPbancNo, scsbdMthdCd });
      await new Promise(setImmediate);
      return success({
        dmItemMap: {
          bidPbancNo, bidPbancOrd, bidPbancNm: '새 공고', prcmBsneSeCd: '03', relaPbancNo: 'R26BK00000699-000',
        },
        dlBidBasePgstL: bidPbancNo === 'R26BK00000023' ? [] : ['001', '002'].map((bidPrgrsOrd) => ({
          bidPbancNo, bidPbancOrd, bidPrgrsOrd, bidClsfNo: '1', bidPgstCd: '입160005',
        })),
      });
    }
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/selectRsvePrceInfo.do')) {
      return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    assert.ok(path.endsWith('/selectOnbsRsltFbid.do'), path);
    const detail = input.dlSrchOnbsRsltBidInM;
    fetchedOpenings.push(detail.bidPrgrsOrd);
    if (detail.bidPbancNo === 'R26BK00000024' && detail.bidPrgrsOrd === '002') return maintenancePage();
    if (failSecond && detail.bidPrgrsOrd === '002') return new Response(null, { status: 500 });
    return success({ result: { bidPrgrs: detail } });
  });
  const requestOpening = (number, body) => postOpeningResults(
    new Request('http://localhost', { method: 'POST', body }),
    { params: Promise.resolve({ number, revision: '000' }) },
  );
  const body = JSON.stringify({ methodCode: 'METHOD' });
  const responses = await Promise.all([requestOpening('R26BK00000021', body), requestOpening('R26BK00000021', body)]);
  const ids = await Promise.all(responses.map(async (response) => {
    assert.equal(response.status, 202);
    return (await response.json()).jobId;
  }));
  assert.equal(ids[0], ids[1]);
  await drainNoticeJobs();
  for (const id of ids) {
    const job = await queue.get(id);
    assert.equal(job.status, 'retry_wait');
    const result = job.result;
    assert.equal(result.noticeSaved, true);
    assert.deepEqual(result.targetRevisions, ['001', '002']);
    assert.deepEqual(result.succeededRevisions, ['001']);
    assert.deepEqual(result.failedRevisions, ['002']);
  }
  assert.deepEqual(fetchedNotices, [{ bidPbancNo: 'R26BK00000021', scsbdMthdCd: 'METHOD' }]);
  assert.deepEqual(fetchedOpenings.sort(), ['001', '002']);
  assert.ok(await repository.find({ number: 'R26BK00000021', revision: '000' }));

  failSecond = false;
  assert.equal((await requestOpening('R26BK00000021')).status, 200);
  assert.equal(fetchedNotices.length, 1);
  assert.deepEqual(fetchedOpenings.slice(2).sort(), ['001', '002']);
  assert.equal((await acceptedJob(await requestOpening('R26BK00000022'))).status, 'succeeded');

  const absent = await acceptedJob(await requestOpening('R26BK00000023'));
  assert.equal(absent.status, 'retry_wait');
  assert.equal(absent.result.noticeSaved, true);
  const deferred = await acceptedJob(await requestOpening('R26BK00000024'));
  assert.equal(deferred.status, 'pending');
  const result = deferred.result;
  assert.equal(result.noticeSaved, false);
  assert.deepEqual(result.succeededRevisions, ['001']);
  assert.deepEqual(result.failedRevisions, ['002']);
  assert.equal(await repository.find({ number: 'R26BK00000024', revision: '000' }), null);
  assert.equal((await requestOpening('OPEN-BAD', '{"methodCode":2}')).status, 400);
  assert.ok(!fetchedNotices.some(({ bidPbancNo }) => bidPbancNo === 'OPEN-BAD'));
});

test('세션 발급과 다운로드 메타데이터의 점검을 감지한다', async (t) => {
  const calls = mockFetch(t, () => maintenancePage());
  await assert.rejects(collectOrderPlan('SESSION1'), G2bMaintenanceError);
  assert.equal(calls.mock.callCount(), 1);

  await repository.saveOrderPlan({
    number: 'DOWNLOAD1', collectedAt,
    payload: { dlOderPlanM: { oderPlanUntyAtchFileNo: group } },
    attachments: { dlUntyAtchFileL: [{
      untyAtchFileNo: group, atchFileSqno: 1, orgnlAtchFileNm: '공개.pdf', scrnIndtYn: 'Y',
    }] },
  });
  const response = await getOrderPlanAttachment(new Request('http://localhost'), {
    params: Promise.resolve({ number: 'DOWNLOAD1', seq: '1' }),
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'g2b_maintenance');
  assert.equal(calls.mock.callCount(), 2);
});

test('사전규격·개찰결과·계약현황은 원본 통화와 업무별 날짜를 사용한다', async () => {
  const attempts = repository.collectionAttempts;
  const lists = {
    'prior-specs': [attempts.priorSpecList, parsePriorSpecListQuery],
    'opening-results': [attempts.openingResultList, parseOpeningResultListQuery],
    contracts: [attempts.contractList, parseContractListQuery],
  };
  const page = async (section, params) => {
    const [list, parse] = lists[section];
    return await list.page(parse(params, await list.businesses()));
  };
  for (const [number, code] of [['TESTSPECWON', '01'], ['TESTSPECUSD', '02']]) {
    await repository.savePriorSpec({ number, collectedAt, payload: { dlBfSpecM: {
      bfSpecRegNo: number, bfSpecNm: '검증 사전규격', prcmBsneSeCd: code, dmstUntyGrpNm: '검증기관',
      specRlsDt: '2026/11/06 09:00', alotBgtPrspAmt: 500,
    } } });
  }
  const specQuery = { field: 'agency', q: '검증기관', dateTo: '2026-11-06' };
  assert.deepEqual((await page('prior-specs', { ...specQuery, budgetFrom: '0' })).rows.map(({ number }) => number), ['TESTSPECWON']);
  assert.deepEqual((await page('prior-specs', { ...specQuery, budgetUsdTo: '500' })).rows.map(({ number }) => number), ['TESTSPECUSD']);
  assert.equal((await page('prior-specs', { ...specQuery, budgetFrom: '0', budgetUsdTo: '500' })).counts.total, 2);

  const number = 'TESTOPENING';
  const revision = '000';
  for (const openingRevision of ['001', '002']) {
    const query = { number, revision, openingRevision, businessCode: '03', classification: '001' };
    await repository.saveOpeningResult({ number, revision, openingRevision, collectedAt, results: [
      { query, detail: { bidInfo: { bidPbancNm: '검증 개찰', dmstNm: '검증기관', realOnbsDt: '2026/11/03 10:00' } } },
      { query: { ...query, classification: '002' }, detail: openingRevision === '001'
        ? { bidInfo: { dmstNm: '검증기관', realOnbsDt: '2026/11/05 10:00' } }
        : { onbsPrnmntDt: '2026/11/09 10:00' } },
    ] });
  }
  const openingQuery = { field: 'number', q: number, business: '03' };
  assert.deepEqual((await page('opening-results', { ...openingQuery, dateFrom: '2026-11-05' })).rows.map(({ openingRevision }) => openingRevision), ['001']);
  assert.deepEqual((await page('opening-results', { ...openingQuery, dateFrom: '2026-11-06' })).rows, []);
  assert.equal((await page('opening-results', { field: 'agency', q: '검증기관' })).counts.total, 2);

  for (const [number, date] of [['TESTCTRT1', '20261109'], ['TESTCTRT2', '20261108']]) {
    await repository.saveContract({ number, revision: '00', collectedAt, companies: [], services: [], items: [],
      detail: { ctrtNm: '검증 계약', ctrtView: number, dmstUntyGrpNm: '검증기관', prcmBsneSeCd: '05', frstCtrtDt: date },
    });
  }
  const contractQuery = { field: 'agency', q: '검증기관', business: '05', dateTo: '2026-11-09', sort: 'date-asc' };
  assert.deepEqual((await page('contracts', contractQuery)).rows.map(({ number }) => number), ['TESTCTRT2', 'TESTCTRT1']);
  assert.deepEqual((await page('contracts', { ...contractQuery, status: 'uncollected' })).counts, { total: 2, collected: 2, uncollected: 0 });
});

test('계약요청 세부품명은 표시되는 모든 물품 행에서 검색한 뒤 요청 단위로 페이지를 나눈다', async () => {
  const list = repository.collectionAttempts.contractRequestList;
  for (let index = 1; index <= 17; index++) {
    await repository.saveContractRequest({
      number: 'TESTREQ' + String(index).padStart(2, '0'), revision: '000', collectedAt,
      detail: {
        bizNm: '검증 요청 ' + index, bizNo: 'RECEIPT' + index, dmstUntyGrpNm: '계약요청 검증기관',
        inptDt: index === 16 ? '2026-11-02 12:00:00' : '2026-11-01 09:00:00',
        prcmBsneAreaCd: index === 17 ? '조070003' : '조070002',
        prcmBsneAreaNm: index === 17 ? '기술용역' : '일반용역',
      },
      items: [{ dtlsPrnm: '다른 물품' }, { dtlsPrnm: '검증 &amp; 물품' }, { dtlsPrnm: '검증 &amp; 물품 추가' }],
    });
  }
  const page = async (params) => await list.page(parseContractRequestListQuery(params, await list.businesses()));
  const item = { field: 'item', q: '검증 & 물품' };
  const first = await page(item);
  assert.deepEqual(first.counts, { total: 16, collected: 16, uncollected: 0 });
  assert.equal(first.rows.length, 15);
  assert.equal(first.rows[0].number, 'TESTREQ16');
  assert.deepEqual((await page({ ...item, page: '2' })).rows.map(({ number }) => number), ['TESTREQ15']);
  assert.equal((await page({ ...item, writtenTo: '2026-11-01', business: '일반용역' })).counts.total, 15);
  assert.equal((await page({ ...item, business: '기술용역' })).counts.total, 0);
  assert.equal((await page({ field: 'agency', q: '계약요청 검증기관' })).counts.total, 17);
  assert.deepEqual((await page({ field: 'number', q: 'RECEIPT16' })).rows.map(({ number }) => number), ['TESTREQ16']);
  assert.deepEqual((await page({ field: 'number', q: 'TESTREQ16 / 000' })).rows.map(({ number }) => number), ['TESTREQ16']);
  assert.equal((await page({ q: '검증 요청 17', sort: 'title-desc' })).rows[0].number, 'TESTREQ17');
});

test('발주계획은 업무별 원화 예산과 검색 조건을 전체 결과에 적용한 뒤 페이지를 조회한다', async () => {
  const { collectionAttempts: attempts } = repository;
  const plans = attempts.orderPlanList;
  const agency = '발주계획 검증기관';
  const save = async (number, detail) => await repository.saveOrderPlan({
    number, collectedAt, payload: { dlOderPlanM: { oderInstNm: agency, ...detail } },
  });
  for (let index = 1; index <= 16; index++) {
    save('TESTPLAN' + String(index).padStart(2, '0'), {
      bizNm: '물품 검증', prcmBsneSeCd: '01', prchsPrnmntAmt: 100,
      srvBgtAmt: 0, releaseDt: '2026/11/01 09:00',
    });
  }
  save('TESTPLANSERVICE', { bizNm: '용역 검증', prcmBsneSeCd: '03', prchsPrnmntAmt: 0, srvBgtAmt: 150, releaseDt: '202611011000' });
  save('TESTPLANFOREIGN', { itemNm: '외자 &amp; 품명', prcmBsneSeCd: '02', prchsPrnmntAmt: 100, frncCvrsPrchsPrnmntAmt: 110 });
  save('TESTPLANCONSTRUCTION', { bizNm: '공사 검증', prcmBsneSeCd: '07', newLotmSeCd: '신120002', oderSumAmt: 0, tlbkpngAmt: 120, releaseDt: '2026/11/01 08:00' });
  const failed = await attempts.start({ section: 'order-plans', number: 'TESTPLANMISSING' });
  await attempts.finish(failed, 'failed', '테스트 실패');
  const businesses = await plans.businesses();
  const query = parseOrderPlanListQuery({ field: 'agency', q: agency, business: ['01', '03', '07'], releasedFrom: '2026-11-01', releasedTo: '2026-11-01', budgetFrom: '100', budgetTo: '150' }, businesses);
  const first = await plans.page(query);
  assert.deepEqual(first.counts, { total: 18, collected: 18, uncollected: 0 });
  assert.equal(first.totalPages, 2);
  assert.equal(first.rows[0].number, 'TESTPLANSERVICE');
  assert.equal(first.rows.length, 15);
  assert.deepEqual((await plans.page({ ...query, page: 2 })).rows.map((row) => row.number), ['TESTPLAN15', 'TESTPLAN16', 'TESTPLANCONSTRUCTION']);
  assert.deepEqual((await plans.page({ ...query, status: 'uncollected' })).counts, first.counts);
  const missing = await plans.page(parseOrderPlanListQuery({ field: 'number', q: 'testplanmissing', status: 'uncollected' }, businesses));
  assert.deepEqual(missing.rows.map((row) => row.number), ['TESTPLANMISSING']);
  const title = parseOrderPlanListQuery({ q: '외자 & 품명', sort: 'title-asc' }, businesses);
  assert.deepEqual((await plans.page(title)).rows.map((row) => row.number), ['TESTPLANFOREIGN']);
  assert.deepEqual((await plans.page({ ...title, filters: { budget: { from: 0 } } })).rows, []);
  const href = new URL(orderPlanListHref('/order-plans', { ...query, page: 2 }), 'http://localhost');
  assert.equal(href.searchParams.get('page'), '2');
  assert.deepEqual(new Set(href.searchParams.getAll('business')), new Set(['01', '03', '07']));
});

test('입찰공고 조건은 페이지 조회 전에 적용하며 협정서 일정과 숨겨진 지역을 제외한다', async () => {
  const db = await testDatabase();
  try {
    await db.client.execute("INSERT INTO g2b_collection_attempts (id, section, number, revision, opening_revision, input, started_at, finished_at, status, error) VALUES (1, 'contracts', 'LEGACY-DIAGNOSTICS', '00', '', '{}', '2026-11-01', '2026-11-01', 'failed', '이전 오류')");
    const attempts = openCollectionAttempts(db);
    const [legacy] = (await attempts.overview('contracts')).failures;
    assert.equal(legacy.error, '이전 오류');
    assert.equal(legacy.diagnostics, null);
    const legacyRetry = await attempts.start({ section: 'contracts', number: legacy.number, revision: '00' });
    await attempts.finish(legacyRetry, 'failed', '새 오류', { name: 'Error', code: 'ECONNRESET' });
    assert.equal(JSON.parse((await attempts.overview('contracts')).failures[0].diagnostics).code, 'ECONNRESET');
    const scopedRepository = require('../src/server/g2b/repository/collection-repository').openG2bRepository(db);
    const insert = { run: (number, raw) => scopedRepository.save({
      ...JSON.parse(raw), number, revision: '000', collectedAt: '2026-11-01',
    }) };
    for (let index = 1; index <= 23; index++) {
      const number = 'N' + String(index).padStart(2, '0');
      await insert.run(number, JSON.stringify({
        title: index === 1 ? '공고 &#38; 검증' : number,
        payload: {
          dmItemMap: {
            dmstUntyGrpNm: index === 1 ? '테스트 수요기관' : '다른 기관',
            pbancPstgDt: '2026/11/01 09:00:00',
            alotBgtAmt: index,
            prcmBsneSeCd: index === 1 ? '03' : index === 2 ? '01' : '05',
            rgnLmtYn: [1, 4, 5].includes(index) ? 'Y' : index === 3 ? null : 'N',
            rgnLmtYnNm: index === 2 ? '해당없음' : '공고서참조',
            rgnLmtCn: index === 1 ? '[서울특별시][경기도]' : index === 4 ? '[부산광역시]' : index === 5 ? null : '[숨겨진 지역]',
          },
          dmItemList1: [
            { startDtNm: 'BIDPBANC_SLPRRCPTBGNGDT', startDt: '2026/11/02 09:00:00', endDtNm: 'PBANCJINTSYDD_JSAGRSBMSNDDLNDT' },
            { startDt: '202611051030', endDt: '2026/11/06 11:00:00', endDtNm: 'BIDPBANC_SLPRRCPTDDLNDT' },
          ],
        },
      }));
    }
    const failed = await attempts.start({ section: 'notices', number: 'MISSING', revision: '000', methodCode: '' });
    await attempts.finish(failed, 'failed', '테스트 실패');
    const regions = await attempts.noticeList.regions();
    assert.deepEqual(regions, ['경기도', '부산광역시', '서울특별시']);
    const businesses = await attempts.noticeList.businesses();
    const page = async (params) => await attempts.noticeList.page(parseNoticeListQuery(params, regions, businesses));
    const numbers = async (params) => (await page(params)).rows.map((row) => row.number);
    assert.deepEqual((await numbers({ field: 'agency', q: '수요기관', region: ['경기도', '서울특별시'], postedTo: '2026-11-01', submissionFrom: '2026-11-05', budgetTo: '1' })), ['N01']);
    assert.deepEqual((await numbers({ q: '& 검증' })), ['N01']);
    assert.deepEqual((await numbers({ field: 'number', q: 'missing', status: 'uncollected' })), ['MISSING']);
    assert.deepEqual((await numbers({ field: 'number', q: 'N01 - 000' })), ['N01']);
    const regionQuery = { region: ['경기도', '부산광역시'], sort: 'budget-asc' };
    assert.deepEqual((await numbers({ ...regionQuery, business: ['03', '01'] })), ['N01', 'N02']);
    assert.deepEqual((await numbers(regionQuery)), ['N01', 'N02', 'N04']);
    const noUncollected = (await page({ ...regionQuery, status: 'uncollected', page: '2' }));
    assert.deepEqual(noUncollected.counts, { total: 3, collected: 3, uncollected: 0 });
    assert.deepEqual(noUncollected.rows, []);
    assert.equal(noUncollected.totalPages, 0);
    for (const status of ['total', 'collected', 'uncollected']) {
      assert.deepEqual((await page({ status, field: 'number', q: '000' })).counts, { total: 24, collected: 23, uncollected: 1 });
      assert.deepEqual((await page({ status, field: 'number', q: '존재하지 않음' })).counts, { total: 0, collected: 0, uncollected: 0 });
    }
    assert.deepEqual((await numbers({ submissionTo: '2026-11-02' })), []);
    assert.deepEqual((await numbers({ sort: 'budget-desc', page: '2' })), ['N08', 'N07', 'N06', 'N05', 'N04', 'N03', 'N02', 'N01', 'MISSING']);
    assert.equal((await page({ page: '999' })).page, 2);
    for (const sort of ['posted-asc', 'submission-asc', 'deadline-desc', 'title-asc', 'budget-asc']) {
      assert.equal((await page({ sort })).rows.length, 15);
    }
    const query = parseNoticeListQuery({ field: 'agency', q: '기관', region: regions, business: '03', page: '2', sort: 'deadline-asc' }, regions, businesses);
    const href = new URL(noticeListHref('/notices', query), 'http://localhost');
    assert.equal(href.searchParams.get('page'), '2');
    assert.equal(href.searchParams.get('sort'), 'deadline-asc');
    assert.equal(href.searchParams.get('business'), '03');
    assert.deepEqual(href.searchParams.getAll('region'), regions);
    await insert.run('R26BK01792130', JSON.stringify({
      title: '기타 공고',
      payload: { dlUntyBidPbancM: {
        prcmBsneSeCd: '09', dmstNm: '기타 수요기관', pbancPstgDt: '202610260900',
        slprRcptBgngDt: '202610270900', slprRcptDdlnDt: '202611040900', bgtAmt: '1000',
      } },
    }));
    const updatedBusinesses = await attempts.noticeList.businesses();
    assert.ok(updatedBusinesses.some(({ value, label }) => value === '09' && label === '기타'));
    const etc = await attempts.noticeList.page(parseNoticeListQuery({
      business: '09', field: 'agency', q: '기타 수요기관', postedTo: '2026-10-26',
      submissionFrom: '2026-10-27', budgetFrom: '1000', sort: 'deadline-asc',
    }, regions, updatedBusinesses));
    assert.deepEqual(etc.rows.map(({ number, businessCode }) => [number, businessCode]), [['R26BK01792130', '09']]);
    const mockKinds = [
      '모의공고&#40;등록공고&#41;', '모의공고&#40;변경공고&#41;',
      '모의공고&#40;재공고&#41;', ' 모의공고 ', '모의공고(등록공고)',
    ];
    for (let index = 0; index < 20; index++) {
      await insert.run('RMOCK' + index, JSON.stringify({ title: '테스트 공고', payload: {
        dmItemMap: {
          pbancKndNm: mockKinds[index % mockKinds.length], prcmBsneSeCd: '02',
          rgnLmtYn: 'Y', rgnLmtCn: '[광주광역시]', alotBgtAmt: 1000,
        },
      } }));
    }
    await insert.run('TREGULAR', JSON.stringify({ title: '테스트 공고', payload: {
      dmItemMap: { pbancKndNm: '일반공고', alotBgtAmt: 999 },
    } }));
    const publicOptions = { excludeMockNotices: true };
    const list = attempts.noticeList;
    assert.ok((await list.regions()).includes('광주광역시'));
    assert.ok((await list.businesses()).some(({ value }) => value === '02'));
    assert.ok(!(await list.regions(publicOptions)).includes('광주광역시'));
    assert.ok(!(await list.businesses(publicOptions)).some(({ value }) => value === '02'));
    const publicQuery = parseNoticeListQuery({ status: 'collected', sort: 'budget-desc' }, [], []);
    assert.equal((await list.page(publicQuery)).totalPages, 3);
    const publicPage = await list.page(publicQuery, publicOptions);
    assert.deepEqual(publicPage.counts, { total: 26, collected: 25, uncollected: 1 });
    assert.equal(publicPage.totalPages, 2);
    assert.ok(publicPage.rows.some(({ number }) => number === 'TREGULAR'));
    assert.ok((await list.page({ ...publicQuery, page: 2 }, publicOptions)).rows.some(({ number }) => number === 'N01'));
    assert.deepEqual((await list.page(parseNoticeListQuery({ q: '테스트 공고' }, [], []), publicOptions))
      .rows.map(({ number }) => number), ['TREGULAR']);
  } finally {
    db.client.close();
  }
});

test('수집 이력에서 네트워크 하위 원인과 각각의 스택을 확인한다', async () => {
  const { trackCollectionAttempt } = require('../src/features/collect-g2b/api/collection-attempt');
  const { postG2b } = require('../src/features/collect-g2b/api/request');
  const target = { section: 'contracts', number: 'DIAGNOSTICS-RESET', revision: '00' };
  const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', syscall: 'read' });
  const error = new TypeError('fetch failed', { cause });
  await assert.rejects(
    trackCollectionAttempt(target, () => postG2b('/test.do', 'test', {}, async () => { throw error; })),
    error,
  );
  const attempt = (await repository.collectionAttempts.overview('contracts')).failures.find(({ number }) => number === target.number);
  const diagnostics = JSON.parse(attempt.diagnostics);
  assert.equal(diagnostics.request.path, '/test.do');
  assert.equal(diagnostics.cause.code, 'ECONNRESET');
  assert.match(diagnostics.stack, /TypeError: fetch failed/);
  assert.match(diagnostics.cause.stack, /Error: read ECONNRESET/);
});

test('관리자 목록은 업무 오류, HTTP 오류, JSON 파싱 진단을 접힌 아코디언으로 제공한다', async () => {
  const { createElement } = require('react');

  const { CollectionFailureDetails } = require('../src/_pages/admin/g2b/ui/CollectionFailureDetails');
  const { trackCollectionAttempt } = require('../src/features/collect-g2b/api/collection-attempt');
  const { postG2b } = require('../src/features/collect-g2b/api/request');
  const cases = [
    [Response.json({ ErrorCode: 'E-42', ErrorMsg: '품목 조회 권한 없음. Authorization: Bearer secret-value' }), 200, '나라장터 업무 응답'],
    [new Response('<html>raw-private-body</html>', { status: 503 }), 503, 'HTTP 응답'],
    [new Response('{"number": raw-private-body}', { headers: { 'Content-Type': 'application/json' } }), 200, 'JSON 해석'],
    [new Response('{"number":"raw-private-body"}_', { headers: { 'Content-Type': 'application/json' } }), 200, 'JSON 해석'],
  ];
  for (const [index, [response, status, step]] of cases.entries()) {
    const target = { section: 'contracts', number: 'DIAGRESPONSE' + index, revision: '00' };
    await assert.rejects(trackCollectionAttempt(target, () => postG2b('/test.do', 'test', {}, async () => response)));
    const query = parseContractListQuery({ status: 'uncollected', field: 'number', q: target.number }, []);
    const row = (await repository.collectionAttempts.contractList.page(query)).rows.find(({ number }) => number === target.number);
    const diagnostic = JSON.parse(row.diagnostics);
    assert.equal(diagnostic.step, step);
    assert.equal(diagnostic.response.status, status);
    assert.doesNotMatch(row.diagnostics, /secret-value|raw-private-body/);
    const html = await renderMarkup(createElement(CollectionFailureDetails, { diagnostics: row.diagnostics }));
    const [, triggerAttributes] = html.match(/<button\b([^>]*)>원인 보기/) ?? [];
    assert.ok(triggerAttributes, '원인 보기 버튼이 있어야 한다');
    assert.match(triggerAttributes, /\baria-expanded="false"/);
    const [, triggerId] = triggerAttributes.match(/\sid="([^"]+)"/) ?? [];
    assert.ok(triggerId, '원인 보기 버튼에 패널이 참조할 ID가 있어야 한다');
    const panel = html.match(/<div\b[^>]*\brole="region"[^>]*>/)?.[0] ?? '';
    assert.ok(panel.includes(`aria-labelledby="${triggerId}"`));
    assert.match(panel, /\bhidden=""/);
    assert.doesNotMatch(html, /스택 보기/);
    assert.ok(diagnostic.stack);
    if (index === 0) {
      assert.equal(diagnostic.response.errorCode, 'E-42');
      assert.match(diagnostic.response.errorMessage, /품목 조회 권한 없음/);
    } else if (index === 1) {
      assert.equal(diagnostic.response.errorMessage, undefined);
    } else {
      assert.equal(diagnostic.name, 'SyntaxError');
      assert.equal(diagnostic.details?.['오류 위치'], index === 3 ? 29 : undefined);
    }
  }
});

test('계약현황의 응답 키 불일치와 실제 SQLite 저장 오류를 기록한다', async (t) => {
  const { collectContract } = require('../src/features/collect-g2b/server');
  const key = { number: 'DIAG-SQLITE', revision: '00' };
  let number = 'DIAG-OTHER';
  mockFetch(t, () => success({
    dlCtrtMngLstM: { ctrtNo: number, ctrtChgOrd: 0 },
    dlCtrtEtpsLstL: [], dlCtrtEtpsSvsLstL: [], dlCtrtItemLstL: [],
  }));
  const latest = async () => JSON.parse((await repository.collectionAttempts.overview('contracts')).failures
    .find((row) => row.number === key.number).diagnostics);
  await assert.rejects(collectContract(key, true));
  assert.equal((await latest()).details['기대한 번호'], key.number);
  assert.equal((await latest()).details['응답 번호'], number);

  number = key.number;
  await db.client.executeMultiple(`CREATE TRIGGER diagnostic_contract_failure BEFORE INSERT ON contracts
    WHEN NEW.number = 'DIAG-SQLITE' BEGIN SELECT RAISE(ABORT, 'diagnostic constraint'); END;`);
  try {
    await assert.rejects(collectContract(key, true), /diagnostic constraint/);
    const diagnostic = await latest();
    assert.equal(diagnostic.step, '저장소 계약현황 저장');
    assert.equal(diagnostic.code, 'SQLITE_CONSTRAINT');
    assert.equal(typeof diagnostic.errcode, 'number');
    assert.match(diagnostic.stack, /diagnostic constraint/);
  } finally {
    await db.client.executeMultiple('DROP TRIGGER diagnostic_contract_failure');
  }
});

test('진단 이력 저장도 실패하면 두 원인을 기록하고 원래 예외를 전달한다', async (t) => {
  const { trackCollectionAttempt } = require('../src/features/collect-g2b/api/collection-attempt');
  const target = { section: 'contracts', number: 'DIAGHISTORYFAIL', revision: '00' };
  const collectError = new Error('connection reset');
  const finishError = new Error('history write failed');
  t.mock.method(repository.collectionAttempts, 'finish', () => { throw finishError; });
  const log = t.mock.method(console, 'error', () => {});
  await assert.rejects(trackCollectionAttempt(target, async () => { throw collectError; }), (error) => error === collectError);
  assert.equal(log.mock.callCount(), 1);
  const args = log.mock.calls[0].arguments;
  assert.equal(args[4].message, collectError.message);
  assert.equal(args[5].message, finishError.message);
});

test('큐 관리 API가 실행 중 수동 중단 요청을 저장하고 등록 오류는 503으로 반환한다', async (t) => {
  const { GET, PATCH } = require('../app/api/g2b/notice-queue/route');
  const response = await postNotice(noticeRequest());
  assert.equal(response.status, 202);
  const { jobId } = await response.json();
  assert.equal((await queue.claim(Date.now())).id, jobId);
  const pause = await PATCH(new Request('http://localhost', { method: 'PATCH', body: '{"manual":true}' }));
  assert.equal(pause.status, 204);
  assert.equal((await (await GET()).json()).active, jobId);
  assert.equal((await (await GET()).json()).manual, true);
  const read = (query) => GET(new Request('http://localhost/?' + query));
  const summary = await (await read('view=summary')).json();
  assert.equal(summary.currentJob.id, jobId);
  assert.equal(summary.counts.running, 1);
  assert.deepEqual((await (await read('page=1')).json()).jobs, []);
  assert.deepEqual((await (await read('kind=failed&page=1')).json()).jobs, []);
  assert.equal((await read('kind=unknown&page=1')).status, 400);
  assert.equal((await read('page=0')).status, 400);
  await queue.finish(jobId, { kind: 'success', related: [], result: {} }, Date.now());
  assert.equal((await (await GET()).json()).active, null);
  assert.equal((await (await read('view=summary')).json()).currentJob, null);
  assert.equal((await (await read('page=2')).json()).jobs[0].id, jobId);
  const failure = await postNotice(noticeRequest());
  assert.equal(failure.status, 202);
  await queue.setManual(false);
  const failedJob = await queue.claim(Date.now());
  await queue.finish(failedJob.id, { kind: 'internal_error', error: '테스트 실패' }, Date.now());
  const failedPage = await (await read('kind=failed&page=1')).json();
  assert.deepEqual(failedPage.jobs.map(({ id, status }) => [id, status]), [[failedJob.id, 'failed']]);

  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(queue, 'enqueue', () => { throw new Error('DB 쓰기 실패'); });
  assert.equal((await postNotice(noticeRequest())).status, 503);
  const entry = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(entry.operation, 'enqueue');
  assert.equal(entry.diagnostic.message, 'DB 쓰기 실패');
});

test('기초금액과 전용 공지를 공고 수집 시 저장하고 재수집 실패 및 정상 제거를 구분한다', async (t) => {
  const input = { number: 'R26BK01789731', revision: '000', methodCode: '' };
  const identity = { bidPbancNo: input.number, bidPbancOrd: input.revision };
  const postKey = { bbsNo: 'R23AB00000204', pstNo: '17211' };
  const group = '12345678-1234-1234-1234-123456789abc';
  const attachment = { untyAtchFileNo: group, atchFileSqno: '1', scrnIndtYn: 'Y',
    dwnldPrmsYn: 'Y', orgnlAtchFileNm: '공지.hwp', atchFilePathNm: '/data/Attachfiles/public/notice.hwp' };
  const baseResult = {
    bidInfo: { ...identity, prcmBsneSeCd: '01', bidPbancNm: '테스트 기초금액' },
    baseEstiPrice: {}, listBaseEstiPrice: [{ ...identity, bidClsfNo: '1', bsamt: 28600000 }],
  };
  let hideButton = false;
  let failBase = false;
  let omitPost = false;
  let baseCalls = 0;
  t.mock.method(console, 'error', () => {});
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    const body = JSON.parse(options.body);
    if (path.endsWith('/selectItemAnncMngV.do')) return success({
      dmItemMap: { ...baseResult.bidInfo, pnprDcsnMthoCd: hideButton ? '예050001' : '예050003' },
      dmItemBaseAmtList: [{ baseAmt: 28600000 }],
    });
    if (path.endsWith('/selectBaseAmtDtlPopup.do')) {
      baseCalls++;
      assert.deepEqual(body.dlBsisAmtM, { ...identity, sign: '', sign2: '', sign3: '' });
      return failBase ? new Response(null, { status: 502 }) : success({ result: baseResult });
    }
    if (path.endsWith('/selectNtcPstList.do')) {
      const map = body.dlPstM;
      if (!map.clsfPritmSqno) return success({ dlPstL: [] });
      assert.deepEqual(map, { bbsNo: postKey.bbsNo, clsfPritmSqno: '1721', odn1ColCn: input.number, odn2ColCn: input.revision });
      return success({ dlPstL: omitPost ? [] : [{ ...postKey, pstNm: '기초금액 안내' }] });
    }
    if (path.endsWith('/selectPst.do')) return success({ dlPstM: { ...postKey, untyAtchFileNo: group } });
    if (path.endsWith('/selectPstCn.do')) return success({ dlPstCnM: { ...postKey, bulkPstCn: '<p>안내</p>' } });
    if (path.endsWith('/selectUntyAtchFileList.do')) return success({ dlUntyAtchFileL: [attachment] });
    assert.fail(path);
  });
  await collectSingleNotice(input);
  const saved = await repository.find(input);
  assert.deepEqual(saved.baseAmount.detail.result, baseResult);
  assert.equal(saved.posts.entries.length, 0);
  assert.equal(saved.baseAmount.posts.entries[0].body.dlPstCnM.bulkPstCn, '<p>안내</p>');

  const { downloadNoticePost } = require('../src/features/download-g2b-attachment/server/notice-post-handler');
  // 조회 워커의 SQLite에 있는 원본만 첨부 다운로드에 사용한다.
  const download = (source) => downloadNoticePost(
    new Request('http://localhost/post-download?' + new URLSearchParams({ ...postKey, seq: '1', ...source })),
    { params: Promise.resolve(input) },
  );
  assert.equal((await download({ source: 'base-amount' })).status, 302);
  assert.equal((await download()).status, 404);

  failBase = true;
  omitPost = true;
  await collectSingleNotice(input, true);
  const retried = await repository.find(input);
  assert.deepEqual(retried.baseAmount.detail.result, baseResult);
  assert.deepEqual(retried.baseAmount.retained, ['detail']);
  assert.equal(retried.baseAmount.posts.entries.length, 0);
  assert.equal((await download({ source: 'base-amount' })).status, 404);

  hideButton = true;
  await collectSingleNotice(input);
  assert.equal((await repository.find(input)).baseAmount, undefined);
  assert.equal(baseCalls, 2);
});

/** 관계 SQL만 실패하면 여섯 관리자 상세의 기존 마크업이 유지되는지 검증한다. */
test('관계 조회 오류는 관리자 상세 여섯 곳의 원본과 기존 링크를 가리지 않는다', async (t) => {
  // 원본 공고, 발주계획, 사전규격, 계약요청, 계약 및 개찰결과를 준비한다.
  const plan = { number: 'FALLBACK-PLAN', collectedAt, payload: { dlOderPlanM: { bizNm: '확인용 발주계획' } } };
  const spec = { number: 'FALLBACK-SPEC', collectedAt, payload: { dlBfSpecM: { bfSpecNm: '확인용 사전규격', oderPlanNo: plan.number } } };
  const key = { number: 'FALLBACK-NOTICE', revision: '000' };
  const related = { number: 'FALLBACK-RELATED', revision: '000' };
  const contract = { number: 'FALLBACK-CONTRACT', revision: '00', collectedAt, detail: { ctrtNm: '확인용 계약' }, companies: [], services: [], items: [] };
  const request = { number: 'FALLBACK-REQUEST', revision: '000', collectedAt, detail: { bizNm: '확인용 계약요청' }, items: [] };
  await repository.saveOrderPlan(plan);
  await repository.savePriorSpec(spec);
  await repository.saveContract(contract);
  await repository.saveContractRequest(request);
  await repository.save({ ...key, collectedAt, title: '확인용 입찰공고', payload: { dmItemMap: {
    bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '확인용 입찰공고',
    oderPlanNo: plan.number, relaPbancNo: related.number + '-000',
  } } });
  await repository.save({ ...related, collectedAt, title: '확인용 관련 공고', payload: { dmItemMap: {
    bidPbancNo: related.number, bidPbancOrd: related.revision, bidPbancNm: '확인용 관련 공고',
  } } });
  await repository.saveOpeningResult({ ...key, openingRevision: '001', collectedAt, results: [] });

  // 기존 표시를 기준으로 비교하며 오류는 PostgreSQL 관계 조회문에만 주입한다.
  const cases = [
    ['order-plans', 'OrderPlanDetailPage', { number: plan.number }],
    ['prior-specs', 'PriorSpecDetailPage', { number: spec.number }],
    ['notices', 'NoticeDetailPage', key],
    ['contract-requests', 'ContractRequestDetailPage', request],
    ['contracts', 'ContractDetailPage', contract],
    ['opening-results', 'OpeningResultDetailPage', key],
  ];
  const { DatabaseError } = require('pg');
  const failure = Object.assign(new DatabaseError('relation missing', 0, 'error'), { code: '42P01' });
  const prepare = db.prepare.bind(db);
  const log = t.mock.method(console, 'error', () => {});
  const { createElement } = require('react');
  /**
   * 페이지 본문을 브라우저 라우터가 필요한 이동·수집 컨트롤과 분리해 렌더링한다.
   * @param element 관리자 페이지가 반환한 요소.
   * @returns 원본과 관련 링크를 포함한 상세 본문 HTML.
   */
  function renderBody(element) {
    // 업무별 원본 속성으로 실제 상세 본문 컴포넌트를 찾는다.
    const body = element.props.children.find(({ props } = {}) =>
      props && ['plan', 'spec', 'notice', 'contract', 'contractRequest', 'results'].some((key) => key in props));
    return renderMarkup(createElement(body.type, { ...body.props, actions: undefined, renderActions: undefined }));
  }
  for (const [section, component, params] of cases) {
    // 정상 렌더링으로 원본과 기존 링크가 들어 있는 비교 기준을 확보한다.
    const page = require('../src/_pages/admin/g2b/' + section + '/ui/' + component)[component];
    const expected = await renderBody(await page({ params: Promise.resolve(params) }));
    assert.ok(expected.includes(params.number));
    // 발주계획의 기존 원본 공고 조회와 공고의 관련 상세 확인이 실제 링크를 제공하는지 검증한다.
    if (section === 'order-plans') assert.ok(expected.includes('/admin/g2b/notices/FALLBACK-NOTICE/000'));
    if (section === 'notices') assert.ok(expected.includes('/admin/g2b/notices/FALLBACK-RELATED/000'));
    // 방언과 관계 SQL 결과만 흉내 내고 페이지의 다른 SQL은 그대로 실행한다.
    const dialect = t.mock.getter(db, 'dialect', () => 'postgres');
    const query = t.mock.method(db, 'prepare', (sql) => sql.includes('g2b_work_relations')
      ? { all: async () => { throw failure; } }
      : prepare(sql));
    try {
      const actual = await renderBody(await page({ params: Promise.resolve(params) }));
      assert.equal(actual, expected, section);
      const [label, diagnostic] = log.mock.calls.at(-1).arguments;
      assert.equal(label, '[나라장터 관계 조회]');
      assert.equal(diagnostic.section, section);
      assert.equal(diagnostic.number, params.number);
      assert.equal(diagnostic.sqlState, '42P01');
    } finally {
      // 후속 상세의 기준 렌더링은 다시 원래 SQLite 경로를 사용한다.
      query.mock.restore();
      dialect.mock.restore();
    }
  }
});

/**
 * 재현 공고의 공사 상세 요청과 원본 저장을 확인한다.
 * @param t 나라장터 조회를 대체하는 테스트 컨텍스트.
 */
test('공사 업무진행 행으로 공사 전용 상세를 수집한다', async (t) => {
  // HAR에서 확인한 공고 식별자, 업무구분, 낙찰방법과 응답 배열을 재현한다.
  const key = { number: 'R26BK01863588', revision: '000' };
  // 화면에서 공사 응답으로 구별할 수 있도록 전용 A 정보와 진행 목록을 제공한다.
  const payload = {
    dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '07', bidPbancNm: '공사 공고',
      lcrtTyCd: '계040002', aamtInfoYn: 'N', stdCtrtMthdCd: '계030004', pnprDcsnMthoCd: '예050002', lisBidYn: 'N' },
    dmAamtMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '07', aamtinfosumamt: 0 },
    dmItemList1: [{ ord: 1, subject: '입찰서 제출' }],
    dmItemList3: [{ dmstUntyGrpNm: '수요기관' }],
    dmEtpsGrpList: [{ etpsUntyGrpNm: '표시 조건 확인용 업체' }],
  };
  // 다른 차수의 업무구분을 건너뛰고 일치하는 행에서 요청 값을 가져오는지 검사한다.
  mockFetch(t, (path, options) => {
    // 기존 세션과 부가 조회는 정상 빈 응답을 반환한다.
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [
      { bidPbancNo: key.number, bidPbancOrd: '001', prcmBsneSeCd: '09' },
      { ...payload.dmItemMap, scsbdMthdCd: '낙030009' },
    ] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    // 공사 원본 요청 경로와 전달 값을 확인한 뒤 상세 원본을 돌려준다.
    assert.equal(path, '/pn/pnp/pnpe/facilBidPbac/selectFacilAnncMngV.do');
    assert.deepEqual(JSON.parse(options.body).dmItemMap, {
      bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '07', scsbdMthdCd: '낙030009', currentPage: 1,
    });
    return success(payload);
  });
  // 수집 결과가 공사 원본을 보존하고 상세에 공사 진행 정보를 노출하는지 확인한다.
  const { notice } = await collectNotice(key, '');
  assert.deepEqual(notice.payload.dmAamtMap, payload.dmAamtMap);
  // HAR의 지명업체 행과 A 정보는 원본 공개 조건에 따라 숨기고 공사 수요기관 배열은 표시한다.
  const titles = getNoticeDisplay(notice.payload, notice.documents, () => undefined).map(({ title }) => title);
  assert.ok(titles.includes('입찰진행정보'));
  assert.ok(titles.includes('수요기관 담당자정보 목록'));
  assert.ok(!titles.includes('지명업체'));
  assert.ok(!titles.includes('A 정보'));
});

/**
 * 공사 상세가 원본 배열과 공개 조건을 사용하고 규격서 다운로드를 다시 검증하는지 확인한다.
 * @param t 나라장터 응답을 대체하는 테스트 컨텍스트.
 */
test('공사 상세와 전용 첨부는 원본 표시 및 다운로드 조건을 적용한다', async (t) => {
  // 재현 공고와 별개로 공개·비공개 규격서를 모두 가진 공사 픽스처를 구성한다.
  const key = { number: 'R26BK01863589', revision: '000' };
  const group = '8a2b6693-88ea-43a0-9c96-890dd66105cb';
  const detail = {
    bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '공사 전용 상세',
    prcmBsneSeCd: '07', prcmMthoSeCd: '조020001', pbancSpecUntyAtchFileNo: group, lisBidYn: 'Y',
    isPpsYn: 'Y', smitRlsPrnmntDt: '20261201100000', mindCd: 'MAIN', lcrtTyCd: '계040002',
    mindNm: '주공종', intpEvlRt: 65, aamtInfoYn: 'Y', stdCtrtMthdCd: '계030002',
  };
  // 규격서 목록은 파일 종류·순번을 제공하고 공개 상태는 다운로드 메타데이터에서도 검증한다.
  const specification = { atchFileSqno: 1, atchFileKndCd: '첨020214', orgnlAtchFileNm: '심사.pdf', untyAtchFileNo: group };
  const quantity = { ...specification, atchFileSqno: 2, atchFileKndCd: '첨020213', orgnlAtchFileNm: '내역.BID' };
  const payload = {
    dmItemMap: detail,
    dmItemList2: [{ subIntpNm: '전체 공종', subIntpEvlRt: 100 }],
    dmItemList3: [{ dmstUntyGrpNm: '수요기관', tlphNo: '0212345678' }],
    dmItemList4: [{ subIntpCd: 'MAIN', subIntpNm: '중복 주공종' }, { subIntpCd: 'SUB', subIntpNm: '부공종 항목' }],
    dmAamtMap: { bpfaaRlsYn: 'Y', bpfaaRlsDt: '20261130100000', aamtinfosumamt: 12345 },
    dmEtpsGrpList: [{ etpsUntyGrpNm: '지명 공급자' }],
    dmBidGuideReleaseM: { cstrnNm: '원본 화면 숨김' },
  };
  // 조회 직전 정책 변경과 다른 그룹의 응답을 각각 재현한다.
  let downloadFlags = { scrnIndtYn: 'Y', dwnldPrmsYn: '', untyAtchFileNo: group };
  let requestedRevision = key.revision;
  let metadataCalls = 0;
  // 지방계약법 픽스처를 국가계약법의 특례 대상 또는 제외 대상으로도 요청한다.
  let tradeCriteria;
  let tradeCriteriaCalls = 0;
  mockFetch(t, (path, options) => {
    // 목록 업무구분은 다른 차수의 업무진행 결과보다 우선한다.
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [
      { bidPbancNo: key.number, bidPbancOrd: '001', prcmBsneSeCd: '03' },
    ] });
    if (path.endsWith('/selectFacilAnncMngV.do')) return success({
      ...payload, dmItemMap: { ...detail, ...tradeCriteria, bidPbancOrd: requestedRevision },
    });
    if (path.endsWith('/getPbancAplcnPotm.do')) {
      // 국가계약법 전문 유지보수공사는 공고별 기준으로 평가비율 적용 여부를 확인한다.
      tradeCriteriaCalls++;
      assert.deepEqual(JSON.parse(options.body).dmParam, {
        bidPbancNo: key.number, bidPbancOrd: key.revision, ctrtCd: 'PNPE221', pritmVal: '0001',
      });
      return success({ result: true });
    }
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    if (path.endsWith('/selectPbancSpecUntyAtchFileList.do')) {
      assert.deepEqual(JSON.parse(options.body).dlSpecUntyAtchFileDwnldM, {
        untyAtchFileNo: group, atchFileKndCds: ['첨020214', '첨020341', '첨020213'],
      });
      return success({ dlSpecUntyAtchFileL: [specification, quantity] });
    }
    // 검증된 순번만 기존 공개 메타데이터 엔드포인트에 도달한다.
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'), path);
    metadataCalls++;
    assert.equal(JSON.parse(options.body).dlUntyAtchFileM.colNm, 'PBANC_SPEC_UNTY_ATCH_FILE_NO');
    return success({ dlUntyAtchFileL: [{ ...specification, ...downloadFlags, atchFilePathNm: '/data/Attachfiles/public/test.pdf' }] });
  });
  // 차수 검증에 실패하면 규격서 요청이나 저장을 시작하지 않는다.
  const lookup = { businessCode: '07', rawRevision: '000', registrationType: '통050002' };
  requestedRevision = '001';
  await assert.rejects(collectNotice(key, '', undefined, lookup), /상세 응답/);
  requestedRevision = '000';
  // 실제 수집 진입점과 관리자 상세를 사용해 문서의 저장 형태와 표시를 함께 검증한다.
  await collectSingleNotice({ ...key, methodCode: '낙030009', lookup });
  const saved = await repository.find(key);
  assert.deepEqual(saved.documents.construction.specifications.dlSpecUntyAtchFileL, [specification, quantity]);
  const { NoticeDetailPage } = require('../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  // 페이지의 상세 본문만 사용해 브라우저 라우터가 필요한 이동·수집 컨트롤을 제외한다.
  const { createElement } = require('react');
  const page = await NoticeDetailPage({ params: Promise.resolve(key) });
  const body = page.props.children.find(({ props } = {}) => props?.notice);
  const markup = await renderMarkup(createElement(body.type, { ...body.props, actions: undefined, renderActions: undefined }));
  assert.match(markup, /수요기관 담당자정보 목록/);
  assert.match(markup, /지명 공급자/);
  assert.match(markup, /합산금액\(A\)/);
  assert.match(markup, /12,345/);
  assert.match(markup, /입찰내역작성프로그램/);
  assert.match(markup, /source=construction-specification/);
  assert.doesNotMatch(markup, /중복 주공종|원본 화면 숨김/);
  // 비공개 A 값과 미첨부 물량내역서의 예정 상태를 확인한다.
  const hidden = getNoticeDisplay({ ...payload, dmAamtMap: { ...payload.dmAamtMap, bpfaaRlsYn: 'N' } },
    { construction: {} }, () => undefined);
  assert.ok(!hidden.some(({ fields }) => fields?.some(({ value }) => value === '12,345')));
  assert.match(hidden.find(({ title }) => title === '공고일반').fields.find(({ label }) => label === '물량내역서').value, /공개 예정/);
  // 다운로드 핸들러는 저장된 규격서 종류·그룹·순번과 현재 공개 정책을 확인한다.
  const { downloadNoticeAttachment } = require('../src/features/download-g2b-attachment/server/private-notice-handler');
  const download = (seq) => downloadNoticeAttachment(
    new Request('http://localhost/attachment?source=construction-specification'), { params: Promise.resolve({ ...key, seq }) },
  );
  assert.equal((await download('1')).status, 302);
  assert.equal((await download('2')).status, 404);
  assert.equal((await download('99')).status, 404);
  assert.equal(metadataCalls, 1);
  downloadFlags = { ...downloadFlags, dwnldPrmsYn: 'N' };
  assert.equal((await download('1')).status, 404);
  downloadFlags = { ...downloadFlags, dwnldPrmsYn: 'Y', untyAtchFileNo: 'different-group' };
  assert.equal((await download('1')).status, 404);
  // 국가계약법 예외 적용 공고와 세부기준 제외 공고의 전용 조회 및 표시를 구분한다.
  tradeCriteria = { lcrtTyCd: '계040001', scsbdMthdCd: '낙030001',
    cbsarSeCd: '건060002', csrtCstrnTyCd: '건130002', mindVatAmt: 1000 };
  const eligible = (await collectNotice(key, '', undefined, lookup)).notice;
  assert.ok(getNoticeDisplay(eligible.payload, eligible.documents, () => undefined)
    .find(({ title }) => title === '적격심사').fields.some(({ label }) => label === '주공종 업종평가비율(%)'));
  tradeCriteria.scsbdMthdDtlsCrtrNo = '00805';
  const excluded = (await collectNotice(key, '', undefined, lookup)).notice;
  assert.ok(getNoticeDisplay(excluded.payload, excluded.documents, () => undefined)
    .find(({ title }) => title === '적격심사').fields.some(({ label }) => label === '주공종 부가가치세(원)'));
  assert.equal(tradeCriteriaCalls, 1);
});

/**
 * 기술용역 전용 요청과 응답 원본 보존을 검증한다.
 * @param t 외부 상세 및 부가 조회를 대체할 테스트 컨텍스트.
 */
test('기술용역 상세는 전용 API와 담당자 배열을 사용한다', async (t) => {
  // 통합검색 HAR의 공고 식별자와 기술용역 배열 구조를 재현한다.
  const key = { number: 'R26BK01864837', revision: '000' };
  // HAR에서 화면 검증에 필요한 공고명, 일정 순번, 가격과 배열 구조를 발췌한다.
  const payload = {
    dmItemMap: {
      bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '05',
      bidPbancNm: '2027년 진주국토&#40;2권역&#41;도로정비 실시설계 건설엔지니어링',
      stdPbancDocAplcnYn: 'N', scsbdMthdCd: '낙030022', scsbdLwlmRat: 89.745,
      rgnLmtYn: 'Y', lcnsLmtYn: 'Y', bizAmt: 100300000, prspPrce: 91181818,
      alotBgtAmt: 100300000, vatAmt: 9118182, pnprDcsnMthoCd: '예050003',
    },
    dmItemList1: [
      { ord: 1, subject: '공고게시' }, { ord: 2, subject: '입찰참가자격등록' },
      { ord: 5, subject: '입찰보증서접수' }, { ord: 8, subject: '현장&#40;제안요청, 과업&#41;설명회' },
      { ord: 9, subject: '입찰서제출' }, { ord: 15, subject: '개찰' },
    ],
    // 개인 연락처를 제외한 담당자 목록의 기관 필드만 테스트에 사용한다.
    dmItemList2: [{ dmstUntyGrpNm: '수요기관' }],
    dmRgnLmtList: [{ bidLmtUntyNm: '숨김 지역' }],
  };
  // 업무진행에서 일치하는 공고만 전용 상세 선택에 사용할 수 있도록 차수가 다른 행을 먼저 제공한다.
  mockFetch(t, (path, options) => {
    // 세션과 공지사항은 기존 정상 경로로 응답한다.
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [
      { bidPbancNo: key.number, bidPbancOrd: '001', prcmBsneSeCd: '07' },
      payload.dmItemMap,
    ] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    // 실제 통합검색 요청에서 확인한 전용 경로와 제출 ID를 검증한다.
    assert.equal(path, '/pn/pnp/pnpe/TechBidPbac/selectTechAnncMngV.do');
    assert.equal(options.headers.submissionid, 'FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_selectTechAnncMngV');
    assert.equal(JSON.parse(options.body).dmItemMap.bidPbancOrd, '000');
    return success(payload);
  });
  // 전용 수집 원본을 보존하고 원본 화면에 표시되는 담당자 목록만 노출하는지 검사한다.
  const { notice } = await collectNotice(key, '');
  assert.deepEqual(notice.payload, { ErrorCode: 0, ...payload });
  // 일정 순번·가격과 담당자 표시 순서를 대표 공고의 화면과 대조한다.
  // 예가 코드만 바꿔도 남아 있는 기초금액 응답 행의 표시 여부를 확인한다.
  const displayPayload = { ...notice.payload, dmItemBaseAmtList: [{ baseAmt: 100300000 }] };
  const display = getNoticeDisplay(displayPayload, notice.documents, () => undefined);
  const titles = display.map(({ title }) => title);
  assert.equal(display.find(({ title }) => title === '입찰진행정보').rows.length, 6);
  assert.equal(display.find(({ title }) => title === '가격').fields.find(({ label }) => label === '부가가치세').value, '9,118,182');
  assert.ok(titles.includes('담당자정보 목록'));
  assert.ok(!titles.includes('투찰제한-지역제한'));
  // 같은 기초금액 행이 있어도 비예가에서는 공개 섹션이 사라진다.
  assert.ok(titles.includes('기초금액공개'));
  const nonEstimated = getNoticeDisplay({
    ...displayPayload, dmItemMap: { ...payload.dmItemMap, pnprDcsnMthoCd: '예050001' },
  }, notice.documents, () => undefined);
  assert.ok(nonEstimated.every(({ title }) => title !== '기초금액공개'));
});

/**
 * 기간 목록의 업무구분과 전용 상세 실패가 적용되는 경계를 확인한다.
 * @param t 개별 요청·응답 조건을 실행할 테스트 컨텍스트.
 */
test('기술용역 기간 목록과 상세 검증 경계를 적용한다', async (t) => {
  // 대표 공고의 식별자를 고정해 업무구분 출처와 서버 응답만 변경한다.
  const key = { number: 'R26BK01864837', revision: '000' };
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '05', bidPbancNm: '기술용역 공고' };
  const lookup = { registrationType: '', businessCode: '05', rawRevision: '000' };
  // 전용 조건 성공과 일반 상세 선택, 응답 거절을 각각 독립적으로 검증한다.
  const cases = [
    { name: '기간 목록의 05 사용', technical: true, lookup, response: () => success({ dmItemMap: detail }) },
    { name: '다른 차수의 05 무시', technical: false, response: () => success({ dmItemMap: detail }) },
    { name: '업무구분 누락 허용', technical: true, lookup, response: () => success({ dmItemMap: { ...detail, prcmBsneSeCd: undefined } }) },
    { name: '업무구분 불일치 거절', technical: true, lookup, response: () => success({ dmItemMap: { ...detail, prcmBsneSeCd: '07' } }), error: /상세 응답/ },
    { name: '공고차수 불일치 거절', technical: true, lookup, response: () => success({ dmItemMap: { ...detail, bidPbancOrd: '001' } }), error: /상세 응답/ },
    { name: '전용 API HTTP 오류 전달', technical: true, lookup, response: () => new Response('', { status: 500 }), error: /API 요청에 실패했습니다/ },
    { name: '전용 API 점검 전달', technical: true, lookup, response: maintenancePage, error: /점검/ },
  ];
  // 이전 테스트의 fetch 모킹이 다음 요청 조건에 영향을 주지 않도록 순차 실행한다.
  for (const scenario of cases) {
    /**
     * 시나리오별 상세 경로와 수집 결과를 검증한다.
     * @param context 해당 시나리오에서만 사용할 모킹 컨텍스트.
     */
    await t.test(scenario.name, async (context) => {
      // 업무진행에는 일치하지 않는 차수만 넣어 목록의 출처 우선순위를 확인한다.
      mockFetch(context, (path, options) => {
        // 세션과 공지는 정상 응답으로 처리한다.
        if (path === '/') return session();
        if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [{ ...detail, bidPbancOrd: '001' }] });
        if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
        // 상세는 선택 유형과 정확히 일치하는 경로 한 곳에서만 응답한다.
        assert.ok(path.endsWith(scenario.technical ? '/selectTechAnncMngV.do' : '/selectItemAnncMngV.do'), path);
        if (scenario.technical) assert.deepEqual(JSON.parse(options.body), {
          dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision },
        });
        return scenario.response();
      });
      // 실패한 전용 요청은 일반 상세로 이어지지 않고 호출자에게 오류를 전달한다.
      const result = collectNotice(key, '', undefined, scenario.lookup);
      if (scenario.error) {
        await assert.rejects(result, scenario.error);
      } else {
        // 성공한 경우의 수집 출처를 검증한다.
        const { notice } = await result;
        assert.equal(notice.documents.technicalService === true, scenario.technical);
      }
    });
  }
});

/** 원본 화면 코드에서 확인한 SOQ 노출 조건과 예전 자료의 화면 호환을 검증한다. */
test('기술용역 표시 규칙은 전용 수집 자료에만 적용한다', () => {
  // SOQ 대상 적격심사와 숨겨야 하는 상품 데이터를 같이 제공한다.
  const payload = {
    dmItemMap: { prcmBsneSeCd: '05', scsbdMthdCd: '낙030001', egnrEvlTrgtYn: 'Y', egnrEvlTrgtYnNm: '대상', bidPbancNm: '기술용역' },
    dmItemSubMap2: { evlMaagSeNm: '평가기관', tpSoqAlptRt: 42 },
    dmItemList1: [{ ord: 1, subject: '공고게시' }],
    dmItemList2: [{ dmstUntyGrpNm: '수요기관' }],
    dmItemItemList: [{ dtlsPrnmNm: '숨김 물품' }],
    dmRelaPbancList: [{ bidPbancNo: 'R26BK01864837', bidPbancOrd: '1' }],
  };
  // 전용 수집 자료에는 일정 다음에 SOQ가 나오고, 원본 담당자와 관련공고 배열을 사용한다.
  const display = getNoticeDisplay(payload, { technicalService: true }, () => undefined);
  assert.deepEqual(display.map(({ title }) => title), ['공고일반', '입찰진행정보', '평가(SOQ)', '가격', '담당자정보 목록', '연관정보']);
  assert.deepEqual(display.at(-1).relatedNotices, [{ number: 'R26BK01864837', revision: '001' }]);
  // 이전 자료는 일반 공고 상세를 열 수 있고 전용 섹션은 나오지 않는다.
  const legacy = getNoticeDisplay(payload, undefined, () => undefined);
  assert.ok(legacy.some(({ title }) => title === '공고일반'));
  assert.ok(legacy.every(({ title }) => title !== '평가(SOQ)' && title !== '담당자정보 목록'));
});

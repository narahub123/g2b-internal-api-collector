const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderMarkup, initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { G2bMaintenanceError } = require('../../../src/shared/api/g2b/g2b-maintenance');
const { collectContractRequest, collectOrderPlan, collectPriorSpec } = require('../../../src/features/collect-g2b/server');
const { parseContractListQuery } = require('../../../src/entities/contract/model/contract-list-query');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { maintenancePage, success, session, collectedAt, mockFetch, noticeDetail } = require('../../helpers/g2b-test-fixtures.cjs');
const { db, repository, queue, executeNoticeJob } = initializeRepository();
const { acceptedJob, collectSingleNotice } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });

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

test('여섯 업무의 미저장 실패를 기록하고 이력의 입력으로 재수집한다', async (t) => {
  const { collectContract, collectOpeningResult } = require('../../../src/features/collect-g2b/server');
  const { POST: retry } = require('../../../app/api/g2b/collection-attempts/[id]/retry/route');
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
    // 정상 저장 후에는 종료 이력이 삭제되어 이전 주소로 재수집할 수 없다.
    assert.equal((await retry(request, context)).status, 404, section);
    assert.equal(calls.mock.callCount(), count, section);
  }
});

test('동시 수집 요청은 이력과 외부 요청을 공유하고 진행 중인 시도를 다시 실행하지 않는다', async (t) => {
  const { collectContract } = require('../../../src/features/collect-g2b/server');
  const { POST: retry } = require('../../../app/api/g2b/collection-attempts/[id]/retry/route');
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

test('수집 이력에서 네트워크 하위 원인과 각각의 스택을 확인한다', async () => {
  const { trackCollectionAttempt } = require('../../../src/features/collect-g2b/api/collection-attempt');
  const { postG2b } = require('../../../src/features/collect-g2b/api/request');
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

  const { CollectionFailureDetails } = require('../../../src/_pages/admin/g2b/ui/CollectionFailureDetails');
  const { trackCollectionAttempt } = require('../../../src/features/collect-g2b/api/collection-attempt');
  const { postG2b } = require('../../../src/features/collect-g2b/api/request');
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
  const { collectContract } = require('../../../src/features/collect-g2b/server');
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
  const { trackCollectionAttempt } = require('../../../src/features/collect-g2b/api/collection-attempt');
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

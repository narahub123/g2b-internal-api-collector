const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderMarkup, testDatabase, initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { G2bMaintenanceError } = require('../../../src/shared/api/g2b/g2b-maintenance');
const { collectOrderPlan, collectPriorSpec } = require('../../../src/features/collect-g2b/server');
const { openCollectionAttempts } = require('../../../src/server/g2b/repository/collection-attempts');
const { parseNoticeListQuery } = require('../../../src/entities/notice/model/notice-list-query');
const { parseOrderPlanListQuery } = require('../../../src/entities/order-plan/model/order-plan-list-query');
const { parsePriorSpecListQuery } = require('../../../src/entities/prior-spec/model/prior-spec-list-query');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { getNoticeDisplay } = require('../../../src/entities/notice/model/notice-display');
const { maintenancePage, success, session, group, collectedAt, mockFetch, noticeDetail } = require('../../helpers/g2b-test-fixtures.cjs');
const { db, repository, queue, executeNoticeJob } = initializeRepository();
const { drainNoticeJobs, acceptedJob, collectSingleNotice } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });
const { relatedNoticeRequest, mockRelatedNotices } = require('../../helpers/g2b-related-fixtures.cjs').createRelatedFixtures(postNotice);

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

/** 일반 공고의 빈 후보와 연관정보 병합 위치, 첨부 실패 및 기초금액 조건을 검증한다. */
test('일반 공고는 빈 후보를 숨기면서 연관정보 위치와 특수 표 조건을 유지한다', async () => {
  // 공통 상세와 보충 링크를 구성할 요소 함수를 불러온다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const { createElement } = require('react');
  // 비예가 공고에 남은 수집 시각과 첨부 조회 실패는 새 표를 만들지 않아야 한다.
  const detail = { bidPbancNm: '일반 공고', pnprDcsnMthoCd: '예050001' };
  const number = 'R26BK01815045';
  // 원래 연관정보 필드가 있는 경우와 보충 링크만 있는 경우를 각각 비교한다.
  for (const related of [{}, { bfSpecRegNo: 'SPEC-TEST' }]) {
    // 공고일반과 보충 연관정보를 같은 상세에서 렌더링한다.
    const markup = await renderMarkup(await NoticeDetail({
      notice: { title: '일반 공고', number, revision: '000',
        payload: { dmItemMap: { ...detail, ...related }, dmItemBaseAmtList: [{ inptDt: '2026-12-01' }] },
        documents: { unavailable: ['attachments'] } },
      links: { priorSpecPath: () => undefined },
      supplementalRelations: createElement('a', { href: '/related' }, '보충 연관 링크'),
    }));
    // 병합 대상 유무에 따른 섹션 위치와 빈 후보, 실패 안내를 확인한다.
    const headings = [...markup.matchAll(/<h2\b[^>]*><button\b[^>]*>([^<]+)</g)].map(([, title]) => title);
    assert.deepEqual(headings, ["공고일반", "연관정보"]);
    assert.match(markup, /href="\/related"/);
    assert.match(markup, /파일첨부를 가져오지 못했습니다/);
    assert.doesNotMatch(markup, /공개시각|조회된 내역이 없습니다/);
  }
});

/**
 * 기존 일반 상세의 보충 전용 섹션과 기존 관련공고의 공통 정책 적용 여부를 검증한다.
 * @returns 일반 공고와 일반용역 외자의 섹션 순서 및 관련공고 차수 검증을 마치면 완료된다.
 */
test('기존 공고에도 연관정보 공통 정책을 적용하고 일반용역 외자는 제외한다', async function verifySharedRelationPolicy() {
  // 공통 상세에 원본 구매 품목과 보충 링크를 전달해 표시 위치를 확인한다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const { createElement } = require('react');
  // 같은 관련공고 차수는 중복으로, 다른 차수는 별개 대상으로 제공한다.
  const relatedNumber = 'R26BK01815046';
  // 원본 업무구분이 없을 때 저장된 업무구분으로 제외 유형을 판별하는 경우도 확인한다.
  for (const [sourceCode, savedCode] of [['01', undefined], ['04', undefined], [undefined, '04']]) {
    // 일반용역 외자는 종전의 표시 순서와 중복 표시를 기대한다.
    const excluded = (sourceCode ?? savedCode) === '04';
    // 보충 링크만 있는 경우와 기존 관련공고 섹션이 있는 경우를 같은 화면에서 비교한다.
    for (const hasRelatedNotices of [false, true]) {
      // 품목이 실제로 표시되도록 두 상세에 같은 값을 넣는다.
      const notice = {
        number: 'R26BK01815045', revision: '000', title: '공고', businessCode: savedCode,
        payload: {
          dmItemMap: {
            bidPbancNm: '공고', prcmBsneSeCd: sourceCode,
            relaPbancNo: hasRelatedNotices
              ? `${relatedNumber}-001,${relatedNumber}-001,${relatedNumber}-002` : undefined,
          },
          dmItemItemList: [{ dtlsPrnmNm: '구매 품목' }],
        },
      };
      // 관련공고 내부 링크를 사용할 수 있도록 차수별 주소를 전달한다.
      const markup = await renderMarkup(await NoticeDetail({
        notice,
        supplementalRelations: createElement('a', { href: '/supplemental' }, '보충 링크'),
        links: {
          /**
           * 같은 공고의 다른 차수를 검증할 주소를 구성한다.
           * @param key 관련공고 번호와 차수.
           * @returns 해당 차수의 상세 주소.
           */
          noticePath: ({ revision }) => `/notice/${revision}`,
        },
      }));
      // 제외 대상의 보충 전용 영역은 기존처럼 구매 품목 뒤에 표시한다.
      const headings = [...markup.matchAll(/<h2\b[^>]*><button\b[^>]*>([^<]+)/g)].map(([, title]) => title);
      assert.deepEqual(headings.slice(-2), excluded && !hasRelatedNotices
        ? ['구매대상물품', '연관정보'] : ['연관정보', '구매대상물품']);
      // 보충 링크는 그대로 보존하고 적용 대상의 연관정보에서만 같은 차수를 제거한다.
      assert.match(markup, /href="\/supplemental"/);
      assert.equal([...markup.matchAll(/href="\/notice\/001"/g)].length, hasRelatedNotices ? (excluded ? 2 : 1) : 0);
      assert.equal([...markup.matchAll(/href="\/notice\/002"/g)].length, hasRelatedNotices ? 1 : 0);
    }
  }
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
  const { POST } = require('../../../app/api/prior-specs/[number]/route');
  const { POST: retry } = require('../../../app/api/g2b/collection-attempts/[id]/retry/route');
  const collectDirectly = () => POST(new Request('http://localhost'), { params: Promise.resolve({ number }) });
  const history = repository.collectionAttempts;
  const countsBefore = await history.counts('prior-specs');
  const listByNumber = (status, q = number) => history.priorSpecList.page(parsePriorSpecListQuery({
    field: 'number', q, status, page: '2',
  }, []));
  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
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

  const { POST } = require('../../../app/api/order-plans/[number]/route');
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

  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { createElement } = require('react');

  const params = Promise.resolve(noticeKey);
  const admin = await NoticeDetailPage({ params });
  const user = await G2bDetailPage({ section: 'notices', params, searchParams: Promise.resolve({}) });
  for (const page of [admin, user]) {
    const body = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    assert.match(html, /R26DD20928824/);
    assert.match(html, /title="나라장터에서 해당 발주계획 정보를 찾을 수 없습니다\."/);
    assert.doesNotMatch(html, />나라장터에서 해당 발주계획 정보를 찾을 수 없습니다\.</);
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
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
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
  // 정상 원본이 확인된 뒤 정리된 실패 이력은 재시도 대상으로 조회되지 않는다.
  assert.equal(await history.retryTarget(failure.id), 'missing');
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

test('발주계획과 입찰공고 어느 쪽에서 시작해도 계획의 미수집 공고를 순환 없이 수집한다', { timeout: 5000 }, async (t) => {
  const { POST: postOrderPlan } = require('../../../app/api/order-plans/[number]/route');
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
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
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
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const page = await NoticeDetailPage({ params: Promise.resolve({ number: a, revision }) });
  const body = page.props.children.find((child) => child?.props?.notice);
  assert.equal(await body.props.links.noticePath({ number: failed, revision }), undefined);
  const { POST: retry } = require('../../../app/api/g2b/collection-attempts/[id]/retry/route');
  retrying = true;
  await queue.clearMaintenance(await queue.maintenanceVersion());
  assert.equal((await acceptedJob(await retry(new Request('http://localhost', { method: 'POST' }), {
    params: Promise.resolve({ id: String(failedAttempt.id) }),
  }))).status, 'succeeded');
  assert.ok(calls.lastIndexOf(failed) < calls.indexOf(retryChild));
  assert.ok(calls.includes(skipped));
  assert.ok(await repository.find({ number: retryChild, revision }));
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
    const page = require('../../../src/_pages/admin/g2b/' + section + '/ui/' + component)[component];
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

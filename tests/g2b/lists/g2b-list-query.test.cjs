const assert = require('node:assert/strict');
const { test } = require('node:test');
const { testDatabase, initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { openCollectionAttempts } = require('../../../src/server/g2b/repository/collection-attempts');
const { noticeListHref, parseNoticeListQuery } = require('../../../src/entities/notice/model/notice-list-query');
const { orderPlanListHref, parseOrderPlanListQuery } = require('../../../src/entities/order-plan/model/order-plan-list-query');
const { parseContractRequestListQuery } = require('../../../src/entities/contract-request/model/contract-request-list-query');
const { parsePriorSpecListQuery } = require('../../../src/entities/prior-spec/model/prior-spec-list-query');
const { parseOpeningResultListQuery } = require('../../../src/entities/opening-result/model/opening-result-list-query');
const { parseContractListQuery } = require('../../../src/entities/contract/model/contract-list-query');
const { collectedAt } = require('../../helpers/g2b-test-fixtures.cjs');
const { repository } = initializeRepository();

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
    const scopedRepository = require('../../../src/server/g2b/repository/collection-repository').openG2bRepository(db);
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
    // 금액 범위는 명시 통화에서 활성화되어 기존 필터 조합의 결과를 유지한다.
    assert.deepEqual((await numbers({ field: 'agency', q: '수요기관', region: ['경기도', '서울특별시'], postedTo: '2026-11-01', submissionFrom: '2026-11-05', currency: 'KRW', budgetTo: '1' })), ['N01']);
    assert.deepEqual((await numbers({ q: '& 검증' })), ['N01']);
    assert.deepEqual((await numbers({ field: 'number', q: 'missing', status: 'uncollected' })), ['MISSING']);
    assert.deepEqual((await numbers({ field: 'number', q: 'N01 - 000' })), ['N01']);
    const regionQuery = { region: ['경기도', '부산광역시'], currency: 'KRW', sort: 'budget-asc' };
    // 업무구분을 함께 적용하거나 해제해도 선택 지역이 명시된 공고만 남는다.
    assert.deepEqual((await numbers({ ...regionQuery, business: ['03', '01'] })), ['N01']);
    assert.deepEqual((await numbers(regionQuery)), ['N01', 'N04']);
    // 미수집 페이지에서도 집계는 동일한 지역 조건으로 계산한다.
    const noUncollected = (await page({ ...regionQuery, status: 'uncollected', page: '2' }));
    assert.deepEqual(noUncollected.counts, { total: 2, collected: 2, uncollected: 0 });
    assert.deepEqual(noUncollected.rows, []);
    assert.equal(noUncollected.totalPages, 0);
    for (const status of ['total', 'collected', 'uncollected']) {
      assert.deepEqual((await page({ status, field: 'number', q: '000' })).counts, { total: 24, collected: 23, uncollected: 1 });
      assert.deepEqual((await page({ status, field: 'number', q: '존재하지 않음' })).counts, { total: 0, collected: 0, uncollected: 0 });
    }
    assert.deepEqual((await numbers({ submissionTo: '2026-11-02' })), []);
    assert.deepEqual((await numbers({ currency: 'KRW', sort: 'budget-desc', page: '2' })), ['N08', 'N07', 'N06', 'N05', 'N04', 'N03', 'N02', 'N01', 'MISSING']);
    assert.equal((await page({ page: '999' })).page, 2);
    // 금액순도 원화 조건에서 실제로 활성화해 모든 정렬의 페이지 크기를 확인한다.
    for (const sort of ['posted-asc', 'submission-asc', 'deadline-desc', 'title-asc', 'budget-asc']) {
      assert.equal((await page({ sort, ...(sort === 'budget-asc' && { currency: 'KRW' }) })).rows.length, 15);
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
      submissionFrom: '2026-10-27', currency: 'KRW', budgetFrom: '1000', sort: 'deadline-asc',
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
    const publicQuery = parseNoticeListQuery({ status: 'collected', currency: 'KRW', sort: 'budget-desc' }, [], []);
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

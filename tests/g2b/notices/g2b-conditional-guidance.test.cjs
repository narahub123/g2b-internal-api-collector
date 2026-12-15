// 실제 공고 수집과 상세 렌더링을 나라장터 통신 없이 검증한다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository, renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { mockFetch, session, success } = require('../../helpers/g2b-test-fixtures.cjs');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { collectNoticeGuidance } = require('../../../src/features/collect-g2b/api/notice-guidance');
const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
initializeRepository();

// 모든 테스트의 요청과 저장 공고에 동일한 원본 번호를 사용한다.
const key = { number: 'R26BK01901017', revision: '000' };
// 보증금 안내 조회 조건에 맞는 일반 내자 공고를 준비한다.
const goods = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '안내 예시',
  prcmMthoSeCd: '조020001', prcmBsneSeCd: '01', stdCtrtMthdCd: '계030001',
  scsbdMthdCd: '낙030001', mnftrSpplSeCd: '제240002', mnftrSpplYn: 'Y', bidMthdCd: '입180008' };

/** 새 공고 수집의 판정이 저장 데이터에 포함되고 화면 진입 시 재조회하지 않는지 확인한다. */
test('조건부 안내는 수집한 결과만 제목 바로 아래에 표시한다', async (t) => {
  // 상세·게시일시·우려품목의 원본이며 일치하지 않은 품목명도 결과에 남아야 한다.
  const items = [{ dtlsPrnmNo: '4111570501' }];
  const calls = [];
  const fetch = mockFetch(t, (path, options) => {
    // 익명 세션과 기존 수집 부가 응답을 대체한다.
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [goods] });
    if (path.endsWith('/selectItemAnncMngV.do')) return success({ dmItemMap: goods, dmItemItemList: items });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    // 두 추가 API의 경로와 요청 값이 명세를 따르는지 확인하며 호출 순서를 수집한다.
    const headers = new Headers(options.headers);
    assert.match(headers.get('Menu-Info'), /PNPE027_01/);
    assert.ok(headers.get('Cookie'));
    const input = JSON.parse(options.body);
    if (path.endsWith('/selectFrstPbancPstgDt.do')) {
      calls.push('first');
      assert.equal(headers.get('submissionid'), 'selectFrstPbancPstgDt');
      assert.deepEqual(input, { dlParamM: { bidPbancNo: key.number } });
      return success({ frstPbancPstgDt: '20261214102418' });
    }
    assert.match(path, /\/selectConcernItemList\.do$/);
    calls.push('items');
    assert.equal(headers.get('submissionid'), 'selectConcernItemList');
    assert.deepEqual(input, { dmParam: { bidBsneCndtCrtrCd: 'PNPE226', pstgDt: '20261214102418' } });
    return success({ lisBidInfoLst: [
      { bsneCndt3Val: '4111570501', bsneCndt4Val: '일치품목&#40;1&#41;' },
      { bsneCndt3Val: '4111540401', bsneCndt4Val: '다른 품목&#40;2&#41;' },
    ] });
  });
  // 정상 수집은 상세 원본과 별개로 두 안내 및 전체 대상 품목을 반환한다.
  const { notice } = await collectNotice(key, '');
  assert.deepEqual(calls, ['first', 'items']);
  assert.deepEqual(notice.conditionalGuidance, {
    entries: [{ id: 'private-tender' }, { id: 'concern-items', items: ['일치품목&#40;1&#41;', '다른 품목&#40;2&#41;'] }],
    failures: [],
  });
  // 저장 결과가 없는 이전 공고와 새 공고를 비교하고 상세 진입 시 추가 호출이 없는지 확인한다.
  const requestCount = fetch.mock.callCount();
  const legacy = await renderMarkup(await NoticeDetail({ notice: { ...notice, conditionalGuidance: undefined }, links: {} }));
  const html = await renderMarkup(await NoticeDetail({ notice, links: {} }));
  assert.equal(fetch.mock.callCount(), requestCount);
  assert.doesNotMatch(legacy, /aria-label="공고 안내"/);
  assert.match(html, /<\/header><div[^>]*aria-label="공고 안내"/);
  assert.match(html, /aria-expanded="true"[^>]*>수의시담·다자간시담 지정업체 안내/);
  assert.match(html, /aria-expanded="true"[^>]*>우려품목 공급입찰 입찰보증금 징구 안내/);
  assert.match(html, /일치품목\(1\)[\s\S]*다른 품목\(2\)/);
  assert.doesNotMatch(html, /페이퍼컴퍼니 의심업체/);
});

/** 원본 조건의 독립 판정, 배타 분기와 부가 조회 실패를 확인한다. */
test('공고별 안내는 정상 불일치와 실패를 구분한다', async (t) => {
  // 첫 조회는 비어 있고 목록과 공사 응답을 시나리오별로 바꾼다.
  let badList = false;
  let forfeiture = 'Y';
  const requests = mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('selectFrstPbancPstgDt.do')) return success({ frstPbancPstgDt: '' });
    if (path.endsWith('selectConcernItemList.do')) {
      assert.match(JSON.parse(options.body).dmParam.pstgDt, /^\d{14}$/);
      return success(badList ? {} : { lisBidInfoLst: [] });
    }
    // 공사 요청에 실제 상세 차수와 업역 정보가 들어 있는지 확인한다.
    assert.match(path, /\/selectBidDepoPayNtrsRvrsPopupYn\.do$/);
    assert.deepEqual(JSON.parse(options.body), { dlParamM: {
      bidPbancNo: key.number, bidPbancOrd: '000', faciAplcnYn: 'Y', cbsarSeCd: '건060002', lcrtTyCd: '계040001',
    } });
    assert.equal(new Headers(options.headers).get('submissionid'),
      'FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_selectFrstBidPbancPstgYmd');
    return success({ result: { bidDepoPayNtrsRvrsPopupYn: forfeiture } });
  });
  // API가 필요 없는 공통·강원랜드·안전점검 안내는 서버 요청을 만들지 않는다.
  const kangwon = { ...goods, pbancInstUntyGrpNo: 'IN0100000059188', lcrtTyCd: '계040003',
    stdCtrtMthdCd: '계030002', ctrtTyCd: '계120002', scsbdMthdCd: '낙030021' };
  assert.deepEqual((await collectNoticeGuidance('goods', kangwon, [])).entries.map(({ id }) => id), ['private-tender', 'kangwon-land']);
  assert.deepEqual((await collectNoticeGuidance('foreign', { bidMthdCd: '입180010', pbancNdcsYn: 'Y' }, [])).entries, []);
  assert.deepEqual((await collectNoticeGuidance('foreign', { bidMthdCd: '입180010' }, [])).entries, [{ id: 'private-tender' }]);
  assert.deepEqual((await collectNoticeGuidance('technical', { lcrtTyCd: '계040003', scsbdMthdCd: '낙030033',
    untyNmstUtznInstYn: 'Y', sftyChckDsgnEtpsDsgnYear: '2026', sftyChckDsgnEtpsDsgnYearNm: '2026년 지정 기관' }, [])).entries,
  [{ id: 'safety-inspection', organization: '2026년 지정 기관' }]);
  assert.equal(requests.mock.callCount(), 0);
  // 날짜 대체 후 정상 불일치는 페이퍼컴퍼니 안내를 표시하지만 목록 실패 때는 표시하지 않는다.
  const unmatched = await collectNoticeGuidance('goods', goods, []);
  assert.deepEqual(unmatched.entries.map(({ id }) => id), ['private-tender', 'paper-company']);
  assert.deepEqual(unmatched.failures, ['first-publication']);
  badList = true;
  const failed = await collectNoticeGuidance('goods', goods, []);
  assert.deepEqual(failed.entries, [{ id: 'private-tender' }]);
  assert.deepEqual(failed.failures, ['first-publication', 'concern-items']);
  // 공사의 Y, 정상 N, 값 누락을 비교해 안내 두 종류가 함께 표시되지 않는지 확인한다.
  const construction = { ...goods, bidQlfcFctExmnYn: 'Y', faciAplcnYn: 'Y', cbsarSeCd: '건060002', lcrtTyCd: '계040001' };
  for (const [value, id, failures] of [
    ['Y', 'construction-forfeiture', []], ['N', 'construction-check', []], [null, 'construction-check', ['construction-check']],
  ]) {
    forfeiture = value;
    const result = await collectNoticeGuidance('construction', construction, []);
    assert.deepEqual(result.entries.map((entry) => entry.id), ['private-tender', id]);
    assert.deepEqual(result.failures, failures);
  }
});

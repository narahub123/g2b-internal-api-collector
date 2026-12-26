const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { collectedAt } = require('../../helpers/g2b-test-fixtures.cjs');
const { repository } = initializeRepository();

test('사용자 상세의 목록 복귀 주소는 같은 업무의 홈 조회 조건만 허용한다', async () => {
  const { userDetailPath, userListReturnHref } = require('../../../src/_pages/g2b/config/routes');
  assert.equal(userDetailPath('order-plans', { number: 'PLAN-1', revision: '' }), '/g2b/order-plans/PLAN-1');
  assert.equal(userDetailPath('opening-results', { number: 'R26BK00001', revision: '000' }), '/g2b/opening-results/R26BK00001/000');
  const from = '/?section=notices&q=test&region=A&region=B&sort=title-asc&page=2';
  assert.equal(userListReturnHref('notices', from), from);
  for (const invalid of [undefined, [from], '//example.com/?section=notices', '/admin?section=notices',
    '/?section=contracts', '/?section=notices&section=contracts']) {
    assert.equal(userListReturnHref('notices', invalid), '/?section=notices');
  }
});

test('수집 폼에서 기존 번호 형식 밖의 공고를 제출한다', async (t) => {
  const { CollectG2bForm } = require('../../../src/features/collect-g2b/ui/CollectG2bForm');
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

test('모의공고는 사용자 목록과 상세 및 관련공고 내부 링크에서 제외된다', async () => {
  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { loadCollectionList } = require('../../../src/server/g2b/repository/load-collection-list');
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

// 관리자와 사용자 상세가 같은 순서, 병합 및 처음 접힌 상태로 평가표를 표시하는지 검증한다.
test('설계공모 공용 상세는 단계별 독립 평가표와 라벨·값 행을 렌더링한다', async () => {
  // 공용 상세를 실제 사용하는 양쪽 페이지와 서버 렌더링 도구를 준비한다.
  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
  const key = { number: 'R26BK00007771', revision: '000' };
  // 첫 단계에는 빈 평가표, 두 번째에는 셀 병합이 있는 평가표와 공개 결과를 저장한다.
  const entry = { evlPritmNmDepth1: '평가항목 예제', evlPritmNmDepth2: '세부 예제', maxLvel: 3 };
  const detail = { dlEvstInfoL: [
    { ...entry, evlPritmNmDepth3: '첫 기준', alptScr: '1234.56' },
    { ...entry, evlPritmNmDepth3: '다음 기준', alptScr: '1' },
  ] };
  await repository.save({
    ...key, collectedAt, title: '공개 설계공모', payload: {
      dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '05',
        scsbdMthdCd: '낙030017', scsbdMthdDtlsCrtrNo: '00115' },
      dmItemSubMap2: { evlSysUtztnYnNm1: '아니오', evlSysUtztnYnNm2: '예', dpcsTechEvlMthdNm1: '1단계 심사' },
    },
    documents: { technicalService: true, evaluation: { category: '평070014',
      stages: [{ step: '2', publicResult: true, sheets: [
        { code: '평010009', count: 1, detail }, { code: '평010001', count: 2, detail },
      ] }],
      result: { dlSrchEvlRsltL: [{ evlNm: '숨김 사업정보', etpsNm: '공개 업체', sumScr: '0' }] },
    } },
  });

  // 정상 진입점에서 받은 상세를 렌더링하고 원본 단계 및 유형 순서를 확인한다.
  for (const page of [
    await NoticeDetailPage({ params: Promise.resolve(key) }),
    await G2bDetailPage({ section: 'notices', params: Promise.resolve(key), searchParams: Promise.resolve({}) }),
  ]) {
    // 페이지 외부 레이아웃 없이 실제 공용 상세 트리를 렌더링한다.
    const detail = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(require("react").cloneElement(detail, { renderActions: undefined }));
    // 두 번째 단계 정보 바로 다음에 같은 제목 수준의 독립 섹션이 열린다.
    assert.match(html, /<h2[^>]*>(?:(?!<\/h2>)[\s\S])*?>설계공모 2단계<(?:(?!<\/h2>)[\s\S])*?<\/h2>[\s\S]*?<h2[^>]*>(?:(?!<\/h2>)[\s\S])*?>평가표</);
    // 표시 데이터가 없는 단계에는 별도 평가 섹션이 나타나지 않는다.
    assert.equal((html.match(/<h2[^>]*>(?:(?!<\/h2>)[\s\S])*?>평가표</g) || []).length, 1);
    // 두 필드의 행 제목 다음 값 셀에서 인라인 아코디언을 렌더링한다.
    assert.match(html, /<dt[^>]*>평가표<\/dt><dd[^>]*>[\s\S]*정량적평가\(2\)[\s\S]*주안점평가\(1\)/);
    assert.match(html, /<dt[^>]*>평가결과<\/dt><dd[^>]*>[\s\S]*평가결과\(1건\)/);
    // 기본 접힘, 헤더·본문 병합, 배점 포맷과 공개 결과 열 조건이 유지된다.
    assert.match(html, /aria-expanded="false"[^>]*>정량적평가\(2\)/);
    assert.match(html, /colSpan="2"/i);
    assert.match(html, /rowSpan="2"/i);
    assert.match(html, /1,234\.56/);
    assert.match(html, /공개 업체/);
    assert.doesNotMatch(html, /합계점수|숨김 사업정보|문서명/);
  }
});

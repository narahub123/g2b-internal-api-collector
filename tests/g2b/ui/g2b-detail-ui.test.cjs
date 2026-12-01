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

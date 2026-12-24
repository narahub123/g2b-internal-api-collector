const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderMarkup, initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { getG2bRepository } = require('../../../src/server/g2b/repository');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { success, mockFetch } = require('../../helpers/g2b-test-fixtures.cjs');
initializeRepository();

/**
 * 관리자와 사용자 상세 주소, 원본 링크 전환 및 공고 차수별 중복 제거를 확인한다.
 * @returns 두 화면의 공통 상세 렌더링과 링크 검증을 마치면 완료된다.
 */
test('민간 관련공고는 연관정보에서 내부 또는 나라장터 원본으로 연결한다', async function verifyPrivateRelations() {
  // 민간 상세에서 같은 차수를 다르게 표기하고 다른 차수는 별도로 제공한다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const number = 'R26BK01827103';
  const relatedNumber = 'R26BK01827104';
  const result = {
    bidPbancMap: { bidPbancNo: number, bidPbancOrd: '001', bidPbancNm: '민간 입찰' },
    bidInfoList: [
      { bidPbancNo: relatedNumber, bidPbancOrd: '1' },
      { bidPbancNo: relatedNumber, bidPbancOrd: '001' },
      { bidPbancNo: relatedNumber, bidPbancOrd: '2' },
    ],
  };
  // 각 화면의 경로를 사용하고 다른 차수는 현재 화면에서 열 수 없는 경우로 설정한다.
  for (const prefix of ['/admin/g2b/notices', '/g2b/notices']) {
    const markup = await renderMarkup(await NoticeDetail({
      notice: { number, title: '민간 입찰', revision: '001', payload: { result } },
      links: {
        /**
         * 첫 차수만 화면에서 열 수 있는 상태를 재현한다.
         * @param key 정규화한 공고번호와 차수.
         * @returns 열 수 있는 공고의 상세 주소 또는 undefined.
         */
        noticePath: (key) => key.revision === '001' ? `${prefix}/${key.number}/${key.revision}` : undefined,
      },
    }));
    // 민간 관련공고는 공고일반에서 빠지고 최종 섹션에만 남는다.
    const [body, relations] = markup.split('>연관정보<');
    assert.doesNotMatch(body, new RegExp(relatedNumber));
    assert.ok(relations.includes(`href="${prefix}/${relatedNumber}/001"`));
    // 접근할 수 없는 차수는 기존 민간 메뉴와 원본 쿼리 값을 그대로 사용한다.
    assert.ok(relations.includes(`/link/NNBB002_01/single/?bidPbancNo=${relatedNumber}&amp;bidPbancOrd=2`));
    assert.equal([...relations.matchAll(new RegExp(`>${relatedNumber}-`, 'g'))].length, 2);
  }
});

test('민간공고 21~24는 원본 상세 API를 사용하고 응답을 보존한다', async (t) => {
  const key = { number: 'R26BK01827103', revision: '001' };
  // 연락처만 채운 담당 정보로 펼침 상세의 빈 하위 필드를 검증한다.
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '외부시설물 설치공사',
    bsneTlphNo: '021234567' };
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
    // 낙찰방법이 MAS여도 민간 업무구분의 전용 상세가 우선한다.
    const { notice } = await collectNotice(key, '낙030004', undefined, lookup);
    assert.equal(notice.title, detail.bidPbancNm);
    assert.deepEqual(notice.payload.result, result);
    assert.equal(notice.payload.dmItemMap.prcmBsneSeCd, businessCode);
    await getG2bRepository().save(notice);
  }

  const { createElement } = require('react');
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  const { G2bDetailPage } = require('../../../src/_pages/g2b/ui/G2bDetailPage');
  const admin = await NoticeDetailPage({ params: Promise.resolve(key) });
  const user = await G2bDetailPage({ section: 'notices', params: Promise.resolve(key), searchParams: Promise.resolve({}) });
  for (const page of [admin, user]) {
    const body = page.props.children.find((child) => child?.props?.notice);
    const html = await renderMarkup(createElement(body.type, { ...body.props, renderActions: undefined }));
    // 값이 있는 공고일반, 입찰진행, 입찰담당정보는 사용자·관리자 상세에서 원본 순서로 표시한다.
    let previousIndex = -1;
    for (const heading of ['공고일반', '입찰진행', '입찰담당정보']) {
      const index = html.indexOf(heading, previousIndex + 1);
      assert.ok(index > previousIndex, heading);
      previousIndex = index;
    }
    assert.ok(html.includes('NNBB002_01'));
    // 본문이 비어 있는 고정 섹션과 정상 빈 첨부 목록은 제목까지 숨긴다.
    for (const heading of ['입찰 및 계약방법', '현장설명회', '파일첨부']) {
      assert.ok(!html.includes(heading), heading);
    }
    // 펼침 상세의 연락처는 남고 값이 없는 나머지 하위 항목은 숨긴다.
    assert.match(html, /<button(?=[^>]*aria-expanded="false")(?=[^>]*data-slot="accordion-trigger")[^>]*>상세보기<svg[\s\S]*>연락처<[\s\S]*>02-123-4567</);
    assert.doesNotMatch(html, />담당부서<|>담당자<|>이메일<|>배정예산<|>기준금액</);
    // 데이터가 없는 중첩 표는 숨기고 업종 제한 안내만 유지한다.
    assert.match(html, /업종명을 클릭시 관련 근거법령/);
    assert.doesNotMatch(html, /aria-label="투찰가능한업종"|데이터가 없음/);
    // 업종 데이터가 있는 관리자 상세에서는 중첩 표에도 공통 순번이 생성된다.
    if (page === admin) {
      // 수집된 원본은 수정하지 않고 화면 테스트에만 업종 행을 추가한다.
      const notice = { ...body.props.notice, payload: { ...body.props.notice.payload,
        result: { ...result, dmLcnsLmtPrmsIntpList: [{ lmtIntpNm: '제한업종' }, { bidPrmsIntpNm: '허용업종' }] } } };
      // 중첩 표에 헤더가 한 번만 출력되고 번호가 데이터 순서를 따르는지 확인한다.
      const nestedHtml = await renderMarkup(createElement(body.type, { ...body.props, notice, renderActions: undefined }));
      const table = nestedHtml.match(/<table[^>]*aria-label="투찰가능한업종"[\s\S]*?<\/table>/)?.[0];
      assert.ok(table);
      assert.equal([...table.matchAll(/>No<\/th>/g)].length, 1);
      assert.deepEqual([...table.matchAll(/<tr[^>]*><td[^>]*>(\d+)<\/td>/g)].map(([, number]) => number), ['1', '2']);
    }
  }
});

test('민간공고는 원본 조건에 따라 표시하고 빈 필드와 업무별 빈 표를 보존한다', async () => {
  const { getPrivateNoticeDisplay } = require('../../../src/entities/notice/model/private-notice-display');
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
  // 화면 공통 순번을 제외한 데이터 열만 모델에 남는다.
  assert.deepEqual(items.columns, ['공사명', '준공기한', '공사현장명']);
  assert.deepEqual(items.rows, []);
  assert.equal(sections.find(({ title }) => title === '공고일반').fields.find(({ label }) => label === '문서번호').value, '');
  assert.ok(!JSON.stringify(sections).includes('숨김 대상'));
});

test('민간 첨부의 저장된 코드표가 없어도 누리장터 문서구분을 표시한다', async () => {
  const { getPrivateNoticeAttachmentFiles } = require('../../../src/entities/notice/model/private-notice-display');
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
  const { fetchPrivateNoticePosts } = require('../../../src/features/collect-g2b/api/private-notice');
  const { getPrivateNoticeDisplay } = require('../../../src/entities/notice/model/private-notice-display');
  const key = { number: 'R26BK01827103', revision: '001' };
  const row = { bbsNo: 'R23AB00000108', pstNo: '123', odn3ColCn: 'A', inptDt: '2026/11/13', pstNm: '변경&#40;사유&#41;' };
  mockFetch(t, (path, options) => {
    if (path.endsWith('/selectBidNoceDetl.do')) {
      assert.equal(JSON.parse(options.body).dlSrchCndtM.odn3ColCn, 'A');
      return success({ result: { noceList: [row] } });
    }
    assert.ok(path.endsWith('/selectBidNoceBulkPstCn.do'));
    assert.equal(JSON.parse(options.body).dlPstM.bidPbancOrd, '000');
    return success({ result: { noceMap: { odn3ColCn: 'A', bulkPstCn: '<b>변경 &amp; 내용</b>' } } });
  });
  const posts = await fetchPrivateNoticePosts(key, '공400002', fetch);
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision };
  const [section] = getPrivateNoticeDisplay({ bidPbancMap: detail }, posts);
  assert.equal(section.title, '공지사항(변경,취소공고사유 등)');
  assert.equal(section.fields[0].details.find(({ label }) => label === '입찰공고차수').value, '001');
  assert.equal(section.fields[0].details.find(({ label }) => label === '내용').value, '<b>변경 &amp; 내용</b>');
  // 같은 데이터의 펼침 제목은 일반 텍스트로 해석하고, 상세 내용은 기존 HTML 서식을 보존한다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const markup = await renderMarkup(await NoticeDetail({
    notice: { ...key, title: '변경 공고', payload: { result: { bidPbancMap: detail } }, privatePosts: posts },
    links: {},
  }));
  assert.match(markup, /<button(?=[^>]*aria-expanded="false")(?=[^>]*data-slot="accordion-trigger")[^>]*>\(2026\/11\/13\) 변경\(사유\)<svg/);
  assert.doesNotMatch(markup, /<details\b/);
  assert.match(markup, /<b>변경 &amp; 내용<\/b>/);
  assert.equal(await fetchPrivateNoticePosts({ ...key, revision: '000' }, '공400002', fetch), undefined);
});

test('민간공고 기준금액은 개찰 상태 전까지 비공개 값을 숨긴다', async () => {
  const { getPrivateNoticeDisplay } = require('../../../src/entities/notice/model/private-notice-display');
  const detail = { pnprRlsYn: 'N', evlcrtAmt: 123456, bidPbancPgstCd: '진010008' };
  const sections = () => getPrivateNoticeDisplay({ bidPbancMap: detail });
  const field = (title, label) => sections().find((s) => s.title === title).fields.find((f) => f.label === label).value;
  assert.equal(field('공고일반', '게시일시'), '공고게시이전입니다.');
  // 비공개 금액은 단위만 남기지 않고 빈 표시값을 전달한다.
  assert.equal(field('기준금액', '기준금액'), '');
  detail.bidPbancPgstCd = '입160004';
  assert.equal(field('기준금액', '기준금액'), '123,456 원');
});

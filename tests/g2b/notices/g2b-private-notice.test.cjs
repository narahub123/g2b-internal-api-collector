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
    assert.match(html, /class="text-blue-600 dark:text-blue-400">업종명을 클릭시 관련 근거법령/);
    assert.match(html, /class="text-blue-600 dark:text-blue-400">\[\]안의 업종제한/);
    assert.match(html, /class="text-blue-600 dark:text-blue-400">아래는 제한된 업종에 대해/);
    assert.doesNotMatch(html, /aria-label="투찰가능한업종"|데이터가 없음/);
    // 업종 데이터가 있는 관리자 상세에서는 중첩 표에도 공통 순번이 생성된다.
    if (page === admin) {
      // 수집된 원본은 수정하지 않고 화면 테스트에만 업종 행을 추가한다.
      const notice = { ...body.props.notice, payload: { ...body.props.notice.payload,
        result: { ...result, dmLcnsLmtPrmsIntpList: [{ lmtIntpNm: '제한업종' }, { bidPrmsIntpNm: '허용업종' }] } } };
      // 중첩 표에 헤더가 한 번만 출력되고 번호가 데이터 순서를 따르는지 확인한다.
      const nestedHtml = await renderMarkup(createElement(body.type, { ...body.props, notice, renderActions: undefined }));
      assert.match(nestedHtml, /class="text-blue-600 dark:text-blue-400">업종명을 클릭시 관련 근거법령/);
      assert.match(nestedHtml, /class="text-blue-600 dark:text-blue-400">\[\]안의 업종제한/);
      assert.match(nestedHtml, /class="text-blue-600 dark:text-blue-400">아래는 제한된 업종에 대해/);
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

test('민간 단지정보의 홈페이지는 새 탭 링크로 표시한다', async () => {
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');

  const render = async (homepage, organization = '민010001') =>
    renderMarkup(await NoticeDetail({
      notice: {
        number: 'R26BK01827103',
        revision: '000',
        title: '민간 단지 공고',
        payload: {
          result: {
            bidPbancMap: {
              cvlnOrbySeCd: organization,
              grpNm: '테스트 단지',
              hmpgUrl: homepage,
            },
          },
        },
      },
      links: {},
    }));

  // 프로토콜이 없는 주소와 기존 HTTP·HTTPS 주소를 검증한다.
  for (const [homepage, href] of [
    ['www.example.com', 'https://www.example.com/'],
    ['https://example.com', 'https://example.com/'],
    ['http://example.com', 'http://example.com/'],
  ]) {
    const html = await render(homepage);
    const link = html.match(/<a\b[^>]*>[^<]*example\.com<\/a>/)?.[0];

    assert.ok(link);
    assert.ok(link.includes(`href="${href}"`));
    assert.ok(link.includes('target="_blank"'));
    assert.ok(link.includes('rel="noopener noreferrer"'));
    assert.ok(link.endsWith(`>${homepage}</a>`));
  }

  // 빈 홈페이지는 표시하지 않는다.
  assert.doesNotMatch(await render(''), />홈페이지</);

  // 단지 공고가 아니면 단지정보를 표시하지 않는다.
  assert.doesNotMatch(
    await render('www.example.com', '민010005'),
    />단지정보<|>홈페이지</,
  );

  // 웹 주소가 아닌 프로토콜은 링크로 연결하지 않는다.
  assert.doesNotMatch(
    await render('javascript:alert(1)'),
    /href="javascript:/,
  );
});

test("민간 역경매진행은 값 아래에 빨간색 안내를 표시하고 빈 필드는 숨긴다", async () => {
  const {
    NoticeDetail,
  } = require("../../../src/entities/notice/ui/NoticeDetail");

  const detail = {
    bidMthdCd: "입180003",
    minReduRt: 0.2,
    etpsMaxBdngNotm: 5,
    atmtExtsTmmn: 20,
  };

  // 민간 공고의 공통 상세 화면을 렌더링한다.
  const render = async (bidPbancMap) =>
    (
      await renderMarkup(
        await NoticeDetail({
          notice: {
            number: "R26BK01827103",
            revision: "000",
            title: "민간 역경매 공고",
            payload: {
              result: { bidPbancMap },
            },
          },
          links: {},
        }),
      )
    ).replaceAll("<!-- -->", "");

  const html = await render(detail);

  // 각 표시값 아래에 빨간색 안내 문구가 출력되는지 확인한다.
  assert.match(
    html,
    />0\.2<\/div><p class="mt-1 text-destructive">※ 업체투찰가능금액=/,
  );
  assert.match(
    html,
    />5<\/div><p class="mt-1 text-destructive">※ 업체별 투찰횟수는/,
  );
  assert.match(
    html,
    />20<\/div><p class="mt-1 text-destructive">※ 견적마감일시 10분 전에/,
  );

  // 0은 유효한 값이므로 안내와 함께 표시한다.
  const zero = await render({
    ...detail,
    etpsMaxBdngNotm: 0,
    atmtExtsTmmn: 0,
  });
  assert.match(
    zero,
    />0<\/div><p class="mt-1 text-destructive">※ 업체별 투찰횟수는/,
  );
  assert.match(
    zero,
    />0<\/div><p class="mt-1 text-destructive">※ 견적마감일시 10분 전에/,
  );

  // 값이 없는 필드의 안내 문구는 표시하지 않는다.
  const partial = await render({
    bidMthdCd: "입180003",
    minReduRt: 0.2,
  });
  assert.match(partial, /※ 업체투찰가능금액=/);
  assert.doesNotMatch(partial, /※ 업체별 투찰횟수는/);
  assert.doesNotMatch(partial, /※ 견적마감일시 10분 전에/);

  // 모든 값이 비어 있으면 역경매진행 섹션도 숨긴다.
  const empty = await render({
    bidMthdCd: "입180003",
  });
  assert.doesNotMatch(empty, /역경매진행/);

  // 역경매가 아닌 공고에는 안내를 표시하지 않는다.
  const normal = await render({
    ...detail,
    bidMthdCd: "",
  });
  assert.doesNotMatch(normal, /역경매진행/);
  assert.doesNotMatch(normal, /※ 업체투찰가능금액=/);
});

test('민간 첨부는 적용일 및 저장된 코드표와 관계없이 공통 문서구분을 표시한다', async () => {
  const { getPrivateNoticeAttachmentFiles } = require('../../../src/entities/notice/model/private-notice-display');
  const group = '11e81849-11c5-4dfb-92a9-4d73f48e5a47';
  const notice = {
    number: 'R26BK01830344', revision: '000',
    payload: { result: {
      bidPbancMap: { untyAtchFileNo: group },
      bidBsneCndtCrtrCdMap: { bsneCndt1Val: '20000101000000' },
    } },
    documents: { attachments: { dlUntyAtchFileL: ['첨020297', '첨020417', '첨020033', '첨020066', '첨020298', '첨020299', '첨020300', '첨020301', '첨020329', '첨020330', '첨020109'].map((code, index) => ({
      untyAtchFileNo: group, orgnlAtchFileNm: '첨부.pdf', atchFileSqno: index + 1, atchFileKndCd: code, scrnIndtYn: 'Y',
    })) } },
  };
  const expected = ['공고서(원본)', '공고서(변환본)', '규격서', '제안요청서', '내역서', '영문요약서', '과업지시서', '설계지침서', '최종제안요청서 교부안내서', '최종제안요청서', '기타'];
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType), expected);

  notice.privateCodeNames = { 첨02NN005: { 첨020297: '공고서', 첨020109: '기타문서' } };
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType), expected);

  notice.privateCodeNames = { 첨02NN005: { 첨020297: '공고서', 첨020109: '기타문서' }, '첨02NN005:supplement': { 첨020297: '', 첨020109: '' } };
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType), expected);

  notice.privateCodeNames = { 첨02NN005: { 첨020297: '공고서', 첨020109: '기타문서' }, '첨02NN005:supplement': { 첨020297: '공고서(원본)', 첨020109: '기타' } };
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType), expected);

  notice.payload.result.bidBsneCndtCrtrCdMap.bsneCndt1Val = '29990101000000';
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType), expected);

  notice.payload.result.bidBsneCndtCrtrCdMap.bsneCndt1Val = '';
  assert.deepEqual(getPrivateNoticeAttachmentFiles(notice).map((file) => file.documentType), expected);
});

test('민간 첨부의 공통 매핑에 없는 문서구분은 기존 코드표의 명칭을 표시한다', async () => {
  const { getPrivateNoticeAttachmentFiles } = require('../../../src/entities/notice/model/private-notice-display');
  const group = '11e81849-11c5-4dfb-92a9-4d73f48e5a47';
  const notice = {
    number: 'R26BK01830344', revision: '000',
    payload: { result: {
      bidPbancMap: { untyAtchFileNo: group },
      bidBsneCndtCrtrCdMap: { bsneCndt1Val: '20000101000000' },
    } },
    documents: { attachments: { dlUntyAtchFileL: [{
      untyAtchFileNo: group, orgnlAtchFileNm: '첨부.pdf', atchFileSqno: 1, atchFileKndCd: '첨029999', scrnIndtYn: 'Y',
    }] } },
  };
  assert.equal(getPrivateNoticeAttachmentFiles(notice)[0].documentType, undefined);

  notice.privateCodeNames = { 첨02NN005: { 첨029999: '기본명칭' } };
  assert.equal(getPrivateNoticeAttachmentFiles(notice)[0].documentType, '기본명칭');

  notice.privateCodeNames = { 첨02NN005: { 첨029999: '기본명칭' }, '첨02NN005:supplement': { 첨029999: '보충명칭' } };
  assert.equal(getPrivateNoticeAttachmentFiles(notice)[0].documentType, '보충명칭');

  notice.payload.result.bidBsneCndtCrtrCdMap.bsneCndt1Val = '29990101000000';
  assert.equal(getPrivateNoticeAttachmentFiles(notice)[0].documentType, '기본명칭');
});

/**
 * 변경공고 본문의 조회 차수와 화면 표시 차수를 검증한다.
 * @param t 응답을 대체하고 복원하는 테스트 컨텍스트.
 * @returns 저장된 공지를 렌더링하고 기존 최초 차수의 수집 조건을 확인하면 완료된다.
 */
test('민간 변경공고는 이전 차수의 공지 본문을 읽고 현재 차수로 표시한다', async function verifyPrivatePost(t) {
  // 실제 수집 경로에서 저장 응답을 만들고 일반 공지와 같은 컴포넌트에서 표시한다.
  const { cloneElement } = require('react');
  const { fetchPrivateNoticePosts } = require('../../../src/features/collect-g2b/api/private-notice');
  const { privateNoticePostRows } = require('../../../src/entities/notice/model/notice-posts');
  const { NoticePostsSection } = require('../../../src/entities/notice/ui/NoticePostsSection');
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  // 변경공고의 목록은 입력일시와 엔티티가 있는 제목을 가지고 있다.
  const key = { number: 'R26BK01827103', revision: '001' };
  const row = { bbsNo: 'R23AB00000108', pstNo: '123', odn3ColCn: 'A', inptDt: '2026/11/13', pstNm: '변경&#40;사유&#41;' };
  /**
   * 목록 조회와 상세 조회에 대응하는 응답을 제공한다.
   * @param path 수집 요청 경로.
   * @param options POST 요청에 전달한 조회 조건.
   * @returns 요청별 모의 나라장터 성공 응답.
   */
  mockFetch(t, (path, options) => {
    // 목록은 변경공고 사유로 조회되고 상세는 이전 차수로 조회된다.
    if (path.endsWith('/selectBidNoceDetl.do')) {
      assert.equal(JSON.parse(options.body).dlSrchCndtM.odn3ColCn, 'A');
      return success({ result: { noceList: [row] } });
    }
    // 이전 차수의 응답에는 HTML 본문과 민간 공지 유형이 저장된다.
    assert.ok(path.endsWith('/selectBidNoceBulkPstCn.do'));
    assert.equal(JSON.parse(options.body).dlPstM.bidPbancOrd, '000');
    return success({ result: { noceMap: { odn3ColCn: 'A', bulkPstCn: '<b>변경 &amp; 내용</b>' } } });
  });
  // 수집된 응답의 목록 및 상세를 새 공지 영역에 전달한다.
  const posts = await fetchPrivateNoticePosts(key, '공400002', fetch);
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision };
  const markup = await renderMarkup(await NoticeDetail({
    notice: { ...key, title: '변경 공고', payload: { result: { bidPbancMap: detail } }, privatePosts: posts },
    links: {},
  }));
  // 개별 공지는 접혀 있고 디코딩된 전체 제목이 툴팁에 표시된다.
  assert.match(markup, /<button(?=[^>]*aria-expanded="false")(?=[^>]*title="변경\(사유\)")(?=[^>]*data-slot="accordion-trigger")[^>]*>\(2026\/11\/13\) 변경\(사유\)<svg/);
  assert.doesNotMatch(markup, /공지사항\(변경,취소공고사유 등\)|<details/);

  // 사용자가 항목을 펼친 상태로 렌더링해 상세의 기본 펼침과 실제로 표시되는 값을 확인한다.
  const section = NoticePostsSection({ ...key, privateRows: privateNoticePostRows(posts), privateDetails: posts.details });
  const list = section.props.children;
  const opened = await renderMarkup(cloneElement(list, { defaultValue: [list.props.children[0].props.value] }));
  assert.match(opened, /<button(?=[^>]*aria-expanded="true")[^>]*>공지사항 상세<svg/);
  assert.match(opened, /입찰공고차수<\/dt><dd[^>]*>001<\/dd>/);
  assert.match(opened, /공지유형<\/dt><dd[^>]*>변경공고사유<\/dd>/);
  assert.match(opened, /<b>변경 &amp; 내용<\/b>/);
  assert.doesNotMatch(opened, /게시물분류|최종수정일시|공지사항 첨부파일/);

  // 최초 차수의 수집 조건을 유지하면서 이미 저장된 공지는 상세 화면에 노출한다.
  assert.equal(await fetchPrivateNoticePosts({ ...key, revision: '000' }, '공400002', fetch), undefined);
  const initialNotice = { ...key, revision: '000', title: '최초 공고',
    payload: { result: { bidPbancMap: { ...detail, bidPbancOrd: '000' } } }, privatePosts: posts };
  assert.match(await renderMarkup(await NoticeDetail({ notice: initialNotice, links: {} })), /변경\(사유\)/);
  assert.doesNotMatch(await renderMarkup(await NoticeDetail({
    notice: { ...initialNotice, privatePosts: undefined }, links: {},
  })), />공지사항<svg/);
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

/**
 * 민간 공지의 필터링 이후에도 공개 첨부의 원본 인덱스와 추출 키가 유지되는지 확인한다.
 * @returns 공지를 펼친 마크업과 첨부 추출 조회 인수 검증을 마치면 완료된다.
 */
test('민간 공지 첨부는 목록 원본 인덱스와 기존 추출 키를 사용한다', async function verifyPrivatePostAttachments() {
  // 서버 렌더링으로 열린 공지의 파일 표 및 다운로드 링크를 점검한다.
  const { cloneElement } = require('react');
  const { privateNoticePostRows } = require('../../../src/entities/notice/model/notice-posts');
  const { NoticePostsSection } = require('../../../src/entities/notice/ui/NoticePostsSection');
  // 목록 앞에 공지 키가 없는 행을 두어 필터 후 인덱스가 바뀔 수 있는 경우를 재현한다.
  const group = 'c243cfde-1727-4b82-9a08-ec2f45c19b3e';
  const row = { bbsNo: 'R23AB00000108', pstNo: 123, pstNm: '첨부 안내' };
  const file = { untyAtchFileNo: group, scrnIndtYn: 'Y', fileSz: 1024 };
  const posts = {
    list: { result: { noceList: [{}, row] } },
    details: [undefined, {
      raw: { result: { noceMap: { untyAtchFileNo: group, bulkPstCn: '<p>&nbsp;<br></p>' } } },
      attachments: { dlUntyAtchFileL: [
        { ...file, atchFileSqno: 1, orgnlAtchFileNm: '공개 &amp; 파일.pdf', dwnldPrmsYn: 'Y' },
        { ...file, atchFileSqno: 2, orgnlAtchFileNm: '다운로드 제한.pdf', dwnldPrmsYn: 'N' },
        { ...file, atchFileSqno: 3, orgnlAtchFileNm: '숨김.pdf', scrnIndtYn: 'N' },
      ] },
    }],
  };
  // 첨부 표가 호출한 조회 키와 순번을 수집한다.
  const previewCalls = [];
  const section = NoticePostsSection({
    number: 'R26BK01827103', revision: '001',
    privateRows: privateNoticePostRows(posts), privateDetails: posts.details,
    /**
     * 기존 추출 결과의 조회 인수를 기록하고 미리보기 메타데이터를 제공한다.
     * @param source 첨부 카탈로그의 게시글 출처 키.
     * @param fileGroup 통합첨부파일번호.
     * @param seq 첨부 순번.
     * @returns 사용 가능한 추출 결과의 미리보기 메타데이터.
     */
    previewLookup(source, fileGroup, seq) {
      // 공개 다운로드가 허용된 파일만 조회하는지 확인할 수 있도록 호출을 기록한다.
      previewCalls.push([source, fileGroup, seq]);
      return { resultId: 1, signature: 'test-signature', unitCount: 1, format: 'pdf' };
    },
  });
  // 표시할 공지 하나를 펼치면 첨부 표가 기본 펼침 상태로 표시된다.
  const list = section.props.children;
  assert.equal(list.props.children.length, 1);
  const opened = await renderMarkup(cloneElement(list, { defaultValue: [list.props.children[0].props.value] }));
  // 공개 파일에는 기존 저장 인덱스가 붙은 주소가 있고 다운로드 제한 파일에는 링크가 없다.
  assert.match(opened, /<button(?=[^>]*aria-expanded="true")[^>]*>공지사항 첨부파일<svg/);
  assert.match(opened, /\/api\/notices\/R26BK01827103\/001\/attachments\/1\?post=1/);
  assert.match(opened, /공개 &amp; 파일\.pdf/);
  assert.match(opened, /다운로드 제한\.pdf/);
  assert.doesNotMatch(opened, /attachments\/2\?|숨김\.pdf|>공지유형<|>내용<\/dt>/);
  // 추출 버튼에는 카탈로그에 저장된 키와 파일 순번이 사용된다.
  assert.match(opened, /추출 내용 보기/);
  assert.deepEqual(previewCalls, [[JSON.stringify(['private-post', row.bbsNo, row.pstNo]), group, '1']]);
});

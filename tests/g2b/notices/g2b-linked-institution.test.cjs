// 저장소와 외부 요청을 격리해 연계기관 공고 수집 및 표시를 검증한다.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository, renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { mockFetch, session, success } = require('../../helpers/g2b-test-fixtures.cjs');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { getNoticeDisplay, getNoticeAttachmentFiles } = require('../../../src/entities/notice/model/notice-display');
// 공고 유형별로 제목에 전달할 원본 주소를 확인한다.
const { getNoticeOriginalHref } = require('../../../src/entities/notice/model/notice-detail');
const { repository, executeNoticeJob } = initializeRepository();

/** 목록과 상세에서 업무구분 다음에 연계기관 배지가 표시되는지 확인한다. */
test('입찰공고 목록과 상세의 연계기관 배지', async function verifyLinkedBadge() {
  // 실제 제목과 목록 행 컴포넌트를 불러와 서버 렌더링 결과를 비교한다.
  const { createElement } = require('react');
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const { LinkedInstitutionBadge } = require('../../../src/entities/notice/ui/LinkedInstitutionBadge');
  const { CollectionListLabel } = require('../../../src/shared/ui/g2b/CollectionListLabel');
  const { CollectionListItem } = require('../../../src/shared/ui/g2b/CollectionListItem');

  // 업무구분의 존재 여부와 관계없이 연계기관 플래그로 배지를 결정하는 세 사례를 검증한다.
  for (const [businessCode, linkedInstitution] of [['01', true], [undefined, true], ['01', undefined]]) {
    // 목록과 상세에 같은 공고를 전달하고 기존 식별자 및 링크도 함께 확인한다.
    const title = '테스트 입찰공고';
    const number = 'R26BM01076712';
    const href = '/notices/R26BM01076712/000';
    const list = await renderMarkup(createElement(CollectionListItem, { href },
      createElement(CollectionListLabel, {
        identifier: number, title, businessCode,
        additionalBadges: linkedInstitution ? createElement(LinkedInstitutionBadge) : undefined,
      })));
    const detail = await renderMarkup(await NoticeDetail({
      notice: {
        title, number, revision: '000', collectedAt: '2026-01-03',
        payload: { dlUntyBidPbancM: { prcmBsneSeCd: businessCode, untyBidPbancNo: number, untyBidPbancOrd: '000' } },
        documents: { linkedInstitution },
      },
      links: {},
    }));
    // 목록 링크는 배지를 추가한 뒤에도 기존 주소를 가리켜야 한다.
    assert.ok(list.includes(`href="${href}"`));
    // 연계기관 상세만 상단에서 나라장터 원본 링크를 숨긴다.
    assert.equal(detail.includes('>나라장터<'), !linkedInstitution);
    for (const markup of [list, detail]) {
      // 제목, 기존 업무구분 배지, 연계기관의 노출 여부 및 배지 순서를 비교한다.
      assert.ok(markup.includes(title));
      assert.equal(markup.includes('data-business-code="01"'), Boolean(businessCode));
      assert.equal(markup.includes('>연계기관</'), Boolean(linkedInstitution));
      if (businessCode && linkedInstitution) {
        // 업무구분과 연계기관이 함께 있으면 업무구분부터 읽혀야 한다.
        assert.match(markup, /data-business-code="01"[\s\S]*>연계기관<\//);
      }
    }
  }
});

/** 원본 상세 메뉴, 업무구분 우선순위와 코드 누락 시의 주소 생성을 확인한다. */
test('공고 원본 주소는 유형별 메뉴와 확인된 업무구분을 사용한다', function verifyOriginalNoticeHref() {
  // 번호와 차수는 유형과 관계없이 그대로 전달한다.
  const key = { number: 'R26BK01871629', revision: '001' };
  // 원본 코드, 전용 수집 표시, 민간 전용 메뉴 및 구분을 알 수 없는 상세를 검증한다.
  const cases = [
    { payload: { dmItemMap: { prcmBsneSeCd: '01' } }, menu: 'PNPE027_01', code: '01' },
    { payload: { dlUntyBidPbancM: { prcmBsneSeCd: '09' } }, menu: 'PNPE027_01', code: '09' },
    { payload: { dmItemMap: {} }, documents: { technicalService: true }, menu: 'PNPE027_01', code: '05' },
    { payload: { dlBidPbancM: { prcmBsneSeCd: ' ' } }, documents: { foreignGoods: true }, menu: 'PNPE027_01', code: '02' },
    { payload: { dlBidPbancM: { prcmBsneSeCd: ' 01 ' } }, documents: { foreignGoods: true }, menu: 'PNPE027_01', code: '01' },
    { payload: { result: { bidPbancMap: {} }, dmItemMap: { prcmBsneSeCd: '21' } }, menu: 'NNBB002_01', code: '21' },
    { payload: {}, menu: 'PNPE027_01', code: null },
  ];
  // URL을 파싱해 메뉴와 쿼리 값이 각각 기대한 값을 전달하는지 확인한다.
  for (const { payload, documents, menu, code } of cases) {
    // 상세 제목과 같은 함수로 실제 이동 주소를 구성한다.
    const url = new URL(getNoticeOriginalHref({ ...key, payload, documents }));
    assert.equal(url.origin, 'https://www.g2b.go.kr');
    assert.equal(url.pathname, `/link/${menu}/single/`);
    assert.equal(url.searchParams.get('bidPbancNo'), key.number);
    assert.equal(url.searchParams.get('bidPbancOrd'), key.revision);
    assert.equal(url.searchParams.get('prcmBsneSeCd'), code);
  }
});

/**
 * 최상위 섹션에서 표시 데이터와 조회 상태를 구분하는지 검증한다.
 */
test('공고 상세는 빈 본문을 숨기고 링크와 첨부 실패를 표시한다', async function verifyNoticeSections() {
  // 실제 상세 컴포넌트와 보충 링크를 만들 요소 팩터리를 불러온다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const { createElement } = require('react');
  // 입찰진행에는 값이 있는 개찰장소와 빈 HTML 비고를 함께 넣고 금액 0은 관련금액에 둔다.
  const number = 'R26BM01076712';
  // 공고와 이전 파일의 첨부 그룹을 일치시킨다.
  const group = '00000000-0000-0000-0000-000000000001';
  const notice = {
    title: '섹션 &amp;lt; 표시 테스트', number, revision: '000', collectedAt: '2026-01-03',
    payload: { dlUntyBidPbancM: { untyBidPbancNo: number, untyBidPbancOrd: '000',
      prcmBsneSeCd: '01', onbsPlacNm: '개찰 회의실', rmrkCn: '<p>&nbsp;<br></p>',
      oderInstUntyGrpNm: '&lt;b&gt;&lt;/b&gt;', linkInstPbancLnkUrl: 'https://example.com/agency?a=1&b=2',
      linkInstPbncUrl: 'https://example.com/notice',
      dmstNm: '&nbsp;', bgtAmt: 0, untyAtchFileNo: group } },
  };
  // 정상 빈 목록, 조회 실패, 이전 파일을 보존한 실패를 차례로 렌더링한다.
  const files = { dlUntyAtchFileL: [{
    untyAtchFileNo: group, atchFileSqno: '1', orgnlAtchFileNm: '보존문서&#40;첨부&#41;.pdf', scrnIndtYn: 'Y',
  }] };
  for (const [unavailable, attachments] of [[[], undefined], [['attachments'], undefined], [['attachments'], files]]) {
    // 연계기관 공고일반은 유지하고 보충 링크를 새 연관정보에 렌더링한다.
    const html = await renderMarkup(await NoticeDetail({
      notice: { ...notice, documents: { linkedInstitution: true, unavailable, attachments } },
      links: {},
      supplementalRelations: createElement('a', { href: '/relation' }, '보충 링크'),
    }));
    // 입찰진행은 유지하고 값이 있는 필드만 라벨과 함께 표시한다.
    assert.match(html, />입찰진행<[\s\S]*>개찰장소<[\s\S]*>개찰 회의실</);
    assert.doesNotMatch(html, />비고<|>입찰서접수 개시일시</);
    // 링크의 태그는 문자로 표시하며 주소와 제목의 중첩 엔티티는 그대로 보존한다.
    assert.match(html, /href="https:\/\/example\.com\/agency\?a=1&amp;b=2"[^>]*>&lt;b&gt;&lt;\/b&gt;<\/a>/);
    // 공고기관은 같은 탭을 유지하고 공고서만 새 탭에 필요한 속성을 사용한다.
    const agencyLink = html.match(/<a\b[^>]*href="https:\/\/example\.com\/agency\?a=1&amp;b=2"[^>]*>/)?.[0];
    const announcementLink = html.match(/<a\b[^>]*href="https:\/\/example\.com\/notice"[^>]*>/)?.[0];
    assert.ok(agencyLink);
    assert.doesNotMatch(agencyLink, /\btarget=|\brel=/);
    assert.ok(announcementLink);
    assert.match(announcementLink, /\btarget="_blank"/);
    assert.match(announcementLink, /\brel="noopener noreferrer"/);
    assert.match(html, /섹션 &amp;lt; 표시 테스트/);
    assert.doesNotMatch(html, />수요기관</);
    // 원래 관련금액을 보존하고 보충 링크는 새 영역에 표시한다.
    assert.match(html, />관련금액</);
    assert.match(html, />0 원</);
    assert.doesNotMatch(html, />추정가격</);
    assert.match(html, />연관정보<[\s\S]*href="\/relation"/);
    // 첨부가 보이는 경우에는 그 앞에, 없으면 상세 맨 마지막에 배치한다.
    const headings = [...html.matchAll(/<h2\b[^>]*><button\b[^>]*>([^<]+)/g)].map(([, title]) => title);
    assert.deepEqual(headings.slice(unavailable.length ? -2 : -1), unavailable.length ? ['연관정보', '첨부파일'] : ['연관정보']);
    // 실패한 첨부는 정상 빈 목록 문구 없이 실패를 알리고 보존 파일을 표시한다.
    assert.equal(html.includes('>첨부파일<'), unavailable.length > 0);
    assert.equal(html.includes('파일첨부를 가져오지 못했습니다.'), unavailable.length > 0);
    assert.equal(html.includes('보존문서(첨부).pdf'), Boolean(attachments));
    assert.ok(!html.includes('조회된 내역이 없습니다.'));
  }
  // 보충 링크 없이 계약만 있는 경우에도 새 영역을 표시하고 식별자 중복을 제거한다.
  const contract = { number: 'TEST-CONTRACT', revision: '000' };
  const contractOnly = await renderMarkup(await NoticeDetail({
    notice: { ...notice, documents: { linkedInstitution: true }, contracts: [contract, contract] },
    links: {
      /** @returns 이 테스트에서 계약현황을 식별할 상세 주소. */
      contractPath: () => '/contract-only',
    },
  }));
  // 계약현황은 맨 끝의 연관정보에서 한 번만 표시한다.
  const [body, relations] = contractOnly.split('>연관정보<');
  assert.doesNotMatch(body, /TEST-CONTRACT/);
  assert.equal([...relations.matchAll(/href="\/contract-only"/g)].length, 1);
  // 관계가 비어 있는 공고는 빈 연관정보 제목도 숨긴다.
  const empty = await renderMarkup(await NoticeDetail({
    notice: { ...notice, documents: { linkedInstitution: true } },
    links: {},
  }));
  assert.doesNotMatch(empty, />연관정보</);
});

// 내자는 통합번호 진입을, 외자는 연계기관 번호와 원본 차수로 진입하는 경로를 확인한다.
for (const [unified, source, business, direct] of [
  ['R26BM01076712', '2026LPM013151757', '01', true],
  ['R26BM01076156', '9260003', '02', false],
]) {
  /**
   * 목록의 두 공고 식별자를 구분해 전용 API를 조회하고 새 원본을 재사용하는지 확인한다.
   * @param t 외부 통신을 대체할 테스트 컨텍스트.
   */
  test(`${unified} 연계기관 전용 상세를 수집한다`, async (t) => {
    // 목록과 상세는 각각 실제 응답에서 사용하는 별도의 번호와 차수로 구성한다.
    const key = { number: direct ? unified : source, revision: '000' };
    const row = {
      untyBidPbancNo: unified, untyBidPbancOrd: '000', bidPbancUntyNo: source, bidPbancUntyOrd: '00',
      untyBidPbancRegTyCd: '통050001', prcmBsneSeCd: business,
    };
    const data = {
      untyBidPbancNo: unified, untyBidPbancOrd: '000', bidPbancUntyNo: source, prcmBsneSeCd: business,
      bidPbancNm: '연계기관 공고', jintSyddCmnMthoNm: '공동이행', engPbncUrl: 'https://example.com/summary',
      slprRcptBgngDt: '2026-12-01 10:00:00', bgtAmt: 1000,
    };
    // 세션과 업무진행 조회를 격리하고 전용 상세 제출을 확인한다.
    let detailCalls = 0;
    mockFetch(t, (path, options) => {
      // 부가 조회에는 빈 결과를 반환하고 상세 요청은 전용 경로만 허용한다.
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
      detailCalls += 1;
      assert.equal(path, '/pn/pnp/pnpe/UntyBidPbanc/selectLinkInstBidPbancDtl.do');
      assert.equal(new Headers(options.headers).get('submissionid'), 'FIUA027_01_wframe_popupCnts_bukWfrm_sbmSrch');
      assert.deepEqual(JSON.parse(options.body), { dlUntyBidPbancSrchM: { untyBidPbancNo: unified, untyBidPbancOrd: '000' } });
      return success({ dlUntyBidPbancM: data });
    }, ({ startIndex, bidPbancNo, untyBidPbancNo }) => {
      // 목록 검색에 진입 번호와 같은 체계의 필드를 쓰는지 확인한다.
      assert.deepEqual([bidPbancNo, untyBidPbancNo], direct ? ['', unified] : [source, '']);
      return startIndex === 1 ? [row] : [];
    });
    // 다수공급자계약 코드가 함께 와도 연계기관 상세를 우선하고 원본을 같은 키에 저장한다.
    const { notice } = await collectNotice(key, '낙030004');
    assert.equal(detailCalls, 1);
    assert.equal(notice.documents.linkedInstitution, true);
    assert.deepEqual(notice.payload, { ErrorCode: 0, dlUntyBidPbancM: data });
    await repository.save(notice);
    assert.deepEqual((await repository.findUsableNotice(key))?.payload, notice.payload);
    // 화면의 섹션 순서와 업무구분에 따른 링크 및 공동수급 항목을 확인한다.
    const sections = getNoticeDisplay(notice.payload, notice.documents, () => undefined);
    // 표시 단계의 배치와 노출 판정에 사용할 연관정보 후보를 반환한다.
    assert.deepEqual(sections.map(({ title }) => title), ['공고일반', '입찰진행', '관련금액', '첨부파일', '연관정보']);
    assert.equal(sections[0].fields.some(({ label }) => label === 'Bid Summary'), business === '02');
    assert.equal(sections[1].fields.some(({ label }) => label === '공동수급협정서 구성방식'), business === '01');
  });
}

// 지역값의 개수, 빈 순번 및 이전 저장본의 필드 누락에 따른 상세 표시를 확인한다.
for (const [label, regions, expected] of [
  ['세 지역', { odn1LmtLgdngNm: ' 서울특별시 ', odn2LmtLgdngNm: '경기도', odn3LmtLgdngNm: '인천광역시' }, '[서울특별시][경기도][인천광역시]'],
  ['첫 지역만', { odn1LmtLgdngNm: '서울특별시' }, '[서울특별시]'],
  ['뒤 두 지역만', { odn1LmtLgdngNm: ' ', odn2LmtLgdngNm: '경기도', odn3LmtLgdngNm: '인천광역시' }, '[경기도][인천광역시]'],
  ['모두 빈값', { odn1LmtLgdngNm: '', odn2LmtLgdngNm: ' ', odn3LmtLgdngNm: null }, undefined],
  ['모두 누락', {}, undefined],
]) {
  /** 외자 연계기관 상세의 입찰진행 필드에 지역값이 있을 때만 원본 순서로 표시되는지 확인한다. */
  test(`연계기관 참가가능지역 표시: ${label}`, function verifyRegionDisplay() {
    // 수집 당시의 원본 상세 맵을 화면의 표시 모델에 직접 전달한다.
    const sections = getNoticeDisplay(
      { dlUntyBidPbancM: { prcmBsneSeCd: '02', ...regions } },
      { linkedInstitution: true },
      undefined,
    );
    // 개찰장소부터 비고까지 확인해 참가가능지역의 값과 위치 및 빈 행 생략을 검증한다.
    const tail = sections[1].fields.slice(expected === undefined ? -3 : -4);
    assert.deepEqual(tail, [
      { label: '개찰장소', value: '' },
      ...(expected === undefined ? [] : [{ label: '참가가능지역', value: expected }]),
      { label: '입찰자격', value: '' },
      { label: '비고', value: '' },
    ]);
  });
}

// 검증을 거절해야 하는 필드와 통신 실패를 각각 독립적인 작업으로 실행한다.
for (const [label, change] of [
  ['번호 불일치', { untyBidPbancNo: 'R26BM01076712' }],
  ['차수 불일치', { untyBidPbancOrd: '001' }],
  ['업무구분 불일치', { prcmBsneSeCd: '01' }],
  ['API 오류', null],
]) {
  /**
   * 전용 상세 오류 시 저장 작업이 기존 통합 상세를 유지하는지 확인한다.
   * @param t 해당 응답을 격리하는 테스트 컨텍스트.
   */
  test(`연계기관 상세 ${label}에서 이전 저장본을 유지한다`, async (t) => {
    // 대표 공고와 다른 차수에 기존 상세를 미리 저장한다.
    const key = { number: '9260003', revision: '002' };
    const previous = { ...key, title: '이전 저장 공고', collectedAt: '2026-01-01T00:00:00Z', payload: {
      dlUntyBidPbancM: { bidPbancUntyNo: key.number, bidPbancUntyOrd: '02', prcmBsneSeCd: '02' },
    } };
    await repository.save(previous);
    // 전용 키를 포함한 큐 입력에 손상된 응답을 전달한다.
    mockFetch(t, (path) => {
      // 세션 및 업무진행은 정상 응답을 사용한다.
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
      assert.ok(path.endsWith('/selectLinkInstBidPbancDtl.do'));
      return change ? success({ dlUntyBidPbancM: {
        untyBidPbancNo: 'R26BM01076156', untyBidPbancOrd: '002', bidPbancUntyNo: key.number,
        bidPbancNm: '새 공고', prcmBsneSeCd: '02', ...change,
      } }) : new Response('', { status: 500 });
    });
    // 강제 재수집 결과는 실패이고 기존 원본은 같은 키에서 다시 읽을 수 있다.
    const outcome = await executeNoticeJob({ id: 1, force: true, executions: 1, input: {
      ...key, methodCode: '', lookup: {
        registrationType: '통050001', businessCode: '02', rawRevision: '02',
        linkedInstitutionKey: { number: 'R26BM01076156', revision: '002' },
      },
    } });
    assert.equal(outcome.kind, 'failure');
    assert.match(outcome.error, change ? /상세 응답/ : /API 요청에 실패/);
    assert.deepEqual((await repository.findUsableNotice(key))?.payload, previous.payload);
  });
}

// 통합입찰공고번호에 따른 연계기관 첨부 조회 출처를 검증한다.
for (const [number, bsnePath, tblNm, colNm] of [
  ['R26BM01076156', 'PNPE', 'PBANC_UNTY_BID_PBANC', 'UNTY_ATCH_FILE_NO'],
  ['T26BM01076156', 'PNPE', 'PBANC_UNTY_BID_PBANC', 'UNTY_ATCH_FILE_NO'],
  ['20241248573', 'pnpe', 'VW_입찰_통합입찰공고정보', '저장위치명'],
]) {
  /**
   * 첨부가 있는 연계기관 공고의 조회 출처와 기존 다운로드 주소를 확인한다.
   * @param t 전용 상세와 첨부 목록을 대체하는 테스트 컨텍스트.
   */
  test(`${number} 연계기관 공개 첨부는 번호별 첨부 출처를 사용한다`, async (t) => {
    const key = { number, revision: '000' };
    const group = '00000000-0000-0000-0000-000000000001';
    let attachments = 0;

    mockFetch(t, (path, options) => {
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
      if (path.endsWith('/selectLinkInstBidPbancDtl.do')) return success({ dlUntyBidPbancM: {
        untyBidPbancNo: key.number,
        untyBidPbancOrd: key.revision,
        bidPbancUntyNo: '9260003',
        bidPbancNm: '첨부가 있는 연계기관 공고',
        prcmBsneSeCd: '02',
        untyAtchFileNo: group,
        linkInstPbancLnkUrl: 'agency.example.com',
        linkInstPbncUrl: 'https://example.com/notice',
        engPbncUrl: 'javascript:invalid',
      } });

      assert.ok(path.endsWith('/selectUntyAtchFileList.do'));
      attachments += 1;

      // 번호별 첨부 조회 설정과 기존 그룹 번호를 확인한다.
      const input = JSON.parse(options.body).dlUntyAtchFileM;
      assert.equal(input.untyAtchFileNo, group);
      assert.equal(input.bsnePath, bsnePath);
      assert.equal(input.tblNm, tblNm);
      assert.equal(input.colNm, colNm);

      return success({ dlUntyAtchFileL: [
        {
          untyAtchFileNo: group,
          atchFileSqno: '1',
          orgnlAtchFileNm: '공고문.pdf',
          scrnIndtYn: 'Y',
          dwnldPrmsYn: 'Y',
        },
      ] });
    });

    const { notice } = await collectNotice(key, '', undefined, {
      registrationType: '통050001',
      businessCode: '02',
      rawRevision: '00',
      linkedInstitutionKey: key,
    });

    assert.equal(attachments, 1);

    // 조회 출처가 달라져도 기존 공개 첨부와 다운로드 주소를 유지한다.
    const [file] = getNoticeAttachmentFiles(notice.payload, notice.documents);
    assert.equal(new URL(file.href).searchParams.get('bidPbancNo'), key.number);

    const [general] = getNoticeDisplay(notice.payload, notice.documents, () => undefined);
    assert.equal(general.fields.find(({ label }) => label === '공고기관').href, 'http://agency.example.com/');
    assert.equal(general.fields.find(({ label }) => label === '공고서').href, 'https://example.com/notice');
    assert.equal(general.fields.find(({ label }) => label === 'Bid Summary').href, undefined);
  });
}

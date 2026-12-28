const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository, renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { getNoticeDisplay, getNoticeProposalFiles } = require('../../../src/entities/notice/model/notice-display');
const { maintenancePage, success, session, mockFetch } = require('../../helpers/g2b-test-fixtures.cjs');
initializeRepository();

/**
 * 기술용역 전용 요청과 응답 원본 보존을 검증한다.
 * @param t 외부 상세 및 부가 조회를 대체할 테스트 컨텍스트.
 */
test('기술용역 상세는 전용 API와 담당자 배열을 사용한다', async (t) => {
  // 기술용역 HAR의 공고 식별자와 기술용역 배열 구조를 재현한다.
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
    // 입찰공고 HAR의 전용 경로, 헤더와 공고 식별자를 검증한다.
    assert.equal(path, '/pn/pnp/pnpe/TechBidPbac/selectTechAnncMngV.do');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('submissionid'), 'mf_wfm_container_mainWframe_selectTechAnncMngV');
    assert.equal(JSON.parse(headers.get('menu-info')).menuCangVal, 'PNPE027_01');
    assert.equal(headers.get('usr-id'), 'null');
    assert.ok(headers.get('cookie'));
    assert.equal(headers.get('referer'), 'https://www.g2b.go.kr/');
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
  // 공통 순번이 붙은 기초금액 공개 표에도 연결된 조회 버튼이 남아야 한다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const markup = await renderMarkup(await NoticeDetail({ notice: { ...notice, payload: displayPayload }, links: {} }));
  const amountTable = markup.match(/<table[^>]*aria-label="기초금액공개"[\s\S]*?<\/table>/)?.[0];
  assert.ok(amountTable);
  assert.match(amountTable, /<tr><th[^>]*>No<\/th>/);
  assert.match(amountTable, /<button[^>]*aria-controls="[^"]+"[^>]*>기초금액조회<\/button>/);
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
test('기술용역 표시 규칙은 전용 수집 자료에만 적용한다', async () => {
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
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  // 공통 상세에서 빈 후보를 제외한 화면 순서를 확인한다.
  const markup = await renderMarkup(await NoticeDetail({
    notice: { payload, documents: { technicalService: true }, title: '기술용역',
      number: 'R26BK01864837', revision: '000' },
    links: { noticePath: () => undefined },
  }));
  // 최상위 제목을 원래 순서대로 읽고, 모델에서는 관련공고 변환값을 확인한다.
  const headings = [...markup.matchAll(/<h2\b[^>]*><button\b[^>]*>([^<]+)</g)].map(([, title]) => title);
  assert.deepEqual(headings, ['공고일반', '입찰진행정보', '평가(SOQ)', '가격', '담당자정보 목록', '연관정보']);
  assert.equal(display.find(({ title }) => title === '평가(SOQ)').fields.find(({ label }) => label === '배점기준(SOQ)').value, '42 %');
  assert.deepEqual(display.find(({ title }) => title === '연관정보').relatedNotices, [{ number: 'R26BK01864837', revision: '001' }]);
  // 이전 자료는 일반 공고 상세를 열 수 있고 전용 섹션은 나오지 않는다.
  const legacy = getNoticeDisplay(payload, undefined, () => undefined);
  assert.ok(legacy.some(({ title }) => title === '공고일반'));
  assert.ok(legacy.every(({ title }) => title !== '평가(SOQ)' && title !== '담당자정보 목록'));
});

/** 설계공모 면적과 통과기준점수의 포맷 및 단위를 검증한다. */
test('기술용역 설계공모 면적과 통과기준점수는 소수점 형식과 단위를 표시한다', () => {
  const payload = {
    dmItemMap: { prcmBsneSeCd: '05', scsbdMthdCd: '낙030017', stdPbancDocAplcnYn: 'Y', scsbdMthdDtlsCrtrNo: '00115' },
    dmItemSubMap2: { cstrnBldsSqms: 1234.5, cstrnGfa: 5678.9, gttrCrtrScr1: 85.5 },
  };
  const display = getNoticeDisplay(payload, { technicalService: true }, () => undefined);
  const fields = display.find(({ title }) => title === '설계공모 기본정보').fields;
  assert.equal(fields.find(({ label }) => label === '공사규모(대지면적)').value, '1,234.5 ㎡');
  assert.equal(fields.find(({ label }) => label === '공사규모(건축연면적)').value, '5,678.9 ㎡');
  assert.equal(display.find(({ title }) => title === '설계공모 1단계').fields.find(({ label }) => label === '통과기준점수').value, '85.5 점');
});

/** 제안발표순서 유의사항의 표시 조건과 원문 및 색상을 검증한다. */
test('기술용역 제안발표순서 유의사항은 모든 표시 조건을 충족할 때만 표시한다', () => {
  const payload = {
    dmItemMap: { prcmBsneSeCd: '05', scsbdMthdCd: '낙030005', prsntnYn: 'Y' },
    dmEvlStepMap: { evlDocSbmsnElctHdwrSeCd: '전010001', evlSysUtztnYn: 'Y' },
  };
  const display = getNoticeDisplay(payload, { technicalService: true }, () => undefined);
  const fields = display.find(({ title }) => title === '제안발표순서').fields;
  assert.deepEqual(fields.find(({ label }) => label === '유의사항').guidanceLines, [[
    { text: '사업관리자(발표자)는 평가일 이전까지 나라장터 회원 가입을 하여야 하며, 나라장터 회원 가입을 하지 않은 사업관리자(발표자)는 평가에 참여하실 수 없습니다.', color: 'red' },
  ]]);

  // 표시 조건 중 하나라도 충족하지 않으면 유의사항을 숨긴다.
  const cases = [
    ['dmItemMap', 'scsbdMthdCd', '낙030001'],
    ['dmEvlStepMap', 'evlDocSbmsnElctHdwrSeCd', ''],
    ['dmEvlStepMap', 'evlSysUtztnYn', 'N'],
    ['dmItemMap', 'prsntnYn', 'N'],
  ];
  for (const [map, key, value] of cases) {
    const modified = { ...payload, [map]: { ...payload[map], [key]: value } };
    const display = getNoticeDisplay(modified, { technicalService: true }, () => undefined);
    assert.equal(display.find(({ title }) => title === '제안발표순서')?.fields.find(({ label }) => label === '유의사항'), undefined);
  }
});

/** 제안요청번호에 따른 공개 첨부문서의 표시 제외 조건을 검증한다. */
test('기술용역 제안요청번호가 T 또는 R로 시작하면 특정 첨부문서를 제외한다', () => {
  const payload = {
    dmItemMap: { prcmBsneSeCd: '05', scsbdMthdCd: '낙030005' },
  };
  const rows = [
    { rfpAtchFileKndCd: '첨020066', rfpAtchDocRlsYn: 'Y', orgnlAtchFileNm: '제안요청서.pdf' },
    { rfpAtchFileKndCd: '첨020195', rfpAtchDocRlsYn: 'Y', orgnlAtchFileNm: '긴급발주사유서.pdf' },
    { rfpAtchFileKndCd: '첨020197', rfpAtchDocRlsYn: 'Y', orgnlAtchFileNm: '대기업참여제한예외사유서.pdf' },
  ];

  // 제안요청번호의 접두사에 따른 문서 표시 여부를 검증한다.
  const cases = [
    { rfpNo: 'T123', expected: ['제안요청서'] },
    { rfpNo: 'R123', expected: ['제안요청서'] },
    { rfpNo: 'A123', expected: ['제안요청서', '긴급발주사유서', '대기업참여제한예외사유서'] },
    { rfpNo: '', expected: ['제안요청서', '긴급발주사유서', '대기업참여제한예외사유서'] },
  ];
  for (const { rfpNo, expected } of cases) {
    const documents = {
      technicalService: true,
      proposal: { dlRfpM: { rfpNo }, dlUntyAtchFileL: rows },
    };
    const files = getNoticeProposalFiles(payload, documents);
    assert.deepEqual(files.map(({ documentType }) => documentType), expected);
  }
});

/** 공동수급 구성방식에 따른 지역제한 안내 문구 치환을 검증한다. */
test('기술용역 지역제한 안내 문구는 공동수급 구성방식에 따라 치환한다', async (t) => {
  // 공동수급 구성방식과 안내 문구에 따른 표시 결과를 검증한다.
  const cases = [
    { name: '공동수급 구성방식 없음', code: '', guide: '단독으로 입찰', expected: '입찰' },
    { name: '공동수급 구성방식 있음', code: '공500005', guide: '단독으로 입찰', expected: '단독으로 입찰' },
    { name: '치환 대상 문구 없음', code: '', guide: '입찰', expected: '입찰' },
    { name: '안내 문구 없음', code: '', guide: null, expected: undefined },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const payload = {
        dmItemMap: {
          prcmBsneSeCd: '05', rgnLmtYn: 'Y', rgnLmtYnNm: '지역제한',
          jintSyddCmnMthoCd: scenario.code, rgnLmtGuidCn: scenario.guide,
        },
      };
      // 전용 표시 모델의 안내 문구와 원본 값 보존을 확인한다.
      const display = getNoticeDisplay(payload, { technicalService: true }, () => undefined);
      const section = display.find(({ title }) => title === '입찰자격');
      assert.ok(section);
      assert.equal(section.fields.find(({ label }) => label === ' ')?.value, scenario.expected);
      assert.equal(payload.dmItemMap.rgnLmtGuidCn, scenario.guide);
    });
  }
});

/**
 * 입찰공고 상세의 공개 여부가 평가결과 수집으로 연결되는지 검증한다.
 * @param t 기술용역 상세와 평가 API를 대체할 테스트 컨텍스트.
 */
test('입찰공고 상세의 공개 여부로 설계공모 평가결과를 조회한다', async (t) => {
  // 두 HAR가 공통으로 조회한 공고번호와 차수를 사용한다.
  const key = { number: 'R26BK01724690', revision: '000' };
  const identity = { bidPbancNo: key.number, bidPbancOrd: key.revision };
  // 발급 쿠키에 번호를 붙여 후속 평가 요청에서 같은 세션을 사용하는지 확인한다.
  let issued = 0;
  let evaluationCookie;
  let resultCalls = 0;
  mockFetch(t, (path, options) => {
    // 세션 발급 및 수집 보조 요청에 응답한다.
    if (path === '/') return new Response('공개 조회', { headers: { 'Set-Cookie': `testSession=${++issued}; Path=/; Secure` } });
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    // 입찰공고 요청 화면과 익명 세션에 따라 공개 여부 필드가 달라지는 원본 응답을 재현한다.
    const headers = new Headers(options.headers);
    if (path.endsWith('/selectTechAnncMngV.do')) {
      // 기본 상세 요청에도 발급된 익명 세션이 포함되어야 한다.
      const cookie = headers.get('cookie');
      assert.match(cookie ?? '', /^testSession=\d+$/);
      assert.equal(headers.get('usr-id'), 'null');
      assert.equal(headers.get('referer'), 'https://www.g2b.go.kr/');
      return success({
        dmItemMap: { ...identity, bidPbancNm: '공개 설계공모', prcmBsneSeCd: '05', scsbdMthdCd: '낙030017',
          ...(JSON.parse(headers.get('menu-info')).menuCangVal === 'PNPE027_01' && cookie
            ? { pssrpEvlRsltRlsYn: 'Y' } : {}) },
        dmItemSubMap2: { evlSysUtztnYn1: 'Y' },
      });
    }
    // 평가 등록 건수와 공개 결과 요청에도 익명 세션이 포함되어야 한다.
    const cookie = headers.get('cookie');
    assert.match(cookie ?? '', /^testSession=\d+$/);
    assert.equal(headers.get('usr-id'), 'null');
    // 병행 요청 중 먼저 도착한 평가 요청의 세션을 기록해 후속 요청과 비교한다.
    evaluationCookie ??= cookie;
    assert.equal(cookie, evaluationCookie);
    if (path.endsWith('/selectEvstInfo.do')) return success({ result: [] });
    assert.ok(path.endsWith('/selectDpcsEvlRsltPvLst.do'), path);
    assert.equal(headers.get('submissionid'), 'mf_wfm_container_mainWframe_wframe4_DesignPbcsEvlRsltPV_wframe_popupCnts_selectDpcsEvlRsltPvLst');
    resultCalls++;
    return success({ dlSrchEvlRsltL: [{ etpsNm: '공개 업체' }] });
  });
  // 상세 수집 진입점에서 공개 플래그를 읽고 결과 원본을 저장 대상으로 넘긴다.
  const { notice } = await collectNotice(key, '낙030017', assert.fail, {
    registrationType: '', businessCode: '05', rawRevision: '000',
  });
  assert.equal(resultCalls, 1);
  assert.equal(notice.documents.evaluation.result.dlSrchEvlRsltL[0].etpsNm, '공개 업체');
});

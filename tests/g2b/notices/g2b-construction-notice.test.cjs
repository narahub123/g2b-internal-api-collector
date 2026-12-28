const assert = require('node:assert/strict');
const { test } = require('node:test');
const { renderMarkup, initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { getNoticeDisplay } = require('../../../src/entities/notice/model/notice-display');
const { success, session, mockFetch } = require('../../helpers/g2b-test-fixtures.cjs');
const { repository, queue, executeNoticeJob } = initializeRepository();
const { collectSingleNotice } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });

/**
 * 재현 공고의 공사 상세 요청과 원본 저장을 확인한다.
 * @param t 나라장터 조회를 대체하는 테스트 컨텍스트.
 */
test('공사 업무진행 행으로 공사 전용 상세를 수집한다', async (t) => {
  // HAR에서 확인한 공고 식별자, 업무구분, 낙찰방법과 응답 배열을 재현한다.
  const key = { number: 'R26BK01863588', revision: '000' };
  // 화면에서 공사 응답으로 구별할 수 있도록 전용 A 정보와 진행 목록을 제공한다.
  const payload = {
    dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '07', bidPbancNm: '공사 공고',
      lcrtTyCd: '계040002', aamtInfoYn: 'N', stdCtrtMthdCd: '계030004', pnprDcsnMthoCd: '예050002', lisBidYn: 'N' },
    dmAamtMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '07', aamtinfosumamt: 0 },
    // 빈 행은 제외하고 일정 순번만 있는 행은 유지할 수 있도록 서로 다른 원본 행을 제공한다.
    dmItemList1: [
      {},
      {
        ord: 42,
        subject: '입찰서 제출',
        prgNm: '전자입찰',
        startDt: '2026/12/28 09:00',
        endDt: '2026/12/29 18:00',
        placNm: '나라장터',
      },
      { ord: 87 },
    ],
    dmItemList3: [{ dmstUntyGrpNm: '수요기관' }],
    dmEtpsGrpList: [{ etpsUntyGrpNm: '표시 조건 확인용 업체' }],
  };
  // 다른 차수의 업무구분을 건너뛰고 일치하는 행에서 요청 값을 가져오는지 검사한다.
  mockFetch(t, (path, options) => {
    // 기존 세션과 부가 조회는 정상 빈 응답을 반환한다.
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [
      { bidPbancNo: key.number, bidPbancOrd: '001', prcmBsneSeCd: '09' },
      { ...payload.dmItemMap, scsbdMthdCd: '낙030009' },
    ] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    // 공사 원본 요청 경로와 전달 값을 확인한 뒤 상세 원본을 돌려준다.
    assert.equal(path, '/pn/pnp/pnpe/facilBidPbac/selectFacilAnncMngV.do');
    assert.deepEqual(JSON.parse(options.body).dmItemMap, {
      bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: '07', scsbdMthdCd: '낙030009', currentPage: 1,
    });
    return success(payload);
  });
  // 수집 결과가 공사 원본을 보존하고 상세에 공사 진행 정보를 노출하는지 확인한다.
  const { notice } = await collectNotice(key, '');
  assert.deepEqual(notice.payload.dmAamtMap, payload.dmAamtMap);
  // HAR의 지명업체 행과 A 정보는 원본 공개 조건에 따라 숨기고 공사 수요기관 배열은 표시한다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  // 모델에 빈 후보가 남아 있어도 사용자가 보는 제목은 공통 상세에서 결정한다.
  const markup = await renderMarkup(await NoticeDetail({ notice, links: {} }));
  // 데이터가 있는 섹션과 유형 조건에서 제외한 섹션을 렌더링 결과에서 구분한다.
  assert.match(markup, />입찰진행정보<svg/);
  assert.match(markup, />수요기관 담당자정보 목록<svg/);
  assert.doesNotMatch(markup, />지명업체<svg|>A 정보<svg/);
  // 원본 순번이나 제거된 빈 행과 관계없이 남은 두 행을 1, 2로 표시한다.
  const scheduleTable = markup.match(/<table[^>]*aria-label="입찰진행정보"[\s\S]*?<\/table>/)?.[0];
  assert.ok(scheduleTable);
  assert.deepEqual([...scheduleTable.matchAll(/<tr[^>]*><td[^>]*>(\d+)<\/td>/g)].map(([, number]) => number), ['1', '2']);

  // 입찰진행정보의 헤더는 가운데 정렬한다.
  assert.match(scheduleTable, /<table[^>]*class="[^"]*text-center[^"]*"/);

  // 첫 번째 행의 순번과 데이터 열이 원본 정렬 순서를 따르는지 확인한다.
  const firstRow = scheduleTable.match(/<tbody[^>]*>\s*<tr[^>]*>([\s\S]*?)<\/tr>/)?.[1];
  assert.ok(firstRow);

  const cellClasses = [...firstRow.matchAll(/<td[^>]*class="([^"]*)"/g)]
    .map(([, className]) => className);

  assert.equal(cellClasses.length, 6);
  assert.doesNotMatch(cellClasses[0], /text-left|text-right/);
  assert.match(cellClasses[1], /text-left/);
  assert.match(cellClasses[2], /text-left/);
  assert.match(cellClasses[3], /text-center/);
  assert.match(cellClasses[4], /text-center/);
  assert.match(cellClasses[5], /text-left/);
});

/**
 * 공사 상세가 원본 배열과 공개 조건을 사용하고 규격서 다운로드를 다시 검증하는지 확인한다.
 * @param t 나라장터 응답을 대체하는 테스트 컨텍스트.
 */
test('공사 상세와 전용 첨부는 원본 표시 및 다운로드 조건을 적용한다', async (t) => {
  // 재현 공고와 별개로 공개·비공개 규격서를 모두 가진 공사 픽스처를 구성한다.
  const key = { number: 'R26BK01863589', revision: '000' };
  const group = '8a2b6693-88ea-43a0-9c96-890dd66105cb';
  const detail = {
    bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '공사 전용 상세',
    prcmBsneSeCd: '07', prcmMthoSeCd: '조020001', pbancSpecUntyAtchFileNo: group, lisBidYn: 'Y',
    isPpsYn: 'Y', smitRlsPrnmntDt: '20261201100000', mindCd: 'MAIN', lcrtTyCd: '계040002',
    mindNm: '주공종', intpEvlRt: 65, aamtInfoYn: 'Y', stdCtrtMthdCd: '계030002',
  };
  // 규격서 목록은 파일 종류·순번을 제공하고 공개 상태는 다운로드 메타데이터에서도 검증한다.
  const specification = { atchFileSqno: 1, atchFileKndCd: '첨020214', orgnlAtchFileNm: '심사.pdf', untyAtchFileNo: group };
  const quantity = { ...specification, atchFileSqno: 2, atchFileKndCd: '첨020213', orgnlAtchFileNm: '내역.BiD.zip' };
  const payload = {
    dmItemMap: detail,
    dmItemList2: [{ subIntpNm: '전체 공종', subIntpEvlRt: 100 }],
    dmItemList3: [{ dmstUntyGrpNm: '수요기관', tlphNo: '0212345678' }],
    dmItemList4: [{ subIntpCd: 'MAIN', subIntpNm: '중복 주공종' }, { subIntpCd: 'SUB', subIntpNm: '부공종 항목' }],
    dmAamtMap: { bpfaaRlsYn: 'Y', bpfaaRlsDt: '20261130100000', aamtinfosumamt: 12345 },
    dmEtpsGrpList: [{ etpsUntyGrpNm: '지명 공급자' }],
    dmBidGuideReleaseM: { cstrnNm: '원본 화면 숨김' },
  };
  // 조회 직전 정책 변경과 다른 그룹의 응답을 각각 재현한다.
  let downloadFlags = { scrnIndtYn: 'Y', dwnldPrmsYn: '', untyAtchFileNo: group };
  let requestedRevision = key.revision;
  let metadataCalls = 0;
  // 지방계약법 픽스처를 국가계약법의 특례 대상 또는 제외 대상으로도 요청한다.
  let tradeCriteria;
  let tradeCriteriaCalls = 0;
  // 자료실의 파일 세 건에는 표시 플래그가 없는 PDF와 다운로드 권한이 없는 파일을 포함한다.
  const postKey = { bbsNo: 'R23AB00000128', pstNo: '5' };
  const postFiles = [
    { atchFileSqno: 1, orgnlAtchFileNm: '안내 &amp; 참고.pdf', scrnIndtYn: null, dwnldPrmsYn: 'Y' },
    { atchFileSqno: 2, orgnlAtchFileNm: '설치.zip', scrnIndtYn: 'Y', dwnldPrmsYn: 'Y' },
    { atchFileSqno: 3, orgnlAtchFileNm: '제한.zip', scrnIndtYn: 'N', dwnldPrmsYn: 'N' },
  ];
  // 최초 페이지 렌더링에서는 게시글을 조회하지 않고 실패한 수동 조회는 다시 실행할 수 있게 한다.
  let postCalls = 0;
  let failPostBody = true;
  mockFetch(t, (path, options) => {
    // 목록 업무구분은 다른 차수의 업무진행 결과보다 우선한다.
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [
      { bidPbancNo: key.number, bidPbancOrd: '001', prcmBsneSeCd: '03' },
    ] });
    if (path.endsWith('/selectFacilAnncMngV.do')) return success({
      ...payload, dmItemMap: { ...detail, ...tradeCriteria, bidPbancOrd: requestedRevision },
    });
    if (path.endsWith('/getPbancAplcnPotm.do')) {
      // 국가계약법 전문 유지보수공사는 공고별 기준으로 평가비율 적용 여부를 확인한다.
      tradeCriteriaCalls++;
      assert.deepEqual(JSON.parse(options.body).dmParam, {
        bidPbancNo: key.number, bidPbancOrd: key.revision, ctrtCd: 'PNPE221', pritmVal: '0001',
      });
      return success({ result: true });
    }
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    // 자료실 상세·본문·첨부 요청은 모두 같은 익명 세션을 요구한다.
    if (path.endsWith('/selectPst.do') || path.endsWith('/selectPstCn.do') ||
      (path.endsWith('/selectUntyAtchFileList.do') && JSON.parse(options.body).dlUntyAtchFileM.tblNm === 'PBASP_PST')) {
      if (new Headers(options.headers).get('Cookie') !== 'SESSION=test') {
        return Response.json({ ErrorCode: -801 }, { status: 403 });
      }
      if (path.endsWith('/selectPst.do')) {
        postCalls++;
        const { bbsNo, pstNo } = JSON.parse(options.body).dlPstM;
        assert.deepEqual({ bbsNo, pstNo }, postKey);
        return success({ dlPstM: { ...postKey, untyAtchFileNo: group } });
      }
      if (path.endsWith('/selectPstCn.do')) {
        return failPostBody ? Response.json({ ErrorCode: 99 }) : success({
          dlPstCnM: { ...postKey, bulkPstCn: '&lt;p&gt;&lt;font color="red"&gt;빨강&lt;/font&gt;&lt;strong style="color:#0000ff"&gt;파랑&lt;/strong&gt;&lt;script&gt;제거&lt;/script&gt;&lt;/p&gt;' },
        });
      }
      assert.equal(JSON.parse(options.body).dlUntyAtchFileM.untyAtchFileNo, group);
      return success({ dlUntyAtchFileL: postFiles.map((file) => ({
        ...file, untyAtchFileNo: group, atchFilePathNm: '/data/Attachfiles/ntcbbs/example',
      })) });
    }
    if (path.endsWith('/selectPbancSpecUntyAtchFileList.do')) {
      assert.deepEqual(JSON.parse(options.body).dlSpecUntyAtchFileDwnldM, {
        untyAtchFileNo: group, atchFileKndCds: ['첨020214', '첨020341', '첨020213'],
      });
      return success({ dlSpecUntyAtchFileL: [specification, quantity] });
    }
    // 검증된 순번만 기존 공개 메타데이터 엔드포인트에 도달한다.
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'), path);
    metadataCalls++;
    assert.equal(JSON.parse(options.body).dlUntyAtchFileM.colNm, 'PBANC_SPEC_UNTY_ATCH_FILE_NO');
    return success({ dlUntyAtchFileL: [{ ...specification, ...downloadFlags, atchFilePathNm: '/data/Attachfiles/public/test.pdf' }] });
  });
  // 차수 검증에 실패하면 규격서 요청이나 저장을 시작하지 않는다.
  const lookup = { businessCode: '07', rawRevision: '000', registrationType: '통050002' };
  requestedRevision = '001';
  await assert.rejects(collectNotice(key, '', undefined, lookup), /상세 응답/);
  requestedRevision = '000';
  // 실제 수집 진입점과 관리자 상세를 사용해 문서의 저장 형태와 표시를 함께 검증한다.
  await collectSingleNotice({ ...key, methodCode: '낙030009', lookup });
  const saved = await repository.find(key);
  assert.deepEqual(saved.documents.construction.specifications.dlSpecUntyAtchFileL, [specification, quantity]);
  const { NoticeDetailPage } = require('../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage');
  // 페이지의 상세 본문만 사용해 브라우저 라우터가 필요한 이동·수집 컨트롤을 제외한다.
  const { createElement } = require('react');
  const page = await NoticeDetailPage({ params: Promise.resolve(key) });
  const body = page.props.children.find(({ props } = {}) => props?.notice);
  const markup = await renderMarkup(createElement(body.type, { ...body.props, actions: undefined, renderActions: undefined }));
  assert.match(markup, /수요기관 담당자정보 목록/);
  assert.match(markup, /지명 공급자/);
  assert.match(markup, /합산금액\(A\)/);
  assert.match(markup, /12,345/);
  assert.match(markup, /입찰내역작성프로그램/);
  // 최초 상세는 자료실 링크 없이 버튼만 출력하고 프로그램 조회를 시작하지 않는다.
  assert.match(markup, /<button[^>]*>다운로드<\/button>/);
  assert.doesNotMatch(markup, /link\/PNPE031_01\/single/);
  assert.equal(postCalls, 0);
  // 인증된 공고 경로에서 실패 후 재시도하면 정제된 본문과 전체 첨부 목록을 받는다.
  const { GET: getProgram } = require('../../../app/api/notices/[number]/[revision]/bid-writing-program/route');
  const url = `http://localhost/api/notices/${key.number}/${key.revision}/bid-writing-program`;
  assert.equal((await getProgram(new Request(url), { params: Promise.resolve(key) })).status, 503);
  failPostBody = false;
  const program = await getProgram(new Request(url), { params: Promise.resolve(key) });
  assert.equal(program.status, 200);
  const { html, files } = await program.json();
  assert.match(html, /color:red.*빨강.*color:#0000ff.*파랑/);
  assert.doesNotMatch(html, /script|제거/);
  assert.deepEqual(files.map(({ filename, downloadable }) => [filename, downloadable]),
    postFiles.map((file) => [file.orgnlAtchFileNm, file.dwnldPrmsYn === 'Y']));
  // 공용 표에서 엔티티가 포함된 한글 파일명이 한 번만 해석되는지 확인한다.
  const { AttachmentTable } = require('../../../src/shared/ui/g2b/AttachmentTable');
  const tableMarkup = await renderMarkup(createElement(AttachmentTable, {
    files,
    getDownloadHref: () => url,
  }));
  assert.match(tableMarkup, /안내 &amp; 참고\.pdf/);
  // PDF와 ZIP은 공용 링크가 사용할 파일 핸들러 주소를 받고 금지 파일은 직접 요청도 거부한다.
  const { g2bDownloadUrl } = require('../../../src/shared/api/g2b/g2b-download');
  for (const seq of [1, 2, 3]) {
    const response = await getProgram(new Request(`${url}?file=${seq}`), { params: Promise.resolve(key) });
    assert.equal(response.status, seq === 3 ? 404 : 302);
    // 주소에 인코딩하는 다운로드 이름에는 실제 한글과 디코딩된 앰퍼샌드를 사용한다.
    if (seq !== 3) assert.equal(response.headers.get('location'), g2bDownloadUrl({
      kc: 'c11', k01: '1', k05: '0', k26: '/data/Attachfiles/ntcbbs/example',
      k31: seq === 1 ? '안내 & 참고.pdf' : '설치.zip', k21: `${group},${seq}`,
    }).href);
  }
  // 두 번째 요소가 BID가 아니거나 중앙조달이 아니면 프로그램 버튼을 표시하지 않는다.
  const { canLoadBidWritingProgram } = require('../../../src/entities/notice/model/construction-specifications');
  assert.equal(canLoadBidWritingProgram(payload, { construction: { specifications: {
    dlSpecUntyAtchFileL: [{ ...quantity, orgnlAtchFileNm: '내역.추가.BID' }],
  } } }), false);
  assert.equal(canLoadBidWritingProgram({ ...payload, dmItemMap: { ...detail, prcmMthoSeCd: '조020002' } },
    saved.documents), false);
  assert.match(markup, /입찰내역작성프로그램/);
  // 물량내역서의 나라장터 원본 링크는 새 탭에서 열어야 한다.
  assert.match(markup, /<a\b[^>]*target="_blank"[^>]*>나라장터에서 다운로드<\/a>/);
  assert.match(markup, /source=construction-specification/);
  // 부공종 코드와 명칭을 별도 셀로 표시하고 병합된 머리글을 가운데 정렬한다.
  assert.match(markup, /<th[^>]*colSpan="2"[^>]*class="[^"]*text-center[^"]*"[^>]*>부공종<\/th>/i);
  assert.match(markup, /<td[^>]*><div[^>]*>SUB<\/div><\/td><td[^>]*><div[^>]*>부공종 항목<\/div><\/td>/);
  // 주력분야의 고정 열 정책이 부공종의 기존 빈 열 필터에 적용되지 않는지 확인한다.
  assert.doesNotMatch(markup, />업종평가비율\(%\)<\/th>/);
  // 비공개 A 값과 미첨부 물량내역서의 예정 상태를 확인한다.
  const hidden = getNoticeDisplay({ ...payload, dmAamtMap: { ...payload.dmAamtMap, bpfaaRlsYn: 'N' } },
    { construction: {} }, () => undefined);
  assert.ok(!hidden.some(({ fields }) => fields?.some(({ value }) => value === '12,345')));
  assert.match(hidden.find(({ title }) => title === '공고일반').fields.find(({ label }) => label === '물량내역서').value, /공개 예정/);
  // 다운로드 핸들러는 저장된 규격서 종류·그룹·순번과 현재 공개 정책을 확인한다.
  const { downloadNoticeAttachment } = require('../../../src/features/download-g2b-attachment/server/private-notice-handler');
  const download = (seq) => downloadNoticeAttachment(
    new Request('http://localhost/attachment?source=construction-specification'), { params: Promise.resolve({ ...key, seq }) },
  );
  assert.equal((await download('1')).status, 302);
  assert.equal((await download('2')).status, 404);
  assert.equal((await download('99')).status, 404);
  assert.equal(metadataCalls, 1);
  downloadFlags = { ...downloadFlags, dwnldPrmsYn: 'N' };
  assert.equal((await download('1')).status, 404);
  downloadFlags = { ...downloadFlags, dwnldPrmsYn: 'Y', untyAtchFileNo: 'different-group' };
  assert.equal((await download('1')).status, 404);
  // 국가계약법 예외 적용 공고와 세부기준 제외 공고의 전용 조회 및 표시를 구분한다.
  tradeCriteria = { lcrtTyCd: '계040001', scsbdMthdCd: '낙030001',
    cbsarSeCd: '건060002', csrtCstrnTyCd: '건130002', mindVatAmt: 1000 };
  const eligible = (await collectNotice(key, '', undefined, lookup)).notice;
  assert.ok(getNoticeDisplay(eligible.payload, eligible.documents, () => undefined)
    .find(({ title }) => title === '적격심사').fields.some(({ label }) => label === '주공종 업종평가비율(%)'));
  tradeCriteria.scsbdMthdDtlsCrtrNo = '00805';
  const excluded = (await collectNotice(key, '', undefined, lookup)).notice;
  assert.ok(getNoticeDisplay(excluded.payload, excluded.documents, () => undefined)
    .find(({ title }) => title === '적격심사').fields.some(({ label }) => label === '주공종 부가가치세(원)'));
  assert.equal(tradeCriteriaCalls, 1);
});
/**
 * 계약법별 2단 머리글과 빈 열 표시를 비교하고, 연속 업종 병합과 숫자 표시를 서버 렌더링으로 검증한다.
 */
test('공사 평가대상 주력분야는 계약법별 표시 열에 맞춰 머리글을 병합한다', async () => {
  // 공용 표를 실제 공고 표시 모델의 결과로 렌더링한다.
  const { createElement } = require('react');
  const { NoticeTable } = require('../../../src/entities/notice/ui/NoticeTable');
  // 빈 부가세 열과 같은 이름이 다른 구분 및 비연속 위치에 나타나는 원본 행을 준비한다.
  const payload = {
    dmItemMap: {
      prcmBsneSeCd: '07', intpMfldEvlYn: 'Y',
      intpMfldEvlYnNm: '예', cbsarSeCd: '건060001', cbsarConmAdncPsbltyYn: 'Y',
    },
    dlEvlMfrcFldL: [{
      ctknTyNm: '주공종', intpNm: '당해업종', mtmkPrmsIntpNm: '허용업종',
      intpMfldNm: '주력분야 항목', prspAmt: 110000,
      prspPrce: 100000, evlRt: 12.34,
    }, {
      ctknTyNm: '주공종', evlTrgtIntpDisplayNm: '당해업종 - 허용업종', intpMfldNm: '두 번째 주력분야',
    }, {
      ctknTyNm: '부공종', evlTrgtIntpDisplayNm: '당해업종 - 허용업종',
    }, {
      ctknTyNm: '주공종', evlTrgtIntpDisplayNm: '당해업종 - 허용업종',
    }, {}, {}],
  };
  // 국가·지방·기타 계약법마다 표시 열과 병합 범위를 확인한다.
  for (const [lcrtTyCd, focusSpan] of [['계040001', 5], ['계040002', 3], ['계040003', 3]]) {
    // 계약법만 바꿔 같은 행으로 구성한 평가대상 주력분야 표를 찾는다.
    const section = getNoticeDisplay({
      ...payload, dmItemMap: { ...payload.dmItemMap, lcrtTyCd },
    }, { construction: {} }, () => undefined)
      .find(({ title }) => title === '평가대상 주력분야');
    // 섹션이 생성되었는지 확인하고 머리글과 본문을 함께 렌더링한다.
    assert.ok(section);
    const markup = await renderMarkup(createElement(NoticeTable, {
      title: section.title, columns: section.columns, rows: section.rows,
    }));
    // No는 두 행을 병합하고 평가대상 업종은 두 열을 병합한다.
    assert.match(markup, /<th[^>]*rowSpan="2"[^>]*>No<\/th>/i);
    assert.match(markup, /<th[^>]*colSpan="2"[^>]*>평가대상 업종<\/th>/i);
    assert.match(markup, new RegExp(`<th[^>]*colSpan="${focusSpan}"[^>]*>평가대상 주력분야</th>`, 'i'));
    // 국가계약법에서는 빈 부가가치세 열까지 유지하고 다른 계약법에서는 두 금액 열을 숨긴다.
    if (lcrtTyCd === '계040001') {
      assert.match(markup, />추정금액<\/th>/);
      assert.match(markup, />부가가치세<\/th>/);
    } else {
      assert.doesNotMatch(markup, />추정금액<\/th>|>부가가치세<\/th>/);
    }
    // 공통 금액 열과 종합공사의 상호시장 허용업종 머리글을 확인한다.
    assert.match(markup, />추정가격<\/th>/);
    assert.match(markup, />당해업종-상호시장허용업종<\/th>/);
    // 본문에서 첫 두 행의 구분과 업종만 병합하고 다른 그룹이나 빈 셀은 병합하지 않는다.
    const body = markup.split('<tbody>')[1];
    assert.equal(body.match(/rowSpan="2"/gi)?.length, 2);
    assert.equal(body.match(/>당해업종 - 허용업종<\/div><\/td>/g)?.length, 3);
    assert.doesNotMatch(body, /rowSpan="0"|rowSpan="[3-9]"/i);
    // 병합 뒤에도 각 행의 순번과 숫자 표시가 유지되는지 확인한다.
    assert.match(body, /<td[^>]*>6<\/td>/);
    assert.match(body, /text-right"><div[^>]*>100,000<\/div><\/td>/);
    assert.match(body, /text-right"><div[^>]*>12\.3<\/div><\/td>/);
  }
  // 시설물유지관리는 원본 표시명이 없는 행에서 허용업종만 사용한다.
  const maintenance = getNoticeDisplay({
    ...payload, dmItemMap: { ...payload.dmItemMap, cbsarSeCd: '건060003' },
  }, { construction: {} }, () => undefined).find(({ title }) => title === '평가대상 주력분야');
  assert.equal(maintenance.columns[1], '전문업종');
  assert.equal(maintenance.rows[0][1].value, '허용업종');
  assert.equal(maintenance.rows[1][1].value, '당해업종 - 허용업종');
});

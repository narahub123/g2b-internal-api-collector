const assert = require('node:assert/strict');
const { test } = require('node:test');
// 공통 상세 컴포넌트가 출력한 섹션과 링크를 서버 렌더링으로 확인한다.
const { initializeRepository, renderMarkup } = require('../../helpers/g2b-test-setup.cjs');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { getNoticeDisplay, getNoticeAttachmentFiles } = require('../../../src/entities/notice/model/notice-display');
const { maintenancePage, success, session, group, mockFetch } = require('../../helpers/g2b-test-fixtures.cjs');
const { repository, queue, executeNoticeJob } = initializeRepository();
const { submitNotice } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });

test('기타 공고는 업무진행을 한 번 조회하고 기타 상세와 공개 첨부를 수집한다', async (t) => {
  const key = { number: 'R26BK01792130', revision: '000' };
  const detail = {
    bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
    untyBidPbancNo: 'R26BM01014144', untyBidPbancOrd: '000',
    prcmBsneSeCd: '09', bidPbancNm: '기타 공고', untyAtchFileNo: group,
  };
  const calls = [];
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    calls.push(path.split('/').at(-1));
    const body = JSON.parse(options.body);
    if (path.endsWith('/srchWorkPrgs.do'))
      return success({ dlWorkPrgsL: [{ prcmBsneSeCd: '09' }] });
    if (path.endsWith('/selectUntyBidPbancDtlInfo.do')) {
      assert.equal(options.headers.submissionid, 'FIUA027_01_wframe_popupCnts_bidPbancWfrm_sbmBidPbacRqdc');
      assert.equal(body.dlUntyBidPbancM.bidPbancUntyNo, key.number);
      assert.equal(body.dlUntyBidPbancM.bidPbancOrd, key.revision);
      assert.equal(body.dlUntyBidPbancM.prcmBsneSeCd, '09');
      assert.equal(body.dlUntyBidPbancM.untyBidPbancNo, '');
      return success({ dlUntyBidPbancM: detail });
    }
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'), path);
    assert.equal(body.dlUntyAtchFileM.tblNm, 'PBANC_UNTY_BID_PBANC');
    assert.equal(body.dlUntyAtchFileM.colNm, 'UNTY_ATCH_FILE_NO');
    return success({ dlUntyAtchFileL: Array.from({ length: 6 }, (_, index) => ({
      untyAtchFileNo: group, atchFileSqno: index + 1,
      orgnlAtchFileNm: '공고문.pdf', scrnIndtYn: index === 5 ? 'N' : 'Y',
    })) });
  });
  // 낙찰방법이 MAS여도 기타 업무구분을 먼저 분류한다.
  const { notice, openingReport } = await collectNotice(key, '낙030004');
  assert.deepEqual(calls, ['srchWorkPrgs.do', 'selectUntyBidPbancDtlInfo.do', 'selectUntyAtchFileList.do']);
  assert.equal(notice.number, key.number);
  assert.deepEqual(notice.payload.dlUntyBidPbancM, detail);
  assert.deepEqual(openingReport.targetRevisions, []);
  assert.deepEqual(getNoticeDisplay(notice.payload, notice.documents, () => undefined).map(({ title }) => title),
    ['공고일반', '입찰집행', '기타', '연관정보', '파일첨부']);
  const files = getNoticeAttachmentFiles(notice.payload, notice.documents);
  assert.equal(files.length, 5);
  assert.deepEqual(Object.fromEntries(new URL(files[0].href).searchParams), {
    bidPbancNo: key.number, bidPbancOrd: key.revision, fileType: '', fileSeq: '1', prcmBsneSeCd: '09',
  });
});

/** 기타 공고의 연관정보에 공통 링크를 모으고 중복 및 빈 섹션을 숨기는지 확인한다. */
test('기타 공고는 관련공고와 연관 업무를 연관정보에 한 번씩 표시한다', async () => {
  // 공통 상세와 관리자 보충 링크 구성 함수를 실제 화면과 동일하게 사용한다.
  const { NoticeDetail } = require('../../../src/entities/notice/ui/NoticeDetail');
  const { WorkRelationLinks } = require('../../../src/_pages/admin/g2b/ui/WorkRelationLinks');
  const { noticePath, contractPath, contractRequestPath, orderPlanPath } = require('../../../src/_pages/admin/config/routes');
  // 검증 대상 공고의 원본 관계가 반복되는 경우를 재현한다.
  const number = 'R26BK01871629';
  const related = { number, revision: '000' };
  const rawRelated = { bidPbancUntyNo: number, bidPbancUntyOrd: '000' };
  const detail = { bidPbancNm: '기타 공고', prcmBsneSeCd: '09' };
  const notice = { title: detail.bidPbancNm, number, revision: '001' };
  const contract = { number: 'CONTRACT-TEST', revision: '000' };
  const request = { number: 'REQUEST-TEST', revision: '000' };
  const orderPlan = { section: 'order-plans', number: 'PLAN-TEST', available: true };
  // 이미 표시할 공고와 계약이 저장 관계에도 있는 경우 기존 경로 기준으로 제외한다.
  const supplementalRelations = WorkRelationLinks({
    relations: [
      { section: 'notices', ...related, available: true },
      { section: 'contracts', ...contract, available: true },
      orderPlan,
      orderPlan,
    ],
    existingPaths: [noticePath(related), contractPath(contract), contractRequestPath(request)],
    inline: true,
  });
  // 내부 상세가 있는 경우, 원본 주소만 있는 경우, 관계가 비어 있는 경우를 각각 렌더링한다.
  for (const scenario of ['all', 'original', 'supplemental', 'empty']) {
    // 시나리오별로 원본 관련공고와 보충 관계의 제공 여부를 구분한다.
    const hasRelated = scenario === 'all' || scenario === 'original';
    const hasSupplemental = scenario === 'all' || scenario === 'supplemental';
    const markup = await renderMarkup(await NoticeDetail({
      notice: {
        ...notice,
        payload: { dlUntyBidPbancM: { ...detail, relaPbancList: hasRelated ? [rawRelated, rawRelated] : [] } },
        contracts: scenario === 'all' ? [contract] : [],
        contractRequests: scenario === 'all' ? [request] : [],
      },
      links: { noticePath: scenario === 'all' ? noticePath : () => undefined, contractPath, contractRequestPath },
      supplementalRelations: hasSupplemental ? supplementalRelations : undefined,
    }));
    // 연관정보 제목을 기준으로 공고일반과 관계 본문을 구분하고 단일 노출을 확인한다.
    const sections = markup.split(/<h2\b[^>]*><button\b[^>]*>연관정보</);
    assert.equal(sections.length, scenario === 'empty' ? 1 : 2);
    assert.doesNotMatch(sections[0], /관련공고|계약요청|계약현황|PLAN-TEST/);
    assert.equal((markup.match(/>R26BK01871629-000<\/a>/g) ?? []).length, hasRelated ? 1 : 0);
    // 관계별 기대 주소가 연관정보 안에 한 번씩 있는지 검증한다.
    const expectedPaths = [
      ...(scenario === 'all' ? [noticePath(related), contractPath(contract), contractRequestPath(request)] : []),
      ...(scenario === 'original' ? ['https://www.g2b.go.kr/link/PNPE027_01/single/?bidPbancNo=R26BK01871629&amp;bidPbancOrd=000'] : []),
      ...(hasSupplemental ? [orderPlanPath(orderPlan.number)] : []),
    ];
    for (const path of expectedPaths) {
      // 같은 경로의 링크가 중복 렌더링되면 분할 결과가 세 조각 이상이 된다.
      assert.equal(sections[1].split(`href="${path}"`).length, 2, path);
    }
  }
});

test('기타 공고는 번호·차수가 다르면 저장하지 않고 업무진행 점검 시 상세를 호출하지 않는다', async (t) => {
  const key = { number: 'R26BK01792131', revision: '000' };
  const request = () => new Request('http://localhost/api/notices', {
    method: 'POST', body: JSON.stringify({ ...key, methodCode: '' }),
  });
  for (const override of [{ bidPbancUntyNo: 'R26BM01014144' }, { bidPbancUntyOrd: '001' }]) {
    const fetchMock = mockFetch(t, (path) => {
      if (path === '/') return session();
      if (path.endsWith('/srchWorkPrgs.do'))
        return success({ dlWorkPrgsL: [{ prcmBsneSeCd: '09' }] });
      assert.ok(path.endsWith('/selectUntyBidPbancDtlInfo.do'));
      return success({ dlUntyBidPbancM: {
        bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
        prcmBsneSeCd: '09', bidPbancNm: '기타 공고', ...override,
      } });
    });
    assert.equal((await submitNotice(request())).status, 'retry_wait');
    assert.equal(fetchMock.mock.callCount(), 4);
    fetchMock.mock.restore();
  }
  const fetchMock = mockFetch(t, (path) => {
    if (path === '/') return session();
    assert.ok(path.endsWith('/srchWorkPrgs.do'));
    return maintenancePage();
  });
  assert.equal((await submitNotice(request())).status, 'pending');
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.equal(await repository.find(key), null);
});

test('기타 첨부 목록 조회 실패 시 같은 그룹에 대해서만 기존 파일을 보존한다', async (t) => {
  const key = { number: 'R26BK01792132', revision: '000' };
  let currentGroup = group;
  let attachmentsAvailable = true;
  const attachments = { ErrorCode: 0, dlUntyAtchFileL: [] };
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do'))
      return success({ dlWorkPrgsL: [{ prcmBsneSeCd: '09' }] });
    if (path.endsWith('/selectUntyBidPbancDtlInfo.do'))
      return success({ dlUntyBidPbancM: {
        bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
        prcmBsneSeCd: '09', bidPbancNm: '기타 공고', untyAtchFileNo: currentGroup,
      } });
    assert.ok(path.endsWith('/selectUntyAtchFileList.do'));
    return attachmentsAvailable ? Response.json(attachments) : new Response(null, { status: 500 });
  });
  const collect = () => submitNotice(new Request('http://localhost/api/notices', {
    method: 'POST', body: JSON.stringify({ ...key, methodCode: '' }),
  }));
  assert.equal((await collect()).status, 'succeeded');
  attachmentsAvailable = false;
  assert.equal((await collect()).status, 'retry_wait');
  assert.deepEqual((await repository.find(key)).documents.attachments, attachments);
  currentGroup = '00000000-0000-0000-0000-000000000002';
  assert.equal((await collect()).status, 'retry_wait');
  assert.equal((await repository.find(key)).documents.attachments, undefined);
});

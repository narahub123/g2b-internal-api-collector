const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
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
  const { notice, openingReport } = await collectNotice(key, '');
  assert.deepEqual(calls, ['srchWorkPrgs.do', 'selectUntyBidPbancDtlInfo.do', 'selectUntyAtchFileList.do']);
  assert.equal(notice.number, key.number);
  assert.deepEqual(notice.payload.dlUntyBidPbancM, detail);
  assert.deepEqual(openingReport.targetRevisions, []);
  assert.deepEqual(getNoticeDisplay(notice.payload, notice.documents, () => undefined).map(({ title }) => title),
    ['공고일반', '입찰집행', '기타', '파일첨부']);
  const files = getNoticeAttachmentFiles(notice.payload, notice.documents);
  assert.equal(files.length, 5);
  assert.deepEqual(Object.fromEntries(new URL(files[0].href).searchParams), {
    bidPbancNo: key.number, bidPbancOrd: key.revision, fileType: '', fileSeq: '1', prcmBsneSeCd: '09',
  });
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

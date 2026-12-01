const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { success, session, collectedAt, key, mockFetch, noticeRequest, noticeDetail } = require('../../helpers/g2b-test-fixtures.cjs');
const { repository, queue, executeNoticeJob } = initializeRepository();
const { acceptedJob, submitNotice, collectSingleNotice } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });

test('통합공고는 목록에서 원본 차수를 복원해 기존 실패 이력의 저장 키로 재수집한다', async (t) => {
  const number = 'E012608144';
  const input = { number, revision: '000', methodCode: '' };
  const row = { bidPbancUntyNo: number, bidPbancUntyOrd: '00', untyBidPbancRegTyCd: '통050001', prcmBsneSeCd: '03' };
  let listed = [row];
  let detail = { ...row, bidPbancNm: '통합공고' };
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    assert.ok(path.endsWith('/selectUntyBidPbancDtlInfo.do'), path);
    const map = JSON.parse(options.body).dlUntyBidPbancM;
    assert.deepEqual([map.bidPbancUntyNo, map.bidPbancUntyOrd, map.prcmBsneSeCd], [number, '00', '03']);
    return success({ dlUntyBidPbancM: detail });
  }, ({ bidPbancNo, startIndex }) => bidPbancNo === number && startIndex === 1 ? listed : []);
  listed = [row, row];
  await assert.rejects(collectNotice(input, ''), /여러 개/);
  listed = [row];
  for (const invalid of [{}, { ...detail, bidPbancUntyOrd: '000' }]) {
    detail = invalid;
    await assert.rejects(collectNotice(input, ''), /상세 응답/);
  }
  detail = { ...row, bidPbancNm: '통합공고' };
  const history = repository.collectionAttempts;
  const id = await history.start({ section: 'notices', ...input });
  await history.finish(id, 'failed');
  const { POST: retry } = require('../../../app/api/g2b/collection-attempts/[id]/retry/route');
  const response = await retry(new Request('http://localhost', { method: 'POST' }), {
    params: Promise.resolve({ id: String(id) }),
  });
  assert.equal(response.status, 202);
  const job = await acceptedJob(response);
  assert.equal(job.status, 'succeeded');
  assert.deepEqual((await repository.find(input)).payload.dlUntyBidPbancM, detail);
  assert.equal(await repository.find({ number, revision: '00' }), null);
});

test('일반 API 오류는 재시도 대기로 처리하고 정상 공고는 저장한다', async (t) => {
  const calls = mockFetch(t, () => new Response(null, { status: 503 }));
  for (const respond of [
    () => new Response(null, { status: 503 }),
    () => new Response('Forbidden', { status: 403 }),
    () => { throw new DOMException('timeout', 'TimeoutError'); },
  ]) {
    calls.mock.mockImplementation(respond);
    assert.equal((await submitNotice(noticeRequest())).status, 'retry_wait');
  }
  calls.mock.mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === '/') return session();
    if (path.endsWith('/selectBidPbacScrollTypeList.do')) return success({ result: [] });
    if (path.endsWith('/selectItemAnncMngV.do')) return noticeDetail();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    if (path.endsWith('/selectNtcPstList.do')) return success({ dlPstL: [] });
    assert.fail(path);
  });
  assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
  const saved = await repository.find(key);
  assert.equal(saved.title, '새 공고');
  assert.notEqual(saved.collectedAt, collectedAt);
});

test('기초금액과 전용 공지를 공고 수집 시 저장하고 재수집 실패 및 정상 제거를 구분한다', async (t) => {
  const input = { number: 'R26BK01789731', revision: '000', methodCode: '' };
  const identity = { bidPbancNo: input.number, bidPbancOrd: input.revision };
  const postKey = { bbsNo: 'R23AB00000204', pstNo: '17211' };
  const group = '12345678-1234-1234-1234-123456789abc';
  const attachment = { untyAtchFileNo: group, atchFileSqno: '1', scrnIndtYn: 'Y',
    dwnldPrmsYn: 'Y', orgnlAtchFileNm: '공지.hwp', atchFilePathNm: '/data/Attachfiles/public/notice.hwp' };
  const baseResult = {
    bidInfo: { ...identity, prcmBsneSeCd: '01', bidPbancNm: '테스트 기초금액' },
    baseEstiPrice: {}, listBaseEstiPrice: [{ ...identity, bidClsfNo: '1', bsamt: 28600000 }],
  };
  let hideButton = false;
  let failBase = false;
  let omitPost = false;
  let baseCalls = 0;
  t.mock.method(console, 'error', () => {});
  mockFetch(t, (path, options) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) return success({ dlWorkPrgsL: [] });
    const body = JSON.parse(options.body);
    if (path.endsWith('/selectItemAnncMngV.do')) return success({
      dmItemMap: { ...baseResult.bidInfo, pnprDcsnMthoCd: hideButton ? '예050001' : '예050003' },
      dmItemBaseAmtList: [{ baseAmt: 28600000 }],
    });
    if (path.endsWith('/selectBaseAmtDtlPopup.do')) {
      baseCalls++;
      assert.deepEqual(body.dlBsisAmtM, { ...identity, sign: '', sign2: '', sign3: '' });
      return failBase ? new Response(null, { status: 502 }) : success({ result: baseResult });
    }
    if (path.endsWith('/selectNtcPstList.do')) {
      const map = body.dlPstM;
      if (!map.clsfPritmSqno) return success({ dlPstL: [] });
      assert.deepEqual(map, { bbsNo: postKey.bbsNo, clsfPritmSqno: '1721', odn1ColCn: input.number, odn2ColCn: input.revision });
      return success({ dlPstL: omitPost ? [] : [{ ...postKey, pstNm: '기초금액 안내' }] });
    }
    if (path.endsWith('/selectPst.do')) return success({ dlPstM: { ...postKey, untyAtchFileNo: group } });
    if (path.endsWith('/selectPstCn.do')) return success({ dlPstCnM: { ...postKey, bulkPstCn: '<p>안내</p>' } });
    if (path.endsWith('/selectUntyAtchFileList.do')) return success({ dlUntyAtchFileL: [attachment] });
    assert.fail(path);
  });
  await collectSingleNotice(input);
  const saved = await repository.find(input);
  assert.deepEqual(saved.baseAmount.detail.result, baseResult);
  assert.equal(saved.posts.entries.length, 0);
  assert.equal(saved.baseAmount.posts.entries[0].body.dlPstCnM.bulkPstCn, '<p>안내</p>');

  const { downloadNoticePost } = require('../../../src/features/download-g2b-attachment/server/notice-post-handler');
  // 조회 워커의 SQLite에 있는 원본만 첨부 다운로드에 사용한다.
  const download = (source) => downloadNoticePost(
    new Request('http://localhost/post-download?' + new URLSearchParams({ ...postKey, seq: '1', ...source })),
    { params: Promise.resolve(input) },
  );
  assert.equal((await download({ source: 'base-amount' })).status, 302);
  assert.equal((await download()).status, 404);

  failBase = true;
  omitPost = true;
  await collectSingleNotice(input, true);
  const retried = await repository.find(input);
  assert.deepEqual(retried.baseAmount.detail.result, baseResult);
  assert.deepEqual(retried.baseAmount.retained, ['detail']);
  assert.equal(retried.baseAmount.posts.entries.length, 0);
  assert.equal((await download({ source: 'base-amount' })).status, 404);

  hideButton = true;
  await collectSingleNotice(input);
  assert.equal((await repository.find(input)).baseAmount, undefined);
  assert.equal(baseCalls, 2);
});

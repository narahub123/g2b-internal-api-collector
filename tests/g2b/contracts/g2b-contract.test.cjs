const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { G2bMaintenanceError } = require('../../../src/shared/api/g2b/g2b-maintenance');
const { collectContractRequest } = require('../../../src/features/collect-g2b/server');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { collectNotice } = require('../../../src/features/collect-g2b/api/notices');
const { maintenancePage, success, session, collectedAt, key, mockFetch, noticeRequest } = require('../../helpers/g2b-test-fixtures.cjs');
const { repository, queue, executeNoticeJob } = initializeRepository();
const { submitNotice } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });
const { mockNoticeContracts, linkedContract, contractDetail } = require('../../helpers/g2b-contract-fixtures.cjs');

test('공고 수집은 연결된 계약 상세를 한 번 저장하고 재수집에서 재사용한다', async (t) => {
  const contract = { number: 'NOTICE-CONTRACT-1', revision: '00' };
  const rows = [linkedContract(contract.number), linkedContract(contract.number)];
  const requested = mockNoticeContracts(t, rows, contractDetail);

  assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
  assert.deepEqual((await repository.find(key)).contracts, [contract]);
  assert.deepEqual((await repository.findContract(contract))?.detail, {
    ctrtNo: contract.number, ctrtChgOrd: contract.revision,
  });
  assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
  assert.deepEqual(requested, [contract]);
});

test('기타 업무진행의 BM 번호·차수로 연결 계약을 찾는다', async (t) => {
  const key = { number: 'R26BK01792133', revision: '000' };
  const contract = { number: 'NOTICE-ETC-CONTRACT', revision: '00' };
  const detail = {
    bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision,
    untyBidPbancNo: 'R26BM01014144', untyBidPbancOrd: '000',
    prcmBsneSeCd: '09', bidPbancNm: '기타 공고',
  };
  mockFetch(t, (path) => {
    if (path === '/') return session();
    if (path.endsWith('/srchWorkPrgs.do')) {
      const row = { ...linkedContract(contract.number), bidPbancNo: null, bidPbancOrd: null,
        prcmBsneSeCd: '09', untyBidPbancNo: detail.untyBidPbancNo };
      return success({ dlWorkPrgsL: [
        { ...row, untyBidPbancOrd: '001', ctrtNo: 'OTHER-ETC-CONTRACT' },
        { ...row, untyBidPbancOrd: '000' },
      ] });
    }
    if (path.endsWith('/selectUntyBidPbancDtlInfo.do'))
      return success({ dlUntyBidPbancM: detail });
    assert.ok(path.includes('/UntySrch/'), path);
    return contractDetail(contract.number, contract.revision);
  });
  const { notice } = await collectNotice(key, '');
  assert.deepEqual(notice.contracts, [contract]);
  assert.ok(await repository.findContract(contract));
});

test('일치하는 계약이 없으면 공고 수집에서 계약 상세를 조회하지 않는다', async (t) => {
  const rows = [];
  const requested = mockNoticeContracts(t, rows, contractDetail);
  for (const additionalRows of [[], [linkedContract('OTHER-REVISION', '001')]]) {
    rows.push(...additionalRows);
    assert.equal((await submitNotice(noticeRequest())).status, 'succeeded');
    assert.deepEqual((await repository.find(key)).contracts, []);
  }
  assert.deepEqual(requested, []);
});

test('계약 한 건의 조회 실패에도 공고와 정상 계약을 저장하고 실패 이력을 남긴다', async (t) => {
  const failed = { number: 'NOTICE-CONTRACT-FAIL', revision: '00' };
  const saved = { number: 'NOTICE-CONTRACT-OK', revision: '00' };
  mockNoticeContracts(t, [linkedContract(failed.number), linkedContract(saved.number)], (number, revision) =>
    number === failed.number ? new Response(null, { status: 500 }) : contractDetail(number, revision),
  );

  assert.equal((await submitNotice(noticeRequest())).status, 'retry_wait');
  assert.deepEqual((await repository.find(key)).contracts, [failed, saved]);
  assert.equal(await repository.findContract(failed), null);
  assert.equal((await repository.findContract(saved))?.detail.ctrtNo, saved.number);
  const attempt = (await repository.collectionAttempts.overview('contracts')).failures
    .find(({ number }) => number === failed.number);
  assert.equal(attempt?.status, 'failed');
});

test('연결된 계약 상세의 점검 응답은 공고 저장을 보류한다', async (t) => {
  await repository.save({ ...key, collectedAt, title: '기존 공고', payload: {} });
  // 저장소는 더 최근에 수집한 공고를 보존하므로 점검 직전의 실제 행을 기준으로 비교한다.
  const previous = await repository.find(key);
  assert.ok(previous);
  const number = 'NOTICE-CONTRACT-DEFER';
  mockNoticeContracts(t, [linkedContract(number)], maintenancePage);

  const job = await submitNotice(noticeRequest());
  assert.equal(job.status, 'pending');
  assert.ok(await queue.maintenanceVersion());
  assert.deepEqual(await repository.find(key), previous);
  const attempt = (await repository.collectionAttempts.overview('contracts')).failures
    .find((row) => row.number === number);
  assert.equal(attempt?.status, 'deferred');
});

test('계약요청 상세 점검 이후에는 다음 품목 페이지를 조회하지 않는다', async (t) => {
  const contractKey = { number: 'REQ1', revision: '000' };
  const previous = { ...contractKey, collectedAt, detail: {}, items: [] };
  await repository.saveContractRequest(previous);
  let itemCalls = 0;
  mockFetch(t, async (path) => {
    if (path.endsWith('/srchDmndSttusSql.do')) return maintenancePage();
    assert.ok(path.endsWith('/srchDmndSttusItemSql.do'), path);
    itemCalls++;
    await new Promise(setImmediate);
    return success({ dlTotalSrchItemL: Array.from({ length: 10 }, (_, index) => ({
      ctrtDmndRcptNo: contractKey.number, ctrtDmndRcptOrd: '0', index,
    })) });
  });
  await assert.rejects(collectContractRequest(contractKey, true), G2bMaintenanceError);
  assert.equal(itemCalls, 1);
  assert.deepEqual(await repository.findContractRequest(contractKey), previous);
});

test("계약요청 품목이 10건을 초과해도 한 번만 조회하고 전체 저장한다", async (t) => {
  const contractKey = { number: "REQ-ITEMS-18", revision: "000" };
  const items = Array.from({ length: 18 }, (_, index) => ({
    ctrtDmndRcptNo: contractKey.number,
    ctrtDmndRcptOrd: "0",
    index,
  }));

  let itemCalls = 0;

  mockFetch(t, (path) => {
    if (path.endsWith("/srchDmndSttusSql.do")) {
      return success({
        dlTotalSrchL: [
          {
            bizNo: contractKey.number,
            bizOrd: 0,
          },
        ],
      });
    }

    if (path.endsWith("/srchDmndSttusItemSql.do")) {
      itemCalls++;
      return success({ dlTotalSrchItemL: items });
    }

    assert.fail(path);
  });

  await collectContractRequest(contractKey, true);

  assert.equal(itemCalls, 1);
  assert.deepEqual((await repository.findContractRequest(contractKey))?.items, items);
});

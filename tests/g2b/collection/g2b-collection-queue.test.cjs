const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeRepository } = require('../../helpers/g2b-test-setup.cjs');
const { POST: postNotice } = require('../../../app/api/notices/route');
const { noticeRequest } = require('../../helpers/g2b-test-fixtures.cjs');
const { queue, executeNoticeJob } = initializeRepository();
const { drainNoticeJobs } = require('../../helpers/g2b-notice-jobs.cjs').createNoticeJobs({ queue, executeNoticeJob, postNotice });
const { relatedNoticeRequest, mockRelatedNotices } = require('../../helpers/g2b-related-fixtures.cjs').createRelatedFixtures(postNotice);

test('서로 참조하는 공고의 동시 접수는 큐에서 순차 실행된다', { timeout: 5000 }, async (t) => {
  const a = 'R26BK00000621', b = 'R26BK00000622';
  const calls = [];
  mockRelatedNotices(t, async ({ bidPbancNo }, detail) => {
    calls.push(bidPbancNo);
    return detail(`${bidPbancNo === a ? b : a}-000`);
  });
  const responses = await Promise.all([relatedNoticeRequest(a), relatedNoticeRequest(b)]);
  assert.deepEqual(responses.map(({ status }) => status), [202, 202]);
  assert.deepEqual(calls, []);
  await drainNoticeJobs();
  assert.deepEqual(calls, [a, b]);
});

test('큐 관리 API가 실행 중 수동 중단 요청을 저장하고 등록 오류는 503으로 반환한다', async (t) => {
  const { GET, PATCH } = require('../../../app/api/g2b/notice-queue/route');
  const response = await postNotice(noticeRequest());
  assert.equal(response.status, 202);
  const { jobId } = await response.json();
  assert.equal((await queue.claim(Date.now())).id, jobId);
  const pause = await PATCH(new Request('http://localhost', { method: 'PATCH', body: '{"manual":true}' }));
  assert.equal(pause.status, 204);
  assert.equal((await (await GET()).json()).active, jobId);
  assert.equal((await (await GET()).json()).manual, true);
  const read = (query) => GET(new Request('http://localhost/?' + query));
  const summary = await (await read('view=summary')).json();
  assert.equal(summary.currentJob.id, jobId);
  assert.equal(summary.counts.running, 1);
  assert.deepEqual((await (await read('page=1')).json()).jobs, []);
  assert.deepEqual((await (await read('kind=failed&page=1')).json()).jobs, []);
  assert.equal((await read('kind=unknown&page=1')).status, 400);
  assert.equal((await read('page=0')).status, 400);
  await queue.finish(jobId, { kind: 'success', related: [], result: {} }, Date.now());
  assert.equal((await (await GET()).json()).active, null);
  assert.equal((await (await read('view=summary')).json()).currentJob, null);
  assert.equal((await (await read('page=2')).json()).jobs[0].id, jobId);
  const failure = await postNotice(noticeRequest());
  assert.equal(failure.status, 202);
  await queue.setManual(false);
  const failedJob = await queue.claim(Date.now());
  await queue.finish(failedJob.id, { kind: 'internal_error', error: '테스트 실패' }, Date.now());
  const failedPage = await (await read('kind=failed&page=1')).json();
  assert.deepEqual(failedPage.jobs.map(({ id, status }) => [id, status]), [[failedJob.id, 'failed']]);

  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(queue, 'enqueue', () => { throw new Error('DB 쓰기 실패'); });
  assert.equal((await postNotice(noticeRequest())).status, 503);
  const entry = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(entry.operation, 'enqueue');
  assert.equal(entry.diagnostic.message, 'DB 쓰기 실패');
});

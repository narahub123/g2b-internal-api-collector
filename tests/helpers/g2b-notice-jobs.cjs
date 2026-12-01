const assert = require('node:assert/strict');
function createNoticeJobs({ queue, executeNoticeJob, postNotice }) {
async function drainNoticeJobs() {
  for (let job; (job = await queue.claim(Date.now())); ) {
    await queue.finish(job.id, await executeNoticeJob(job), Date.now());
  }
}

async function acceptedJob(response) {
  assert.equal(response.status, 202);
  const { jobId } = await response.json();
  await drainNoticeJobs();
  return await queue.get(jobId);
}

async function submitNotice(request) {
  return acceptedJob(await postNotice(request));
}

async function collectSingleNotice(input, allowPartial = false) {
  const [id] = await queue.enqueue([input], true);
  const job = await queue.claim(Date.now());
  assert.equal(job.id, id);
  const outcome = await executeNoticeJob(job);
  await queue.finish(id, outcome, Date.now());
  if (!allowPartial && outcome.kind !== 'success') throw new Error(outcome.error);
}
return { drainNoticeJobs, acceptedJob, submitNotice, collectSingleNotice };
}

module.exports = { createNoticeJobs };

// 로컬 설정과 앱의 저장소를 같은 방식으로 초기화한다.
require('./register-project-typescript.cjs');
require('@next/env').loadEnvConfig(process.cwd());
const { closeG2bDatabase, getG2bDatabase } = require('../src/server/g2b/repository');
const { runNoticeWorker } = require('../src/features/collect-g2b/api/notice-worker');
const { logNoticeQueueError } = require('../src/features/collect-g2b/api/notice-queue-service');
const { openNoticeAttachmentRuns } = require('../src/server/g2b/repository/notice-attachment-runs');
const { currentNoticeAttachmentRun } = require('./notice-attachment-run.cjs');

// 종료 신호를 받으면 신규 공고 선점을 중단한다.
const stop = new AbortController();
/** 운영체제 종료 신호를 워커 중단 신호로 전달한다. */
function stopWorker() {
  stop.abort();
}
process.once('SIGINT', stopWorker);
process.once('SIGTERM', stopWorker);

/**
 * 공고를 수집하고 첨부 등록 종료를 기록한 뒤 DB 연결을 닫는다.
 * @throws 수집 상태나 연결을 처리하지 못한 경우.
 */
async function main() {
  // Actions Job에서만 첨부 워커가 관찰할 실행 식별자를 전달한다.
  const attachmentRun = process.argv.includes('--parallel-attachments') ? currentNoticeAttachmentRun() : undefined;
  try {
    // 공고 성공별 호출 없이 기존 완료 트랜잭션으로 첨부 파일을 등록한다.
    await runNoticeWorker(stop.signal, undefined, undefined, { once: process.argv.includes('--once'), attachmentRun });
  } finally {
    try {
      // 중복 호출로 선점하지 못한 실행도 등록 대기 상태를 끝낸다.
      if (attachmentRun) await openNoticeAttachmentRuns(getG2bDatabase()).close(attachmentRun, 'collect');
    } finally {
      // 등록 종료가 실패하더라도 DB 풀을 정리한다.
      await closeG2bDatabase();
    }
  }
}

/** 공고 처리 실패를 공통 로그와 프로세스 종료 코드에 알린다. */
main().catch((error) => {
  logNoticeQueueError('worker', error);
  process.exitCode = 1;
});

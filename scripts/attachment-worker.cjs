require('./register-project-typescript.cjs');
require('@next/env').loadEnvConfig(process.cwd());
const { closeG2bDatabase, getG2bDatabase } = require('../src/server/g2b/repository');
const { openNoticeAttachmentRuns } = require('../src/server/g2b/repository/notice-attachment-runs');
const { currentNoticeAttachmentRun } = require('./notice-attachment-run.cjs');
const { runAttachmentWorker } = require('../src/features/download-g2b-attachment/server/attachment-worker');
const { assertAttachmentOcrReady } = require('./attachment-ocr-models.cjs');

const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());

/**
 * OCR 캐시를 검증하고 첨부 큐를 처리한 후 공고 연동 상태와 DB 연결을 정리한다.
 * 첨부 워커만 종료하고 공고 수집 프로세스에는 신호를 보내지 않는다.
 * @throws 실행 한도가 잘못됐거나 시작 검사 또는 큐 처리에 실패한 경우.
 */
async function main() {
  // 공고 연동 실행만 Actions의 절대 종료 시각을 받아 신규 선점을 제한한다.
  const deadlineIndex = process.argv.indexOf('--actions-deadline-ms');
  const cycleDeadline = deadlineIndex === -1 ? undefined : Number(process.argv[deadlineIndex + 1]);
  // 잘못 전달된 한도가 상시 워커 실행으로 이어지지 않게 한다.
  if (cycleDeadline !== undefined && (!Number.isSafeInteger(cycleDeadline) || cycleDeadline <= 0)) {
    throw new Error('첨부 Actions 종료 시각이 올바르지 않습니다.');
  }
  // 공고 연동 추출이 종료되면 복구 tick에 인계할 실행 키를 읽는다.
  const run = cycleDeadline === undefined ? undefined : currentNoticeAttachmentRun();
  try {
    // 환경이 제한된 추출 자식도 시작 검사와 정확히 같은 캐시를 읽는다.
    process.env.ATTACHMENT_MODEL_CACHE = await assertAttachmentOcrReady(stop.signal);
    await runAttachmentWorker(stop.signal, {
      once: process.argv.includes('--once'),
      reservation: process.env.ATTACHMENT_RESERVATION_TOKEN || undefined,
      cycleDeadline,
    });
  } finally {
    try {
      // 시간 예산 종료 또는 처리 실패로 작업이 남아도 복구 호출을 다시 허용한다.
      if (run) await openNoticeAttachmentRuns(getG2bDatabase()).close(run, 'extract');
    } finally {
      // 추출 결과 쓰기가 끝난 뒤 프로세스의 PostgreSQL 풀을 닫는다.
      await closeG2bDatabase();
    }
  }
}

main().catch((error) => {
  console.error('[첨부 워커 시작 실패]', error);
  process.exitCode = 1;
});

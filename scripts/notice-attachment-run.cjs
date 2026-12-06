// 앱과 같은 저장소 모듈을 초기화한다.
require('./register-project-typescript.cjs');
const { getG2bDatabase, closeG2bDatabase } = require('../src/server/g2b/repository');
const { openNoticeAttachmentRuns } = require('../src/server/g2b/repository/notice-attachment-runs');
const { reconcileNoticeAttachmentRun } = require('../src/server/g2b/notice-attachment-recovery');

/**
 * Actions가 주입한 저장소와 시도 번호를 확인한다.
 * @returns Actions 밖에서는 undefined, Actions 안에서는 실행 식별자.
 * @throws Actions에서 식별자가 누락되거나 형식이 잘못된 경우.
 */
function currentNoticeAttachmentRun() {
  // 상시 공고 워커는 Actions 실행 상태에 참여하지 않는다.
  if (process.env.GITHUB_ACTIONS !== 'true') return;
  // 환경에서 워크플로 시도의 고유 키를 구성한다.
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: rawAttempt } = process.env;
  // 문자열로 주입된 실행 시도 번호를 SQL 정수로 변환한다.
  const attempt = Number(rawAttempt);
  // 토큰 사용 범위와 실행 조회 경로에 쓰이는 값을 제한한다.
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !runId || !/^\d+$/.test(runId) ||
    !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error('공고 Actions 실행 식별자가 올바르지 않습니다.');
  }
  // 두 Job과 정리 Job이 사용할 같은 키를 돌려준다.
  return { repository, runId, attempt };
}

/**
 * 워크플로 Job 시작 전에 등록 상태를 만들거나 공고 Job 종료 후 이를 닫는다.
 * @throws 명령, 실행 식별자 또는 PostgreSQL 처리가 유효하지 않은 경우.
 */
async function main() {
  // 초기화와 정리는 동일한 식별자를 사용한다.
  const run = currentNoticeAttachmentRun();
  // Actions 밖에서 실행 키 없이 운영 DB 상태를 변경하는 호출을 차단한다.
  if (!run) throw new Error('공고 Actions에서만 실행할 수 있습니다.');
  // 초기화와 정리에서 공용 등록 저장소를 사용한다.
  const db = getG2bDatabase();
  const state = openNoticeAttachmentRuns(db);
  try {
    // 초기화 시 이전에 종료된 실행을 확인한 뒤 현재 실행을 시작 대기로 기록한다.
    if (process.argv[2] === 'prepare') {
      await reconcileNoticeAttachmentRun(db, run.repository, process.env.GH_TOKEN).catch(() => {
        // 이전 실행 확인은 복구 tick에서도 하므로 현재 실행을 시작할 수 있게 한다.
        console.warn('이전 공고 실행 상태를 확인하지 못했습니다.');
      });
      await state.prepare(run);
    } else if (process.argv[2] === 'close') {
      // 공고 Job 결과가 확정됐으므로 대기 또는 수집 상태를 제거한다.
      await state.close(run, 'collect');
    } else {
      // 오타가 들어오면 상태 변경 없이 작업을 실패로 표시한다.
      throw new Error('prepare 또는 close를 지정해야 합니다.');
    }
  } finally {
    // 단일 명령이 끝나면 PostgreSQL 연결을 정리한다.
    await closeG2bDatabase();
  }
}

// 다른 스크립트에서 가져올 때에는 식별자 확인 함수만 노출한다.
if (require.main === module) {
  /** 명령 실패는 연결 상세를 제외하고 Actions 실패로 기록한다. */
  main().catch(() => {
    console.error('공고 첨부 실행 상태를 갱신하지 못했습니다.');
    process.exitCode = 1;
  });
}
module.exports = { currentNoticeAttachmentRun };

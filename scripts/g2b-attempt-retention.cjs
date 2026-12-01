require('./register-project-typescript.cjs');
const { loadEnvConfig } = require('@next/env');
const { getG2bDatabase, closeG2bDatabase } = require('../src/server/g2b/repository');
const { openAttemptRetention, attemptRetentionSections } = require('../src/server/g2b/repository/collection-attempt-retention');

// 한 트랜잭션에서 삭제하는 행 수를 제한해 목록 갱신과 잠금이 오래 지속되지 않게 한다.
const batchSize = 500;

/**
 * 업무별 예상 건수를 출력하고 적용 모드에서만 기존 이력을 제한된 크기로 정리한다.
 * @throws 연결, 집계 또는 삭제 실패 시 현재 트랜잭션을 중단하고 호출자에 오류를 전달한다.
 */
async function main() {
  // 기본은 집계만 실행하고 명시적으로 적용 모드를 선택한 때에만 삭제한다.
  const mode = process.argv[2] ?? '--preview';
  if (!['--preview', '--apply'].includes(mode) || process.argv.length > 3) {
    // DB 접속 전에 잘못된 옵션을 알려 삭제 모드의 오작동을 막는다.
    console.error('사용법: node scripts/g2b-attempt-retention.cjs [--preview|--apply]');
    process.exitCode = 1;
    return;
  }
  // 앱과 같은 연결 설정을 사용하고 자격 정보는 출력하지 않는다.
  loadEnvConfig(process.cwd());
  // 애플리케이션과 같은 PostgreSQL 설정을 읽는다.
  const db = getG2bDatabase();
  // 수집 완료와 동일한 판정과 잠금으로 기존 데이터를 정리한다.
  const retention = openAttemptRetention(db);
  try {
    // 삭제에 앞서 전체 업무의 예상 건수를 먼저 공개한다.
    for (const section of attemptRetentionSections) {
      // 보류는 미확정 시도 또는 저장 근거가 없는 최신 성공을 가진 대상 수다.
      const result = await retention.preview(section);
      console.log(JSON.stringify({ section, deletable: Number(result.deletable), held: Number(result.held) }));
    }
    // 미리보기 실행은 원본이나 수집 이력을 건드리지 않고 종료한다.
    if (mode === '--preview') return;
    // 진행 커서는 업무별로 독립적으로 사용하며 재실행 시 처음부터 안전하게 검사한다.
    for (const section of attemptRetentionSections) {
      // 마지막 처리 키와 이 업무의 실제 삭제 행을 누적한다.
      let after;
      let deleted = 0;
      for (;;) {
        // 다음 키의 원본이나 진단 정보는 전송하지 않는다.
        const keys = await retention.batchKeys(section, after);
        if (!keys.length) break;
        for (const key of keys) {
          // 한 대상이 한도를 넘으면 동일한 잠금과 재판정으로 나머지를 정리한다.
          let removed;
          do {
            // 일반 수집과 동일한 대상 잠금 안에서 최신 상태를 다시 읽는다.
            removed = await db.transaction(async () => {
              // 새 수집이 시작된 경우 공통 정리에서 대상 전체를 보호한다.
              await retention.lock([key]);
              // 해당 대상의 오래된 행부터 최대 500행을 삭제한다.
              return retention.prune(key, batchSize);
            });
            // 이 업무의 처리 건수만 누적한다.
            deleted += removed;
          } while (removed === batchSize);
        }
        // 삭제 후에도 안정적인 업무 키로 다음 페이지를 찾는다.
        after = keys.at(-1);
      }
      // 진행 중 수집으로 인해 예상과 달라질 수 있으므로 적용 결과를 별도로 출력한다.
      const remaining = await retention.preview(section);
      console.log(JSON.stringify({ section, deleted, held: Number(remaining.held), remaining: Number(remaining.deletable) }));
    }
  } finally {
    // 성공과 실패 모두에서 DB 연결을 닫아 정리 프로세스를 종료한다.
    await closeG2bDatabase();
  }
}

/**
 * DB 오류의 유형만 표시하고 배치 실패를 종료 코드로 전달한다.
 * @param {Error} error 정리 중 발생한 오류.
 */
function reportFailure(error) {
  // SQL 입력, 원본, 접속 정보가 포함될 수 있는 상세 메시지는 출력하지 않는다.
  console.error('[수집 이력 정리 실패]', error.code ?? error.name);
  process.exitCode = 1;
}

// 명령줄에서 전달한 모드대로 한 번 실행한다.
main().catch(reportFailure);

// 애플리케이션과 같은 TypeScript 경로 및 환경 설정을 사용한다.
require('./register-project-typescript.cjs');
const { loadEnvConfig } = require('@next/env');
// 수집과 같은 사전 저장소 및 가공 규칙을 사용한다.
const { getLegalDistrictRows } = require('../src/server/collections/legal-districts');
const { buildLegalDistrictLookup } = require('../src/entities/notice/model/duty-legal-districts');
// 서비스와 같은 PostgreSQL 설정으로 기존 공고를 읽고 적용 결과를 확인한다.
const { closeG2bDatabase, getG2bDatabase } = require('../src/server/g2b/repository');
const { backfillNoticeDutyDistricts } = require('../src/server/g2b/repository/notice-duty-district-backfill');

/**
 * 기존 공고의 지역 보완을 미리 보여 주고 명시적인 적용 모드에서 처리한다.
 * @throws 사전 조회, 공고 집계, 갱신 또는 DB 연결 종료에 실패한 경우.
 */
async function main() {
  // 인자 없이 실행하면 변경 없이 대상 건수만 출력한다.
  const mode = process.argv[2] ?? '--preview';
  if (!['--preview', '--apply'].includes(mode) || process.argv.length > 3) {
    // 잘못된 인자는 사전이나 DB에 연결하기 전에 알려 준다.
    console.error('사용법: node scripts/g2b-notice-duty-district-backfill.cjs [--preview|--apply]');
    process.exitCode = 1;
    return;
  }
  // 기존 앱의 환경에서 법정동 저장본을 한 번 확보한다.
  loadEnvConfig(process.cwd());
  const rows = await getLegalDistrictRows();
  // 사전 없이 일부 보완한 결과를 기존 공고에 확정하지 않는다.
  if (!rows) {
    console.error('저장된 법정동코드 사전이 없어 공고 지역 보완을 중단했습니다.');
    process.exitCode = 1;
    return;
  }
  // 미리보기와 적용에 같은 사전 스냅샷을 사용한다.
  const lookup = buildLegalDistrictLookup(rows);
  const db = getG2bDatabase();
  try {
    // 계획 시점의 기준 건수와 실제 적용 후보의 집계를 확인한다.
    const preview = await backfillNoticeDutyDistricts(db, lookup, false);
    console.log(JSON.stringify({ mode: 'preview', referenceTotal: 23, ...preview }));
    // 미리보기만 요청하면 조회를 마치고 연결을 닫는다.
    if (mode === '--preview') return;
    // 미리보기와 별개로 적용 시점의 최신 상태를 다시 읽어 보완한다.
    const applied = await backfillNoticeDutyDistricts(db, lookup, true);
    console.log(JSON.stringify({ mode: 'apply', ...applied }));
    // 커밋 뒤 남은 미처리 행이 있는지 쓰기 없이 확인한다.
    const verified = await backfillNoticeDutyDistricts(db, lookup, false);
    console.log(JSON.stringify({ mode: 'verify', ...verified }));
  } finally {
    // 도중 실패하더라도 명령이 사용한 DB 연결을 닫는다.
    await closeG2bDatabase();
  }
}

/**
 * 명령의 실패 유형을 표시하고 실패 종료 코드를 지정한다.
 * @param {Error} error 접속 정보나 원본을 제외하고 유형만 보고할 실행 오류.
 */
function reportFailure(error) {
  // 외부 서비스나 DB의 상세 응답에 포함될 수 있는 민감한 값을 출력하지 않는다.
  console.error('[공고 지역 보완 실패]', error.code ?? error.name);
  process.exitCode = 1;
}

// 명령줄에서 지정한 모드로 한 번 실행한다.
main().catch(reportFailure);

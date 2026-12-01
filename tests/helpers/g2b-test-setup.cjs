const { after, beforeEach } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { registerHooks, Module } = require('node:module');
const { transformSync } = require('next/dist/build/swc');

// 앱과 같은 SWC로 TypeScript와 JSX를 불러오고 테스트 프로세스에서만 별칭을 해석한다.
for (const extension of ['.ts', '.tsx']) {
  Module._extensions[extension] = (module, filename) => {
    const { code } = transformSync(readFileSync(filename, 'utf8'), {
      filename,
      jsc: { parser: { syntax: 'typescript', tsx: extension === '.tsx' }, transform: { react: { runtime: 'automatic' } } },
      module: { type: 'commonjs' },
    });
    module._compile(code, filename);
  };
}
async function renderMarkup(element) {
  const { renderToReadableStream } = require('react-dom/server');
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}

const aliasHook = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('@/') ? join(__dirname, '../../src', specifier.slice(2)) : specifier, context);
  },
});
// Next.js 요청 컨텍스트 없이 기존 업무 및 화면 동작을 검증한다.
require("../mock-business-session.cjs").mockBusinessSession();

// 관심 기능이 상세 화면에서 직접 사용하는 사용자 확인 모듈의 캐시 키를 찾는다.
const currentUserFilename = require.resolve('../../src/server/auth/current-user.ts');

/**
 * Next.js 요청 없이 상세 화면을 렌더링할 때 현재 사용자 상태를 제공한다.
 * @returns 요청 세션이 없는 상태로 완료되는 Promise. 관심 상태 DB 조회를 건너뛴다.
 */
async function verifyCurrentUserWithoutRequest() {
  // 상세 테스트는 수집 결과와 링크를 검증하므로 사용자별 관심 상태는 조회하지 않는다.
  return { status: 'unauthenticated' };
}

// 상세 UI를 불러오기 전에 사용자 확인 모듈을 대체해 실제 세션 로딩을 막는다.
require.cache[currentUserFilename] = {
  id: currentUserFilename,
  filename: currentUserFilename,
  loaded: true,
  exports: { verifyCurrentUser: verifyCurrentUserWithoutRequest },
};

const { createClient } = require('@libsql/client');
const { G2bDatabase } = require('../../src/server/g2b/repository/database');
const { migrateG2bDatabase } = require('../../src/server/g2b/repository/migrations');
async function testDatabase() {
  const client = createClient({ url: ':memory:' });
  await migrateG2bDatabase(client);
  return new G2bDatabase(client);
}

function initializeRepository() {
// 저장소가 작업 디렉터리를 기준으로 DB를 열므로 테스트는 임시 디렉터리로 격리한다.
// 기존 회귀 사례는 격리 SQLite 연결로 실행한다.

require('../use-sqlite-repository.cjs').useSqliteRepository();
const { getG2bDatabase, getG2bRepository } = require('../../src/server/g2b/repository');
const db = getG2bDatabase();
const repository = getG2bRepository();
const { executeNoticeJob } = require('../../src/features/collect-g2b/server');
const queue = repository.noticeQueue;

beforeEach(async () => {
  await migrateG2bDatabase(db.client);
  await db.client.executeMultiple('DELETE FROM g2b_notice_walk_visits; DELETE FROM g2b_notice_runs; DELETE FROM g2b_notice_walks; DELETE FROM g2b_notice_jobs; UPDATE g2b_notice_queue SET manual = 0, maintenance = 0');
});
after(() => {
  aliasHook.deregister();
  db.client.close();
});
return { db, repository, queue, executeNoticeJob };
}

module.exports = { renderMarkup, testDatabase, initializeRepository };

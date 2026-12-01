require('../../../scripts/register-project-typescript.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createClient } = require('@libsql/client');
const { G2bDatabase } = require('../../../src/server/g2b/repository/database');
const { migrateG2bDatabase } = require('../../../src/server/g2b/repository/migrations');
const { openCollectionAttempts } = require('../../../src/server/g2b/repository/collection-attempts');
const { openAttemptRetention, serializeRetentionEvidence } = require('../../../src/server/g2b/repository/collection-attempt-retention');
const { openG2bRepository } = require('../../../src/server/g2b/repository/collection-repository');

// 진행 중에는 종료 이력을 보호하고 역순으로 끝나도 가장 최근에 시작한 실패만 남긴다.
test('종료 미확정 보호와 역순 종료 후 최신 실패 유지', async (t) => {
  // 실제 목록 트리거가 설치된 격리 DB에서 수집 저장소를 연다.
  const client = createClient({ url: ':memory:' });
  t.after(() => client.close());
  await migrateG2bDatabase(client);
  const db = new G2bDatabase(client);
  const attempts = openCollectionAttempts(db);
  const target = { section: 'prior-specs', number: 'R26BK001' };
  // 실패한 첫 시도 이후 두 시도를 시작하고 마지막 시도부터 종료한다.
  const old = await attempts.start(target);
  await attempts.finish(old, 'failed');
  const running = await attempts.start(target);
  const newest = await attempts.start(target);
  await attempts.finish(newest, 'failed', '최신 실패');
  // 진행 중인 시도가 있을 때는 기존 실패도 유지한다.
  const rows = db.prepare('SELECT id FROM g2b_collection_attempts ORDER BY id');
  assert.deepEqual((await rows.all()).map(({ id }) => Number(id)), [old, running, newest]);
  // 이전 시도가 늦게 종료되면 최신 실패만 재시도할 수 있다.
  await attempts.finish(running, 'deferred');
  assert.deepEqual((await rows.all()).map(({ id }) => Number(id)), [newest]);
  assert.deepEqual(await attempts.retryTarget(newest), target);
});

// 기존 성공의 원본 확인, 500행 제한과 첨부 생성이 같은 저장소에서 호환되는지 확인한다.
test('배치는 최신 저장 근거를 마지막까지 보존하고 증거 없는 성공은 보류한다', async (t) => {
  // 격리 DB에 실제 목록과 첨부 트리거를 설치한다.
  const client = createClient({ url: ':memory:' });
  t.after(() => client.close());
  await migrateG2bDatabase(client);
  const db = new G2bDatabase(client);
  const repository = openG2bRepository(db);
  const attempts = repository.collectionAttempts;
  const retention = openAttemptRetention(db);
  const stamp = '2026-11-30T00:00:00.000Z';
  // 이전·새 성공 모두 원본은 있지만 새 성공에만 실제 저장 근거를 제공한다.
  await repository.savePriorSpec({ number: 'KEPT', collectedAt: stamp, payload: {} });
  await repository.savePriorSpec({ number: 'PURGED', collectedAt: stamp, payload: {} });
  const legacy = await attempts.start({ section: 'prior-specs', number: 'KEPT' });
  await attempts.finish(legacy, 'succeeded');
  // 실제 종료된 누적 실패 502건을 한 대상에 쌓는다.
  await db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 502)
    INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at, finished_at, status)
    SELECT 'prior-specs', 'PURGED', '', '', '{}', ?, ?, 'failed' FROM seq`).run(stamp, stamp);
  // 성공 종료 이벤트는 살아 있어야 하므로 실제 트리거를 실행해 이미 종료된 행을 만든다.
  const success = await attempts.start({ section: 'prior-specs', number: 'PURGED' });
  await db.prepare("UPDATE g2b_collection_attempts SET status = 'succeeded', finished_at = ?, diagnostics = ? WHERE id = ?")
    .run(stamp, serializeRetentionEvidence({ number: 'PURGED', collectedAt: stamp }), success);
  assert.deepEqual(await retention.preview('prior-specs'), { deletable: 503, held: 1 });
  const key = { section: 'prior-specs', number: 'PURGED', revision: '', opening_revision: '' };
  // 첫 묶음은 오래된 500행만 지우고 다음 묶음이 최신 근거를 읽을 수 있게 한다.
  assert.equal(await db.transaction(() => retention.prune(key, 500)), 500);
  assert.equal((await db.prepare('SELECT id FROM g2b_collection_attempts WHERE id = ?').get(success)).id, success);
  assert.equal(await db.transaction(() => retention.prune(key, 500)), 3);
  assert.equal(await db.transaction(() => retention.prune(key, 500)), 0);
  assert.deepEqual(await retention.preview('prior-specs'), { deletable: 0, held: 1 });
  // 정리 후에도 첨부 이벤트와 원본은 그대로 소비할 수 있다.
  assert.equal((await db.prepare('SELECT completion_id FROM g2b_attachment_events WHERE number = ?').get('PURGED')).completion_id, success);
  assert.equal((await repository.findPriorSpec('PURGED')).number, 'PURGED');
});

// 별칭을 통한 실패 기록도 같은 계획의 성공이 저장되면 함께 정리한다.
test('발주계획의 요청 번호와 저장 번호를 같은 대상으로 정리한다', async (t) => {
  // 별칭, 목록과 수집 트리거가 있는 격리 DB를 연다.
  const client = createClient({ url: ':memory:' });
  t.after(() => client.close());
  await migrateG2bDatabase(client);
  const db = new G2bDatabase(client);
  const repository = openG2bRepository(db);
  const attempts = repository.collectionAttempts;
  const collectedAt = '2026-11-30T00:00:00.000Z';
  // 실제 계획을 저장하고 공고 투영으로 요청 번호를 연결한다.
  await repository.saveOrderPlan({ number: 'PLAN26', collectedAt, payload: {} });
  await db.prepare('INSERT INTO notices VALUES (?, ?, ?, ?, ?)').run('R26NOTICE', '000', collectedAt,
    JSON.stringify({ orderPlanNumber: 'PLAN26' }), JSON.stringify({ orderPlanLookup: 'ALIAS26' }));
  const failed = await attempts.start({ section: 'order-plans', number: 'PLAN26' });
  await attempts.finish(failed, 'failed');
  // 원본과 수집 시각을 다시 저장한 별칭 시도만 전체 종료 이력을 정리할 수 있다.
  const success = await attempts.start({ section: 'order-plans', number: 'ALIAS26' });
  const written = await repository.replaceOrderPlan({ number: 'PLAN26', collectedAt, payload: {} });
  assert.equal(written, true);
  await attempts.finish(success, 'succeeded', null, undefined, 'PLAN26', { number: 'PLAN26', collectedAt });
  assert.deepEqual(await db.prepare("SELECT id FROM g2b_collection_attempts WHERE section = 'order-plans'").all(), []);
});

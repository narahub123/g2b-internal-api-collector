// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 실제 공고 워커가 PostgreSQL에서 작업을 읽고 원본과 이력을 남긴 뒤 완료하는지 검증한다. */
test("PostgreSQL 공고 워커는 작업을 선점하고 원본을 저장한다", { skip: !testUrl }, async (t) => {
  // 실제 저장소 진입점에 연결할 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 웹과 워커가 공유하는 저장소 진입점과 종료 함수를 불러온다.
  const { getG2bDatabase, getG2bRepository, closeG2bDatabase } = require("../../../src/server/g2b/repository");
  // 테스트가 끝나면 프로세스의 기존 접속 설정을 복원한다.
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  try {
    // 실제 진입점이 PostgreSQL 저장소를 선택하는지 확인한다.
    const db = getG2bDatabase();
    const store = getG2bRepository();
    assert.equal(db.dialect, "postgres");
    // 외부 응답을 대체할 원본의 기준값을 준비한다.
    const collectedAt = "2026-01-02T00:00:00Z";
    const notice = { number: "STORAGE-BID", revision: "000", collectedAt, title: "원본 공고",
      payload: { dmItemMap: { bidPbancNo: "STORAGE-BID", bidPbancOrd: "000", prcmBsneSeCd: "01", oderPlanNo: "STORAGE-PLAN" } } };
    // 기본 저장소에 접수한 작업을 실제 공고 워커 진입점에서 읽고 완료한다.
    const { runNoticeWorker } = require("../../../src/features/collect-g2b/api/notice-worker");
    const stopped = new AbortController();
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(10_000)]);
    const workerNotice = { ...notice, number: "STORAGE-WORKER", payload: {
      dmItemMap: { ...notice.payload.dmItemMap, bidPbancNo: "STORAGE-WORKER", extra: "원본\0보존" },
    } };
    const [jobId] = await store.noticeQueue.enqueue([{ number: workerNotice.number, revision: workerNotice.revision,
      title: "워커 검증", methodCode: "" }], true);
    /** 실제 워커가 선점하면 외부 응답 대신 픽스처 원본을 저장하고 같은 루프에서 완료하게 한다. */
    await runNoticeWorker(signal, async (job) => {
      // 실행권이 있는 요청만 원본 저장과 시도 이력을 남긴다.
      assert.equal(job.id, jobId);
      const attempt = await store.collectionAttempts.start({ section: "notices", number: workerNotice.number, revision: workerNotice.revision }, job.id);
      await store.save(workerNotice);
      await store.collectionAttempts.finish(attempt, "succeeded");
      stopped.abort();
      return { kind: "success", related: [], result: { noticeSaved: true } };
    });
    // 실행권 반환 뒤에도 후속 요청이 완료 상태와 원본을 조회할 수 있다.
    assert.equal((await store.noticeQueue.get(jobId))?.status, "succeeded");
    assert.deepEqual(await store.find(workerNotice), workerNotice);
  } finally {
    // 저장소가 연결 종료에 실패하더라도 환경을 복원한다.
    try {
      // 임시 DB 삭제에 앞서 공유 저장소 풀을 닫는다.
      await closeG2bDatabase();
    } finally {
      // 테스트 실행 전 접속 설정의 유무와 값을 복원한다.
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    }
  }
});

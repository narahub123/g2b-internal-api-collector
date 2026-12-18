// 실제 워커의 로딩 순서와 진단을 외부 서비스에 연결하지 않고 검증한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");

// 프로젝트 로더가 해석한 모듈에서 워커의 저장소와 사전 의존성만 교체한다.
const repoPath = require.resolve("../../../src/server/g2b/repository");
const leasePath = require.resolve("../../../src/server/g2b/repository/notice-worker-lease");
const dictionaryPath = require.resolve("../../../src/server/collections/legal-districts");
const workerPath = require.resolve("../../../src/features/collect-g2b/api/notice-worker");

/**
 * 실제 워커를 두 공고로 실행해 사전 로딩, 공고 인자 전달, 결과 완료 기록을 관찰한다.
 * @param {import('node:test').TestContext} t 진단과 의존성 모형을 정리할 테스트 컨텍스트.
 * @param {Array<object> | Error | undefined} dictionary 사전 성공, 조회 실패 또는 저장본 부재를 재현할 값.
 * @returns {Promise<void>} 두 공고가 완료되고 사전 호출 횟수와 로그를 검증하면 완료된다.
 * @throws 초기 복구 순서, 조회표 공유 또는 공고 완료가 기대와 다를 경우.
 */
async function verifyWorker(t, dictionary) {
  // 복원할 원래 의존성 및 워커 모듈 캐시를 저장한다.
  const modules = [repoPath, leasePath, dictionaryPath, workerPath];
  const previous = modules.map((path) => require.cache[path]);
  const workerStop = new AbortController();
  const operations = [];
  const lookups = [];
  let jobId = 0;

  // 사전 조회 전 복구가 선행하고 두 공고가 각각 완료되는 큐 모형이다.
  const queue = {
    /** 큐 복구 시점을 기록해 사전 조회보다 먼저 실행되는지 비교한다. */
    async recover() { operations.push("recover"); },
    automatic: {
      /** 정기 작업이 없는 상태를 반환해 공고 선점을 진행한다. */
      async tick() { return null; },
    },
    /** 점검 조회를 생략할 상태를 반환한다. */
    async needsManualMaintenanceCheck() { return false; },
    /** 반복마다 수집 실행기에 전달할 새 공고 작업을 생성한다. */
    async claimNext() {
      operations.push("claim");
      return { kind: "job", job: { id: ++jobId, executions: 1 } };
    },
    /** @param {number} id 완료가 기록된 공고 작업 번호. */
    async finish(id) {
      operations.push(`finish-${id}`);
      if (id === 2) workerStop.abort();
      return true;
    },
  };
  try {
    // 실제 워커가 초기화와 큐 루프를 수행하되 실제 저장소에는 연결하지 않는다.
    require.cache[repoPath] = { exports: {
      /** 실행권 획득 모형에 전달할 연결을 반환한다. */
      getG2bDatabase() { return {}; },
      /** 워커 루프에서 사용할 테스트 큐를 반환한다. */
      getG2bRepository() { return { noticeQueue: queue }; },
      /**
       * 풀을 열지 않고 동일한 실행 함수의 결과를 반환한다.
       * @param {Function} run 초기 복구와 큐 루프를 실행할 함수.
       */
      withNoticeConnectionWarmup(run) { return run(); },
    } };
    require.cache[leasePath] = { exports: {
      /** 테스트가 독점하는 실행권을 반환한다. */
      async acquireNoticeWorkerLease() {
        return {
          token: "test",
          /** 종료 시점의 실행권 반환을 기록한다. */
          async release() { operations.push("release"); },
        };
      },
    } };
    require.cache[dictionaryPath] = { exports: {
      /**
       * 사전 조회 시점을 기록하고 요청된 성공 또는 실패 응답을 반환한다.
       * @throws 조회 실패를 지정한 경우 준비한 오류를 전달한다.
       */
      async getLegalDistrictRows() {
        operations.push("load");
        if (dictionary instanceof Error) throw dictionary;
        return dictionary;
      },
    } };
    // 실제 로거의 출력을 수집해 공고 수와 무관하게 오류가 한 번 기록되는지 확인한다.
    const errorLog = t.mock.method(console, "error", function captureDiagnostic() {});
    const { runNoticeWorker } = require(workerPath);
    /**
     * 외부 공고 수집 없이 전달된 사전을 기록하고 성공한 작업을 반환한다.
     * @param {object} job 현재 선점 공고.
     * @param {string} token 현재 워커 실행권.
     * @param {object} lookup 워커가 공고마다 전달하는 양방향 조회표.
     */
    await runNoticeWorker(workerStop.signal, async function execute(job, token, lookup) {
      assert.equal(token, "test");
      operations.push(`execute-${job.id}`);
      lookups.push(lookup);
      return { kind: "success" };
    });
    // 초기화 뒤 사전을 한 번만 읽고 같은 조회표로 두 공고를 처리한다.
    assert.deepEqual(operations, ["recover", "load", "claim", "execute-1", "finish-1", "claim", "execute-2", "finish-2", "release"]);
    assert.strictEqual(lookups[0], lookups[1]);
    // 성공 시 존재하는 지역을 보완하고 실패 시 빈 맵과 표준 진단을 전달한다.
    assert.equal(lookups[0].codeToName.get("0111111111"), Array.isArray(dictionary) ? "서울특별시" : undefined);
    assert.equal(lookups[0].nameToCode.get("서울특별시"), Array.isArray(dictionary) ? "0111111111" : undefined);
    const diagnostics = errorLog.mock.calls.map(({ arguments: [message] }) => JSON.parse(message));
    assert.deepEqual(diagnostics.map(({ operation }) => operation), Array.isArray(dictionary) ? [] : ["load-legal-districts"]);
    if (diagnostics.length) assert.ok(diagnostics[0].diagnostic.message);
  } finally {
    // 각 테스트가 원래 경로를 독립적으로 불러올 수 있도록 모듈 캐시를 복원한다.
    for (const [index, path] of modules.entries()) {
      if (previous[index]) require.cache[path] = previous[index];
      else delete require.cache[path];
    }
  }
}

/** 성공한 사전은 초기 복구 뒤 두 공고에서 한 번만 읽는다. */
test("공고 워커가 법정동 사전을 한 번 초기화한다", async function verifyLoaded(t) {
  await verifyWorker(t, [{ code: "0111111111", name: "서울특별시", status: "존재" }]);
});

/** 사전 조회 실패를 진단한 후 두 공고 모두 완료한다. */
test("공고 워커가 사전 조회 실패를 한 번 기록하고 계속한다", async function verifyFailure(t) {
  await verifyWorker(t, new Error("사전 조회 실패"));
});

/** 사전 저장본 부재도 같은 진단 경로를 거쳐 수집을 계속한다. */
test("공고 워커가 사전 저장본 부재를 한 번 기록하고 계속한다", async function verifyMissing(t) {
  await verifyWorker(t, undefined);
});

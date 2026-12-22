// 실제 워커의 로딩 순서와 진단을 외부 서비스에 연결하지 않고 검증한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");

// 프로젝트 로더가 해석한 모듈에서 워커의 저장소와 실행권 의존성만 교체한다.
const repoPath = require.resolve("../../../src/server/g2b/repository");
const leasePath = require.resolve("../../../src/server/g2b/repository/notice-worker-lease");
const workerPath = require.resolve("../../../src/features/collect-g2b/api/notice-worker");

/**
 * 실제 워커를 두 공고로 실행해 사전 로딩, 공고 인자 전달, 결과 완료 기록을 관찰한다.
 * @param {import('node:test').TestContext} t 진단과 의존성 모형을 정리할 테스트 컨텍스트.
 * @param {Array<object> | Error | null} dictionary 지역 응답 행, POST 전송 오류 또는 쿠키 미발급을 재현할 값.
 * @param {boolean} expectedLookup 응답이 검증을 통과해 서울 코드와 이름을 보완해야 하는지 여부.
 * @returns {Promise<void>} 두 공고가 완료되고 사전 호출 횟수와 로그를 검증하면 완료된다.
 * @throws 초기 복구 순서, 조회표 공유 또는 공고 완료가 기대와 다를 경우.
 */
async function verifyWorker(t, dictionary, expectedLookup = false) {
  // 복원할 원래 의존성 및 워커 모듈 캐시를 저장한다.
  const modules = [repoPath, leasePath, workerPath];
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
    // 실제 세션 발급과 지역 API 요청의 순서 및 최종 헤더를 네트워크 없이 검증한다.
    t.mock.method(globalThis, "fetch",
      /**
       * 홈페이지 응답으로 익명 쿠키를 발급하고 지역 POST에 전달되는지 검사한다.
       * @param {URL} url 홈페이지 또는 지역 API 주소.
       * @param {RequestInit} init 익명 세션 발급 또는 지역 조회 요청 옵션.
       * @returns {Promise<Response>} 홈페이지 또는 지역 API의 모의 응답.
       * @throws 전송 오류 시나리오이거나 요청 조건이 HAR와 다를 경우.
       */
      async function fetchRegions(url, init) {
        // 최초 홈페이지 조회에서 실제 세션 헬퍼에 사용할 테스트 쿠키를 발급한다.
        if (url.href === "https://www.g2b.go.kr/") {
          // 지역 POST보다 먼저 세션 요청을 수행했는지 기록한다.
          operations.push("session");
          // 쿠키 미발급을 지정한 경우 빈 홈페이지 응답을 반환한다.
          return dictionary === null ? new Response("") : new Response("", {
            headers: { "Set-Cookie": "G2B_TEST=anonymous; Path=/; Secure; HttpOnly" },
          });
        }
        // 조회가 큐 선점 전에 한 번 실행되는지 비교한다.
        operations.push("load");
        // postG2b와 세션 함수가 합친 실제 전송 헤더를 확인한다.
        assert.equal(init.headers.get("Cookie"), "G2B_TEST=anonymous");
        assert.equal(init.headers.get("Accept"), "application/json");
        assert.equal(init.headers.get("Content-Type"), "application/json;charset=UTF-8");
        assert.equal(init.headers.get("Origin"), "https://www.g2b.go.kr");
        assert.equal(init.headers.get("Referer"), "https://www.g2b.go.kr/");
        assert.equal(init.headers.get("Usr-Id"), "null");
        assert.equal(init.headers.get("Target-Id"), "btnS0001");
        assert.equal(init.headers.get("Menu-Info"), '{"menuNo":"02563","menuCangVal":"FACA249_01","bsneClsfCd":"%EC%97%85130023","scrnNo":"04049"}');
        assert.equal(init.headers.get("submissionid"), "mf_wfm_container_tacBidPbancLst_contents_tab2_body_CtpvSgnguPL_wframe_popupCnts_sbmSrch");
        // 전송 오류를 지정한 테스트에서는 공통 오류 처리로 전달한다.
        if (dictionary instanceof Error) throw dictionary;
        // 전체 지역을 첫 페이지 한 번으로 요청하는지 확인한다.
        assert.equal(url.pathname, "/fa/fac/faca/Bsne/selectCtpvSgnguList.do");
        assert.equal(init.method, "POST");
        const { dlParamM } = JSON.parse(init.body);
        assert.equal(dlParamM.infoSysCd, "정010029");
        assert.equal(dlParamM.ctpvSgnguGbn, "C");
        assert.equal(dlParamM.currentPage, 1);
        assert.equal(dlParamM.recordCountPerPage, "1000");
        // 전달받은 목록으로 실제 응답 파서의 성공 또는 검증 실패를 재현한다.
        return Response.json({ ErrorCode: 0, dlCtpvSgnguL: dictionary });
      },
    );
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
    // 큐 선점 전에 세션을 확보하며 쿠키가 없으면 지역 POST를 건너뛴다.
    const expectedRequests = dictionary === null ? ["session"] : ["session", "load"];
    assert.deepEqual(operations, ["recover", ...expectedRequests, "claim", "execute-1", "finish-1", "claim", "execute-2", "finish-2", "release"]);
    assert.strictEqual(lookups[0], lookups[1]);
    // 성공 시 존재하는 지역을 보완하고 실패 시 빈 맵과 표준 진단을 전달한다.
    assert.equal(lookups[0].codeToName.get("0111111111"), expectedLookup ? "서울특별시" : undefined);
    assert.equal(lookups[0].nameToCode.get("서울특별시"), expectedLookup ? "0111111111" : undefined);
    // API에서 받은 미사용 행은 공고 보완에 쓰지 않는다.
    assert.equal(lookups[0].codeToName.has("0222222222"), false);
    const diagnostics = errorLog.mock.calls.map(({ arguments: [message] }) => JSON.parse(message));
    assert.deepEqual(diagnostics.map(({ operation }) => operation), expectedLookup ? [] : ["load-legal-districts"]);
    if (diagnostics.length) assert.ok(diagnostics[0].diagnostic.message);
  } finally {
    // 각 테스트가 원래 경로를 독립적으로 불러올 수 있도록 모듈 캐시를 복원한다.
    for (const [index, path] of modules.entries()) {
      if (previous[index]) require.cache[path] = previous[index];
      else delete require.cache[path];
    }
  }
}

/**
 * 시·도 행과 미사용 행을 제공하고 전체 조회표를 두 공고가 공유하는지 검사한다.
 * @param {import('node:test').TestContext} t 네트워크와 진단 모형을 정리할 컨텍스트.
 * @returns {Promise<void>} 초기화 순서, 사용 상태 및 조회표 공유 검증이 끝나면 완료된다.
 */
test("공고 워커가 법정동 사전을 한 번 초기화한다", async function verifyLoaded(t) {
  // 시군구가 없는 시·도는 등록하고 사용하지 않는 지역은 조회표에서 제외한다.
  await verifyWorker(t, [
    { lgdngCd: "0111111111", lgdngNm: "서울특별시", sgnguCd: null, useYn: "Y", currentPage: 1, totCnt: 2, nextRowYn: "N" },
    { lgdngCd: "0222222222", lgdngNm: "미사용 지역", useYn: "N", currentPage: 1, totCnt: 2, nextRowYn: "N" },
  ], true);
});

/**
 * 익명 쿠키 미발급 시 지역 API에 요청하지 않고 공고를 처리하는지 확인한다.
 * @param {import('node:test').TestContext} t 네트워크와 진단 모형을 정리할 컨텍스트.
 * @returns {Promise<void>} POST 생략, 오류 기록 및 공고 처리 검증이 끝나면 완료된다.
 */
test("공고 워커가 익명 세션을 얻지 못하면 지역 API 호출 없이 계속한다", async function verifyMissingSession(t) {
  // 홈페이지는 정상 응답하지만 익명 쿠키를 발급하지 않는 상황을 재현한다.
  await verifyWorker(t, null);
});

/** 사전 조회 실패를 진단한 후 두 공고 모두 완료한다. */
test("공고 워커가 사전 조회 실패를 한 번 기록하고 계속한다", async function verifyFailure(t) {
  await verifyWorker(t, new Error("사전 조회 실패"));
});

/**
 * 잘린 목록을 제공하고 일부 지역도 조회표에 남지 않는지 검사한다.
 * @param {import('node:test').TestContext} t 네트워크와 진단 모형을 정리할 컨텍스트.
 * @returns {Promise<void>} 실패 진단과 두 공고의 처리 결과를 확인하면 완료된다.
 */
test("공고 워커가 불완전한 지역 목록을 한 번 기록하고 계속한다", async function verifyIncomplete(t) {
  // 전체 건수보다 적게 반환된 목록을 폐기하고 별도 페이지 요청 없이 계속한다.
  await verifyWorker(t, [
    { lgdngCd: "0111111111", lgdngNm: "서울특별시", useYn: "Y", currentPage: 1, totCnt: 2, nextRowYn: "Y" },
  ]);
});

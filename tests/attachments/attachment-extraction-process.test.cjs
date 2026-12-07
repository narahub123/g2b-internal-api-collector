// 워커와 동일한 TypeScript 및 경로 별칭 로딩을 설정한다.
require("../../scripts/register-project-typescript.cjs");
const assert = require("node:assert/strict");
// 실제 자식의 종료 이벤트를 관찰해 운영체제별 PID 조회 시점 차이를 피한다.
const childProcess = require("node:child_process");
const { once } = require("node:events");
const { join } = require("node:path");
const test = require("node:test");
const { createAttachmentExtractionRunner, PermanentExtractionError } =
  require("../../src/features/download-g2b-attachment/server/extraction-process");

// 자식 프로세스의 IPC 동작을 제어할 수 있는 테스트 추출기다.
const extractor = {
  entrypoint: join(__dirname, "fixtures/reusable-extractor.cjs"),
  reuseProcess: true, timeoutMs: 5_000, maxOldSpaceMiB: 128,
};

/**
 * 같은 PID에서 파일별 결과를 분리하고 비정상 상태에서 자식을 교체하는지 검증한다.
 * @param {import("node:test").TestContext} context 실제 자식 생성 기록을 테스트 종료 시 정리한다.
 * @returns {Promise<void>} 실행기 종료 후 검증을 마친다.
 * @throws 실행기의 동작이 기대와 다른 경우.
 */
async function verifyReuse(context) {
  // fork 동작을 유지하면서 어떤 자식이 마지막으로 생성됐는지 기록한다.
  const fork = context.mock.method(childProcess, "fork");
  // 워커 실행기에 해당하는 수명을 구성한다.
  const runner = createAttachmentExtractionRunner();
  const signal = new AbortController().signal;
  /**
   * 결과에 포함된 요청 이름과 자식 PID를 반환한다.
   * @param {string} name 테스트 시나리오 이름.
   * @param {object} [settings] 재사용 여부를 판단할 실행 설정.
   * @returns {Promise<string>} 시나리오 이름과 자식 PID.
   */
  async function extract(name, settings = extractor) {
    // 등록된 실행 설정으로 파일별 요청을 보낸다.
    const { document } = await runner.extract(settings, name, signal);
    return document.units[0].blocks[0].text;
  }

  try {
    // 연속 요청과 정상 응답으로 처리한 영구 오류 후 같은 자식을 사용한다.
    const pid = Number((await extract("first")).split(":")[1]);
    assert.equal(await extract("second"), "second:" + pid);
    await assert.rejects(extract("permanent"), PermanentExtractionError);
    assert.equal(await extract("third"), "third:" + pid);

    // 응답 전에 죽은 자식은 다음 호출에 재사용하지 않는다.
    await assert.rejects(extract("exit"), /종료/);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    const restarted = await extract("restart");
    assert.notEqual(restarted, "restart:" + pid);

    // 실행 설정이 변경되면 살아 있는 자식도 교체한다.
    assert.notEqual(await extract("restart", { ...extractor, maxOldSpaceMiB: 192 }), restarted);

    // 잘못된 응답과 시간 초과는 재시도 가능한 오류이며 이후 요청은 성공한다.
    for (const failure of ["wrong-id", "invalid", "wait"]) {
      const timeoutMs = failure === "wait" ? 150 : extractor.timeoutMs;
      await assert.rejects(extract(failure, { ...extractor, timeoutMs }), /응답|시간 제한/);
      assert.match(await extract("recovered"), /^recovered:\d+$/);
    }

    // 진행 중 중복 호출을 거절하고 취소 후 자식을 새로 사용할 수 있다.
    const controller = new AbortController();
    const pending = runner.extract(extractor, "wait", controller.signal);
    await assert.rejects(extract("overlap"), /진행 중/);
    controller.abort();
    await assert.rejects(pending, /abort/i);
    const idleResult = await extract("idle");

    // 운영체제에서 종료가 감지된 뒤 들어온 요청은 새 자식을 시작한다.
    const idle = fork.mock.calls.at(-1).result;
    const idleClosed = once(idle, "close");
    idle.kill("SIGKILL");
    await idleClosed;
    assert.notEqual(await extract("idle"), idleResult);

    // close가 반환되면 유휴 자식의 운영체제 자원도 정리되어 있다.
    const last = fork.mock.calls.at(-1).result;
    await runner.close();
    assert.throws(() => process.kill(last.pid, 0), { code: "ESRCH" });
  } finally {
    // 워커 종료처럼 남아 있는 자식을 정리한다.
    await runner.close();
    await runner.close();
  }
}

// 재사용 프로토콜의 정상 처리, 장애 교체, 종료를 하나의 실행기에서 확인한다.
test("첨부 추출 자식을 재사용하고 장애 후 교체한다", verifyReuse);

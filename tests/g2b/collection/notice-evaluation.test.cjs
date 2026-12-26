const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");
const { collectNoticeEvaluation } = require("../../../src/features/collect-g2b/api/notice-evaluation");
const { mergeNoticeEvaluation } = require("../../../src/entities/notice/model/notice-evaluation");

// 공고 API 식별자와 설계공모의 기본 공개 조건을 공유한다.
const key = { number: "R26BK00001", revision: "000" };
const contest = { scsbdMthdCd: "낙030017", scsbdMthdDtlsCrtrNo: "00115", pssrpEvlRsltRlsYn: "Y" };

// 단계별 요청과 결과 1회 조회, 정상 0건 및 유형별 실패 처리를 한 흐름에서 검증한다.
test("설계공모 평가 조회는 대상 단계와 양수 유형만 호출하며 결과는 한 번만 요청한다", async (t) => {
  // 양수 유형 한 개는 실패시키고 같은 단계의 나머지 응답은 성공시킨다.
  const failures = [];
  const calls = [];
  // 홈페이지에서 발급한 쿠키만 평가 API 요청에 쓰는지 검증한다.
  let sessions = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    // 테스트에서 발급한 쿠키로만 같은 요청 세션을 식별한다.
    if (url.pathname === "/") {
      sessions++;
      return new Response("세션 발급", { headers: { "Set-Cookie": "eval_session=test; Path=/; Secure" } });
    }
    // 익명 세션이 필요한 원본 API처럼 세션 헤더가 빠진 요청은 거부한다.
    const headers = new Headers(init.headers);
    if (headers.get("cookie") !== "eval_session=test" || headers.get("usr-id") !== "null" ||
        headers.get("referer") !== "https://www.g2b.go.kr/") {
      return Response.json({ ErrorCode: -801 }, { status: 403 });
    }
    // 원본 요청 필드와 단계값을 검증할 수 있게 실제 전송값을 기록한다.
    const path = url.pathname.split("/").at(-1);
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    // 등록 건수 결과를 원본과 다른 순서로 보내 코드 기반 매핑을 확인한다.
    if (path === "selectEvstInfo.do") return Response.json({ ErrorCode: 0, result: [
      { evlTyCd: "평010009", rstObj: { exstEvlEvst: 1, ErrorCode: 0 } },
      { evlTyCd: "평010002", rstObj: { exstEvlEvst: 0, ErrorCode: 0 } },
      { evlTyCd: "평010001", rstObj: { exstEvlEvst: 2, ErrorCode: 0 } },
      { evlTyCd: "평010012", rstObj: { exstEvlEvst: 0, ErrorCode: 0 } },
    ] });
    // 공개 결과 원본에는 화면에서 숨길 사업정보도 포함될 수 있다.
    if (path === "selectDpcsEvlRsltPvLst.do") {
      return Response.json({ ErrorCode: 0, dlSrchEvlRsltL: [{ evlNm: "사업정보", etpsNm: "업체" }] });
    }
    // 상세 조회 오류가 다른 유형의 성공 응답을 지우지 않아야 한다.
    if (body.dlEvlCommM.evlTyCd === "평010001") return new Response(null, { status: 503 });
    return Response.json({ ErrorCode: 0, dlEvstInfoL: [{ evlPritmNmDepth1: "평가항목" }] });
  });

  // 2단계만 사용하는 경우 1단계 등록 건수와 상세가 호출되지 않아야 한다.
  const evaluation = await collectNoticeEvaluation(key, "technical", contest,
    { evlSysUtztnYn1: "N", evlSysUtztnYn2: "Y" }, (error) => failures.push(error));
  assert.deepEqual(calls.filter(({ path }) => path === "selectEvstInfo.do").map(({ body }) => body.dmParam.evlStepVal), ["2"]);
  assert.deepEqual(calls.filter(({ path }) => path === "selectPbancWrtEvstInfo.do").map(({ body }) => body.dlEvlCommM.evlTyCd), ["평010001", "평010009"]);
  assert.equal(evaluation.stages[0].sheets[0].failed, true);
  assert.equal(evaluation.stages[0].sheets[3].detail.dlEvstInfoL.length, 1);
  assert.equal(evaluation.result.dlSrchEvlRsltL[0].evlNm, "사업정보");
  assert.equal(failures.length, 1);
  // 건수·상세·결과 요청에 같은 세션을 사용했는지 확인한다.
  assert.equal(sessions, 1);

  // 두 단계가 동시에 공개되어도 동일 결과 API는 한 번만 호출해야 한다.
  calls.length = 0;
  await collectNoticeEvaluation(key, "technical", contest, { evlSysUtztnYn1: "Y", evlSysUtztnYn2: "Y" });
  assert.equal(calls.filter(({ path }) => path === "selectEvstInfo.do").length, 2);
  assert.equal(calls.filter(({ path }) => path === "selectDpcsEvlRsltPvLst.do").length, 1);
  // 두 단계가 모두 열려 있어도 한 공고 수집에 세션을 추가로 발급하지 않는다.
  assert.equal(sessions, 2);
});

// 일반과 외자가 서로 다른 요청 필드를 사용하고 조건 미충족이면 요청하지 않는지 검증한다.
test("일반과 외자 평가 등록 건수 요청의 원본 차이를 유지한다", async (t) => {
  // 요청 본문만 수집하고 등록 건수는 정상 0건으로 응답한다.
  const requests = [];
  // 조건에 해당하는 공고에서만 세션 발급을 받는다.
  let sessions = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    // 홈페이지 응답은 기존 공용 세션 함수로 처리하도록 쿠키를 발급한다.
    if (url.pathname === "/") {
      sessions++;
      return new Response("세션 발급", { headers: { "Set-Cookie": "eval_session=test; Path=/; Secure" } });
    }
    // API에 실제 전달된 요청 원본을 비교용으로 저장한다.
    requests.push(JSON.parse(init.body).dmParam);
    return Response.json({ ErrorCode: 0, result: [] });
  });
  // 두 낙찰방법 코드를 각 유형의 평가구분으로 변환한다.
  await collectNoticeEvaluation(key, "general", { scsbdMthdCd: "낙030003" }, { evlSysUtztnYn: "Y" });
  await collectNoticeEvaluation(key, "foreign", { scsbdMthdCd: "낙030002", evlSysUtztnYn: "Y" }, {});
  await collectNoticeEvaluation(key, "foreign", { scsbdMthdCd: "낙030002", evlSysUtztnYn: "N" }, {});
  // 평가시스템을 사용하지 않는 공고에서는 세션을 발급하지 않는다.
  assert.equal(sessions, 2);
  // 외자만 평가주체구분을 요청하며 두 유형 모두 단계 1을 사용한다.
  assert.deepEqual(requests.map(({ evlSeCd, evlStepVal, evlMaagSeCd }) =>
    [evlSeCd, evlStepVal, evlMaagSeCd]), [["평070008", "1", undefined], ["평070024", "1", ""]]);
});

// 실제 실패 항목만 이전 원본과 병합하고 0건·공개 해제를 보존하지 않는지 검증한다.
test("재수집은 동일 단계의 실패 항목만 복구한다", () => {
  // 단계·유형과 공고 차수 단위 결과의 기존 자료를 준비한다.
  const detail = { dlEvstInfoL: [{ evlPritmNmDepth1: "이전 항목" }] };
  const previous = { category: "평070014", result: { dlSrchEvlRsltL: [{}] }, stages: [
    { step: "1", publicResult: true, sheets: [{ code: "평010001", count: 1, detail }, { code: "평010002", count: 1, detail }] },
  ] };
  const current = { category: "평070014", stages: [
    { step: "1", publicResult: false, sheets: [{ code: "평010001", failed: true }, { code: "평010002", count: 0 }] },
  ] };
  // 실패한 유형만 복구되고 정상 0건과 공개 해제는 현재 상태로 남는다.
  mergeNoticeEvaluation(current, previous);
  assert.equal(current.stages[0].sheets[0].detail, detail);
  assert.equal(current.stages[0].sheets[1].detail, undefined);
  assert.equal(current.result, undefined);
});

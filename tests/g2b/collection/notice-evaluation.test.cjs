const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");
const { collectNoticeEvaluation } = require("../../../src/features/collect-g2b/api/notice-evaluation");
const { mergeNoticeEvaluation } = require("../../../src/entities/notice/model/notice-evaluation");
const { findMaintenance } = require("../../../src/shared/api/g2b/g2b-maintenance");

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

  // 일반공고는 기본 상세 맵의 평가시스템 이용 여부로 대체하지 않는다.
  for (const methodCode of ["낙030002", "낙030003"]) {
    for (const evaluation of [{}, { evlSysUtztnYn: "N" }]) {
      assert.equal(
        await collectNoticeEvaluation(
          key,
          "general",
          { scsbdMthdCd: methodCode, evlSysUtztnYn: "Y" },
          evaluation,
        ),
        undefined,
      );
    }
  }

  // 외자의 기존 대체 조건은 유지한다.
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

/**
 * 경쟁적대화의 단계 조건, 익명 세션 및 공개 유형과 동일 단계 실패 복구를 검증한다.
 * @param t 나라장터 요청을 모의 응답으로 바꾸는 테스트 컨텍스트.
 */
test("경쟁적대화 평가표는 활성 단계만 공유 세션으로 수집하고 기존 병합으로 복구한다", async function verifyCompetitiveEvaluation(t) {
  // 두 단계의 요청 본문과 세션 발급 횟수를 기록한다.
  const requests = [];
  let sessions = 0;
  let failFinal = false;
  // 점검 응답은 일반 실패 복구로 흡수되지 않는지 마지막에 확인한다.
  let maintenance = false;
  // 세션 없이 평가 API를 호출하면 원본과 같이 요청을 거부한다.
  t.mock.method(globalThis, "fetch",
    /**
     * 평가표 건수 및 상세 요청의 헤더와 단계를 기록하고 모의 응답을 반환한다.
     * @param url 나라장터 요청 주소.
     * @param init 쿠키와 요청 본문이 담긴 설정.
     * @returns 세션 발급, 등록 건수, 표 상세 또는 실패 응답.
     */
    async (url, init) => {
      if (url.pathname === "/") {
        sessions += 1;
        return new Response("세션 발급", { headers: { "Set-Cookie": `eval_session=${sessions}; Path=/; Secure` } });
      }
      // 단계별 요청이 같은 익명 세션을 사용하는지 확인한다.
      const headers = new Headers(init.headers);
      if (headers.get("cookie") !== `eval_session=${sessions}`) return Response.json({ ErrorCode: -801 }, { status: 403 });
      const body = JSON.parse(init.body);
      requests.push({ body, menu: JSON.parse(headers.get("menu-info")).menuNo, submission: headers.get("submissionid") });
      // 숨겨진 가감점 유형에 등록 건수가 있어도 상세 조회를 하지 않아야 한다.
      if (body.dmParam) return Response.json({ ErrorCode: 0, result: [
        { evlTyCd: "평010001", rstObj: { exstEvlEvst: 1 } },
        { evlTyCd: "평010002", rstObj: { exstEvlEvst: 0 } },
        { evlTyCd: "평010012", rstObj: { exstEvlEvst: 1 } },
      ] });
      if (maintenance) return new Response("<h1>시스템 점검 안내</h1><p>현재 웹 서비스가 중단되고 있음을 알려드립니다.</p>");
      if (failFinal) return new Response(null, { status: 502 });
      return Response.json({ ErrorCode: 0, dlEvstInfoL: [{ evlPritmNmDepth1: `평가 ${body.dlEvlCommM.evlStepVal}` }] });
    });

  // 이용하지 않는 단계와 교부되지 않은 최종 단계는 조회를 시작하지 않는다.
  const detail = { scsbdMthdCd: "낙030008", lcrtTyCd: "계040002" };
  const enabled = { evlSysUtztnYn: "Y" };
  const issued = { ...enabled, rfpDtbnDt: "2026/12/24 10:00" };
  assert.equal(await collectNoticeEvaluation(key, "competitive-dialogue", detail, {}, undefined, enabled), undefined);
  assert.equal(sessions, 0);
  // 기본 단계만 사용하면 최종 교부 단계의 평가 API를 모두 생략한다.
  const basic = await collectNoticeEvaluation(key, "competitive-dialogue", detail, enabled, undefined, enabled);
  assert.deepEqual(basic.stages.map(({ step }) => step), ["1"]);
  assert.deepEqual(requests.map(({ body }) => (body.dmParam ?? body.dlEvlCommM).evlStepVal), ["1", "1"]);
  // 두 단계가 활성화되면 한 세션으로 단계별 등록 건수와 정량 상세를 수집한다.
  requests.length = 0;
  const previous = await collectNoticeEvaluation(key, "competitive-dialogue", detail, enabled, undefined, issued);
  assert.equal(sessions, 2);
  assert.deepEqual(previous.stages.map(({ step }) => step), ["1", "2"]);
  assert.deepEqual(requests.filter(({ body }) => body.dmParam).map(({ body, menu, submission }) =>
    [body.dmParam.evlSeCd, body.dmParam.evlStepVal, body.dmParam.evlMaagSeCd, menu, submission]), [
    ["평070011", "1", "", "01196", "mf_wfm_container_mainWframe_wframe2_evlEvstChkRst"],
    ["평070011", "2", "", "01196", "mf_wfm_container_mainWframe_wframe1_evlEvstChkRst"],
  ]);
  assert.deepEqual(requests.filter(({ body }) => body.dlEvlCommM).map(({ body, menu }) => [body.dlEvlCommM.evlTyCd, menu]),
    [["평010001", "13978"], ["평010001", "13978"]]);
  // 최종 단계만 활성화된 재수집에서 상세가 실패하면 기존 2단계 원본으로만 복구한다.
  requests.length = 0;
  failFinal = true;
  const errors = [];
  const current = await collectNoticeEvaluation(key, "competitive-dialogue", detail, {}, (error) => errors.push(error), issued);
  assert.deepEqual(requests.map(({ body }) => (body.dmParam ?? body.dlEvlCommM).evlStepVal), ["2", "2"]);
  assert.equal(errors.length, 1);
  mergeNoticeEvaluation(current, previous);
  assert.deepEqual(current.stages.map(({ step }) => step), ["2"]);
  assert.deepEqual(current.stages[0].sheets[0].detail, previous.stages[1].sheets[0].detail);
  assert.equal(current.stages[0].sheets[1].count, 0);
  // 같은 활성 단계의 점검 화면은 공고 수집을 보류할 수 있도록 호출자에게 전달한다.
  maintenance = true;
  await assert.rejects(collectNoticeEvaluation(key, "competitive-dialogue", detail, {}, undefined, issued),
    /** @returns 공통 수집 처리에서 점검 원인을 찾을 수 있으면 참. */
    (error) => Boolean(findMaintenance(error)));
});

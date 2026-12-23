// 실제 수집 모듈을 프로젝트와 같은 방식으로 불러와 상세 요청 경로를 확인한다.
require("../../../scripts/register-project-typescript.cjs");
// 분기 결과와 요청 횟수를 비교하는 단언 및 테스트 실행기를 준비한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 목록과 상세 요청을 실제 네트워크 대신 처리할 공통 응답을 준비한다.
const { key, mockFetch, session, success, maintenancePage, noticeDetail } = require("../../helpers/g2b-test-fixtures.cjs");
// 원본 분기 판정 함수와 일반 수집 진입점으로 검증한다.
const { classifyMainNoticeDetail } = require("../../../src/features/collect-g2b/api/notice-detail-route");
const { collectNotice } = require("../../../src/features/collect-g2b/api/notices");
const { findMaintenance } = require("../../../src/shared/api/g2b/g2b-maintenance");

/** 두 업무구분의 기준번호 범위와 원본의 하위 분기 우선순위를 대조한다. */
test("내자와 일반용역은 카탈로그, 우수제품, 경쟁적대화 순으로 판정한다", function verifySubtypes() {
  // 업무별 카탈로그·우수제품 기준번호와 기본 유형을 준비한다.
  const workflows = [
    ["01", ["00298", "00299"], ["00448", "00537", "00539"], "domestic-goods"],
    ["03", ["00449", "00450"], ["00451", "00538", "00540"], "general-service"],
  ];
  // 각 업무에서 우선 조건과 이후 조건을 모두 검증한다.
  for (const [business, catalogs, products, defaultType] of workflows) {
    // 경쟁적대화 코드가 함께 있어도 카탈로그 기준번호가 우선한다.
    for (const criteria of catalogs) assert.equal(classifyMainNoticeDetail(business, "낙030008", criteria), "catalog");
    // 우수제품은 기준번호와 낙찰방법이 모두 일치해야 한다.
    for (const criteria of products) {
      assert.equal(classifyMainNoticeDetail(business, "낙030009", criteria), "excellent-product");
      assert.equal(classifyMainNoticeDetail(business, "낙030029", criteria), defaultType);
    }
    // 기준번호가 비어 있으면 경쟁적대화와 기본 상세를 낙찰방법으로 구분한다.
    assert.equal(classifyMainNoticeDetail(business, "낙030008", ""), "competitive-dialogue");
    assert.equal(classifyMainNoticeDetail(business, "낙030009", ""), defaultType);
  }
  // 일반용역 외자의 판정은 물품 외자 및 일반용역 기본 유형과 구별한다.
  assert.equal(classifyMainNoticeDetail("04", "", ""), "foreign-service");
});

/** 목록에 기준번호가 있으면 재사용하며, 누락·실패·점검에서는 요청 횟수와 후속 경로를 구분한다. */
test("일반 상세는 필요한 경우에만 기본정보를 조회하고 기존 품목 응답을 사용한다", async function verifyCollection(t) {
  // 시나리오마다 목록 값, 기본정보 상태, 기대 요청 횟수 및 실패 기록을 지정한다.
  const scenarios = [
    ["내자 카탈로그", "01", "00298", undefined, 0, 0],
    ["일반용역 우수제품", "03", "00451", undefined, 0, 0],
    ["일반용역 외자", "04", null, undefined, 0, 0],
    ["목록 공란 보완", "03", null, { scsbdMthdCd: "낙030009", scsbdMthdDtlsCrtrNo: "00451" }, 1, 0],
    ["기존 큐와 정상 공란", "01", undefined, { scsbdMthdCd: "낙030008", scsbdMthdDtlsCrtrNo: null }, 1, 0],
    ["일반 오류 후 계속", "03", null, "error", 1, 1],
    ["점검으로 중단", "03", null, "maintenance", 1, 0],
  ];
  // 각 시나리오를 독립적으로 실행해 네트워크 대체와 기록을 격리한다.
  for (const [title, business, criteria, basic, expectedCalls, expectedFailures] of scenarios) {
    /**
     * 기간 큐 또는 단건 목록 입력에서 상세 수집과 오류 처리까지 검증한다.
     * @param scenario HTTP 모의 응답을 정리하는 하위 테스트 컨텍스트.
     */
    await t.test(title, async function verifyScenario(scenario) {
      // 기본정보와 품목 상세가 시작된 순서 및 실패 기록을 모은다.
      const calls = [];
      const failures = [];
      // 기존 큐 사례 외에는 단건 목록 응답에서 null 또는 기준번호를 읽도록 한다.
      const lookup = criteria === undefined ? { registrationType: "통050002", businessCode: business, rawRevision: key.revision } : undefined;
      let listed = false;
      /**
       * 상세 분기에 관련된 요청만 허용하고 본문과 헤더를 확인한다.
       * @param path 호출한 API 경로.
       * @param options 상세 조회에 보낸 요청 정보.
       * @returns 해당 단계의 모의 HTTP 응답.
       */
      mockFetch(scenario, function respond(path, options) {
        // 단건 목록 조회용 익명 세션과 비어 있는 업무진행 내역을 제공한다.
        if (path === "/") return session();
        if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
        // 기본정보 제출 형식과 호출 순서를 검증한 뒤 시나리오별 결과를 반환한다.
        if (path.endsWith("/selectBidPbacNoCnt.do")) {
          calls.push("기본정보");
          assert.equal(options.headers.submissionid, "selectCodeL");
          assert.deepEqual(JSON.parse(options.body), { dmParam: { bidPbancNo: key.number, bidPbancOrd: key.revision } });
          if (basic === "maintenance") return maintenancePage();
          if (basic === "error") return Response.json({ ErrorCode: 1 });
          return success({ result: basic });
        }
        // 미구현 유형도 기존 품목 응답을 읽고 일반 공지 조회까지 진행한다.
        if (path.endsWith("/selectItemAnncMngV.do")) {
          calls.push("품목 상세");
          return noticeDetail({ prcmBsneSeCd: business });
        }
        if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
        assert.fail(path);
      },
      /** @returns 단건 목록에서 공고를 한 번 제공하고 이후에는 빈 페이지를 반환한다. */
      function listRows() {
        if (listed) return [];
        listed = true;
        return [{
          bidPbancUntyNo: key.number, bidPbancUntyOrd: key.revision, untyBidPbancRegTyCd: "통050002",
          prcmBsneSeCd: business, scsbdMthdDtlsCrtrNo: criteria,
        }];
      });
      // 확인된 목록 값과 기본정보 처리 방식에 따른 상세 수집 결과를 기다린다.
      const collected = collectNotice(key, "낙030009", failures.push.bind(failures), lookup);
      // 점검이면 상세를 시작하지 않고 그 외에는 기존 품목 응답을 보존한다.
      if (basic === "maintenance") {
        /** @param error 수집 진입점이 반환한 점검 여부를 검사할 오류. */
        await assert.rejects(collected, function isMaintenance(error) { return Boolean(findMaintenance(error)); });
        assert.deepEqual(calls, ["기본정보"]);
      } else {
        const { notice } = await collected;
        assert.equal(notice.payload.dmItemMap.bidPbancNo, key.number);
        assert.equal(notice.documents.foreignGoods, undefined);
        assert.deepEqual(calls, expectedCalls ? ["기본정보", "품목 상세"] : ["품목 상세"]);
      }
      // 일반 조회 오류만 이력에 전달됐는지 확인한다.
      assert.equal(failures.length, expectedFailures);
    });
  }
});

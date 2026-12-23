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
test("일반 상세는 필요한 경우에만 기본정보를 조회하고 판정된 상세 응답을 사용한다", async function verifyCollection(t) {
  // 시나리오마다 목록 값, 기본정보 상태, 기대 요청 횟수 및 실패 기록을 지정한다.
  const scenarios = [
    ["내자 카탈로그", "01", "00298", undefined, 0, 0],
    ["일반용역 카탈로그 보완", "03", null, { scsbdMthdCd: "낙030010", scsbdMthdDtlsCrtrNo: "00450" }, 1, 0],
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
      // 목록 또는 보완 응답에서 카탈로그로 판정되는 시나리오의 기대 호출을 지정한다.
      const catalog = criteria === "00298" || basic?.scsbdMthdDtlsCrtrNo === "00450";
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
        // 카탈로그는 원본 전용 제출 ID와 본문 키로 상세 첫 장을 요청한다.
        if (path.endsWith("/selectCtglBidPbacDtlInfo.do")) {
          calls.push("카탈로그 상세");
          assert.equal(options.headers.submissionid, "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_selectCtglBidPbac");
          const input = JSON.parse(options.body).dlBidPbancM;
          assert.equal(input.bidPbancNo, key.number);
          assert.equal(input.bidPbancOrd, key.revision);
          assert.equal(input.currentPage, 1);
          assert.equal(input.recordCountPerPage, "");
          return success({
            dlBidPbancM: { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "카탈로그 공고", prcmBsneSeCd: business },
            dlBidPbancItemL: [], dmItemBaseAmtList: [],
          });
        }
        // 다른 유형은 기존 품목 응답을 읽고 일반 공지 조회까지 진행한다.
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
      // 점검이면 상세를 시작하지 않고 그 외에는 유형에 맞는 원본 맵을 보존한다.
      if (basic === "maintenance") {
        /** @param error 수집 진입점이 반환한 점검 여부를 검사할 오류. */
        await assert.rejects(collected, function isMaintenance(error) { return Boolean(findMaintenance(error)); });
        assert.deepEqual(calls, ["기본정보"]);
      } else {
        const { notice } = await collected;
        // 전용 수집 표시와 원본 맵을 함께 확인해 이전 일반 저장본을 구분한다.
        assert.equal((catalog ? notice.payload.dlBidPbancM : notice.payload.dmItemMap).bidPbancNo, key.number);
        assert.equal(notice.documents.catalog, catalog ? true : undefined);
        assert.equal(notice.documents.foreignGoods, undefined);
        // 기본정보가 필요할 때만 상세 조회보다 먼저 호출한다.
        assert.deepEqual(calls, [...(expectedCalls ? ["기본정보"] : []), catalog ? "카탈로그 상세" : "품목 상세"]);
      }
      // 일반 조회 오류만 이력에 전달됐는지 확인한다.
      assert.equal(failures.length, expectedFailures);
    });
  }
});

// 카탈로그 전용 요청으로 수집한 자료가 동일한 관리자 상세 진입점에서 표시되는지 검증한다.
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
// 첨부 요청과 화면에서 함께 사용할 공통 그룹 식별자다.
const { group } = require("../../helpers/g2b-test-fixtures.cjs");

/** 카탈로그 상세 원본과 후속 품목, 기초가격·첨부의 기존 경로를 한 공고에서 확인한다. */
test("카탈로그는 원본 페이지와 기존 기초가격·첨부를 공통 상세로 표시한다", async function verifyCatalog(t) {
  // 단건 목록과 요청 결과에 동일한 공고번호와 차수를 사용한다.
  const identity = { bidPbancNo: key.number, bidPbancOrd: key.revision };
  // 첫 장과 다음 장에서 공유할 상세 원본의 업무구분과 표시 조건을 준비한다.
  const detail = {
    ...identity, bidPbancNm: "카탈로그 상세", prcmBsneSeCd: "03", scsbdMthdDtlsCrtrNo: "00450",
    emrgPbancYn: "Y", lastPbancYn: "N", slprRcptBgngDt: "20261221", slprRcptBgngDtTime: "1040",
    totlPnprTnum: "15", picNm: "담당자", picTlphNo: "0421234567", itemPbancUntyAtchFileNo: group,
  };
  // 원본 화면에서 요청한 페이지와 기초가격·첨부 호출 횟수를 모은다.
  const pages = [];
  let amountRequests = 0;
  let attachmentRequests = 0;
  /**
   * 카탈로그 상세와 기존 공통 조회의 HTTP 응답을 대체한다.
   * @param path 호출 경로.
   * @param options 원본 API에 전달하는 본문과 헤더.
   * @returns 해당 경로의 모의 응답.
   */
  mockFetch(t, function respond(path, options) {
    // 익명 조회 세션을 초기화한다.
    if (path === "/") return session();
    // 공통 업무진행과 공지는 빈 목록을 반환해 상세 검증과 분리한다.
    if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    // 첫 장이 가득 찬 원본 형식에는 다음 페이지 정보가 없어도 후속 물품을 확인한다.
    if (path.endsWith("/selectCtglBidPbacDtlInfo.do")) {
      const { currentPage } = JSON.parse(options.body).dlBidPbancM;
      pages.push(currentPage);
      const first = currentPage === 1;
      return success({
        dlBidPbancM: detail,
        dlBidPbancCnM: { snpsCn: "화면에 표시하지 않는 원본" },
        dlBidPbancItemL: first
          ? Array.from({ length: 10 }, (_, index) => ({ bidPbancItemSqno: index + 1, dtlsPrnmNm: `첫 장 물품 ${index + 1}` }))
          : [{ bidPbancItemSqno: 11, dtlsPrnmNm: "다음 장 물품" }],
        dmItemBaseAmtList: [{ bidClsfNo: "1", baseAmt: 1234, inptDt: "20261222100000" }],
      });
    }
    // 기초가격상세가 원본 공고번호로 기존 API를 호출하는지 확인한다.
    if (path.endsWith("/selectBaseAmtDtlPopup.do")) {
      amountRequests++;
      assert.deepEqual(JSON.parse(options.body).dlBsisAmtM, { ...identity, sign: "", sign2: "", sign3: "" });
      return success({ result: { bidInfo: detail, listBaseEstiPrice: [] } });
    }
    // 공용 첨부 조회가 카탈로그 원본과 같은 그룹, 업무경로, 테이블과 컬럼을 사용하는지 확인한다.
    if (path.endsWith("/selectUntyAtchFileList.do")) {
      attachmentRequests++;
      const input = JSON.parse(options.body).dlUntyAtchFileM;
      assert.deepEqual([input.untyAtchFileNo, input.bsnePath, input.tblNm, input.colNm],
        [group, "PNPE", "PBANC_BID_PBANC", "ITEM_PBANC_UNTY_ATCH_FILE_NO"]);
      // 원본이 공개 대상으로 표시한 파일만 기존 다운로드 표에 나타난다.
      return success({ dlUntyAtchFileL: [{ atchFileSqno: 1, orgnlAtchFileNm: "카탈로그 첨부.pdf", scrnIndtYn: "Y" }] });
    }
    // 지정한 상세와 부가 조회 이외의 경로는 호출하지 않는다.
    assert.fail(path);
  });
  // 기간 수집과 같은 진입점에서 상세 및 관련 자료를 수집한다.
  const failures = [];
  const { notice } = await collectNotice(key, "낙030010", failures.push.bind(failures), {
    businessCode: "03", rawRevision: key.revision, scsbdMthdDtlsCrtrNo: "00450",
  });
  // 첫 페이지, 후속 페이지 및 화면에 숨긴 응답까지 원본으로 보존한다.
  assert.deepEqual(failures, []);
  assert.deepEqual(pages, [1, 2]);
  assert.equal(amountRequests, 1);
  assert.equal(attachmentRequests, 1);
  assert.equal(notice.payload.dlBidPbancItemL.length, 10);
  assert.equal(notice.payload.catalogItemPages[0].dlBidPbancItemL[0].bidPbancItemSqno, 11);
  assert.equal(notice.payload.dlBidPbancCnM.snpsCn, "화면에 표시하지 않는 원본");
  // 저장 형식의 데이터를 상세 진입점에서 다시 읽어 표와 기존 다운로드·기초가격 제어 표시를 확인한다.
  const restored = JSON.parse(JSON.stringify(notice));
  const markup = await renderMarkup(await NoticeDetail({ notice: restored, links: {} }));
  assert.match(markup, /2026\/12\/21 10:40/);
  assert.match(markup, /긴급공고/);
  assert.match(markup, /최종 공고가 아닙니다/);
  assert.match(markup, /aria-label="구매대상물품"[\s\S]*다음 장 물품/);
  assert.match(markup, /기초금액조회/);
  assert.match(markup, /공개시각 2026\/12\/22 10:00:00/);
  assert.match(markup, /카탈로그 첨부\.pdf/);
  assert.doesNotMatch(markup, /화면에 표시하지 않는 원본|카탈로그입찰공고서/);
  // 공개 금액과 첨부가 없으면 섹션과 빈 건수 문구를 모두 숨긴다.
  restored.payload.dmItemBaseAmtList = [];
  restored.documents.attachments.dlUntyAtchFileL = [];
  const empty = await renderMarkup(await NoticeDetail({ notice: restored, links: {} }));
  assert.doesNotMatch(empty, /기초금액공개|기초금액조회|전체 0건|파일첨부|연관정보/);
  // 첨부 조회 실패는 빈 아코디언 없이 공통 오류 문구로 남긴다.
  restored.documents.unavailable = ["attachments"];
  const failed = await renderMarkup(await NoticeDetail({ notice: restored, links: {} }));
  assert.match(failed, /파일첨부를 가져오지 못했습니다/);
  assert.doesNotMatch(failed, />파일첨부</);
});

/** 카탈로그의 계약과 원본 관련공고가 기존 연관정보 섹션과 링크를 사용하는지 확인한다. */
test("카탈로그 상세는 공통 연관정보와 기존 업무 링크를 표시한다", async function verifyCatalogRelations() {
  // 보충 링크를 공통 상세의 입력 형식으로 전달할 React 요소를 준비한다.
  const { createElement } = require("react");
  // 공고 원본에 관계 필드가 없으면 계약만으로 연관정보가 나타나는지 먼저 확인한다.
  const notice = {
    ...key, title: "카탈로그 공고", documents: { catalog: true },
    contracts: [{ number: "CN-TEST", revision: "000" }],
    payload: { dlBidPbancM: { bidPbancNm: "카탈로그 공고", prcmBsneSeCd: "03" } },
  };
  // 계약현황의 기존 링크를 받아 같은 섹션에 표시한다.
  const contractOnly = await renderMarkup(await NoticeDetail({ notice, links: { contractPath: () => "/contract" } }));
  assert.match(contractOnly, />연관정보<[\s\S]*href="\/contract"/);

  // 공통 추출기가 인식하는 원본 필드에 사전규격과 발주계획 및 두 관련 공고를 넣는다.
  Object.assign(notice.payload.dlBidPbancM, {
    bfSpecRegNo: "SPEC-TEST", oderPlanUntyNo: "PLAN-TEST",
    relaPbancList: [
      { bidPbancNo: "R26BK00000002", bidPbancOrd: "1" },
      { bidPbancNo: "R26BK00000003", bidPbancOrd: "0" },
    ],
  });
  // 연관정보가 구매대상물품보다 먼저 배치되는지 확인할 표시 행을 넣는다.
  notice.payload.dlBidPbancItemL = [{ bidPbancItemSqno: 1, dtlsPrnmNm: "표시 물품" }];
  // 저장 공고의 상세 주소와 미수집 공고의 나라장터 원본 주소를 같은 섹션에서 확인한다.
  const markup = await renderMarkup(await NoticeDetail({
    notice, orderPlanNumber: "PLAN-TEST",
    supplementalRelations: createElement("a", { href: "/supplement" }, "보충 링크"),
    links: {
      contractPath: () => "/contract",
      noticePath: ({ number, revision }) => number === "R26BK00000002" ? `/notice/${revision}` : undefined,
      priorSpecPath: () => "/spec",
      orderPlanPath: () => "/plan",
    },
  }));
  // 보충 링크와 공통 섹션이 각각 한 번만 렌더링되고 기존 업무 링크가 함께 표시된다.
  assert.equal([...markup.matchAll(/>연관정보</g)].length, 1);
  assert.equal([...markup.matchAll(/href="\/supplement"/g)].length, 1);
  assert.match(markup, /href="\/notice\/001"/);
  assert.match(markup, /href="https:\/\/www\.g2b\.go\.kr\/[^"]*bidPbancNo=R26BK00000003/);
  assert.match(markup, /href="\/spec"/);
  assert.match(markup, /href="\/plan"/);
  assert.ok(markup.indexOf(">연관정보<") < markup.indexOf(">구매대상물품<"));
});

/** 후속 페이지에서 API 오류나 중복 물품을 받으면 공고 전체 수집이 실패하는지 확인한다. */
test("카탈로그는 잘못된 후속 물품 페이지를 반환하지 않는다", async function verifyIncompleteCatalog(t) {
  // 서버 오류, 비어 있는 페이지, 중복 행을 각각 독립적으로 검증한다.
  for (const mode of ["오류", "빈 페이지", "중복"]) {
    /** @param scenario 모의 요청을 격리하는 테스트 컨텍스트. */
    await t.test(mode, async function verifyFailure(scenario) {
      // 실패 이후에 일반 공지나 첨부 조회가 시작되지 않는지 요청 장 번호로 확인한다.
      const pages = [];
      /**
       * 첫 장은 다음 페이지를 예고하고 다음 장에만 실패 조건을 적용한다.
       * @param path 모의 조회의 경로.
       * @param options 카탈로그 요청 본문.
       * @returns 첫 장 또는 검증에 실패하도록 구성한 후속 응답.
       */
      mockFetch(scenario, function respond(path, options) {
        // 단건 수집의 익명 세션과 업무진행 조회만 허용한다.
        if (path === "/") return session();
        if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
        assert.match(path, /selectCtglBidPbacDtlInfo\.do$/);
        // 첫 장 다음의 요청 횟수를 기록한다.
        const { currentPage } = JSON.parse(options.body).dlBidPbancM;
        pages.push(currentPage);
        // 후속 서버 오류는 원본 업무 오류로 반환한다.
        if (currentPage === 2 && mode === "오류") return Response.json({ ErrorCode: 1 });
        // 두 번째 장에 빈 배열 또는 첫 장과 중복된 순번을 반환한다.
        return success({
          dlBidPbancM: { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "카탈로그 공고", prcmBsneSeCd: "03" },
          dlBidPbancItemL: currentPage === 2 && mode === "빈 페이지" ? [] :
            [{ bidPbancItemSqno: 1, currentPage, nextRowYn: currentPage === 1 ? "Y" : "N" }],
        });
      });
      // 불완전한 수집 결과로 저장을 이어갈 수 없는지 확인한다.
      await assert.rejects(collectNotice(key, "낙030010", undefined, {
        businessCode: "03", rawRevision: key.revision, scsbdMthdDtlsCrtrNo: "00450",
      }));
      assert.deepEqual(pages, [1, 2]);
    });
  }
});

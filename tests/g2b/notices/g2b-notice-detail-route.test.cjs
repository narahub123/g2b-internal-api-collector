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

  // 개찰결과처럼 관리자 보충 링크만 있을 때도 물품 바로 앞의 공통 섹션에 표시한다.
  const items = [{ bidPbancItemSqno: 1, dtlsPrnmNm: "표시 물품" }];
  const supplementalOnly = await renderMarkup(await NoticeDetail({
    notice: { ...notice, contracts: [], payload: { ...notice.payload, dlBidPbancItemL: items } },
    links: {},
    supplementalRelations: createElement("a", { href: "/opening" }, "개찰결과"),
  }));
  // 본문 제목의 실제 렌더링 순서와 링크가 들어간 섹션을 함께 확인한다.
  const headings = [...supplementalOnly.matchAll(/<h2\b[^>]*><button\b[^>]*>([^<]+)</g)].map(([, title]) => title);
  assert.deepEqual(headings, ["공고일반", "연관정보", "구매대상물품"]);
  assert.match(supplementalOnly, />연관정보<[\s\S]*href="\/opening"/);

  // 공통 추출기가 인식하는 원본 필드에 사전규격과 발주계획 및 두 관련 공고를 넣는다.
  Object.assign(notice.payload.dlBidPbancM, {
    bfSpecRegNo: "SPEC-TEST", oderPlanUntyNo: "PLAN-TEST",
    relaPbancList: [
      { bidPbancNo: "R26BK00000002", bidPbancOrd: "1" },
      { bidPbancNo: "R26BK00000003", bidPbancOrd: "0" },
    ],
  });
  // 연관정보가 구매대상물품보다 먼저 배치되는지 확인할 표시 행을 넣는다.
  notice.payload.dlBidPbancItemL = items;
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

// 개찰 조회 조건 검증에는 실제 데이터베이스나 네트워크가 필요하지 않다.
const { openingResultQueries } = require("../../../src/entities/opening-result/model/opening-result");

/** 카탈로그 업무진행 행의 식별자·상태 검증과 개찰차수별 분류 중복 제거를 확인한다. */
test("카탈로그 개찰 조건은 동일 공고의 유효한 업무진행 행만 사용한다", function verifyCatalogOpeningQueries() {
  // 상세 응답과 업무진행 응답의 공고 식별자를 일치시킨다.
  const notice = { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: "03" };
  const row = { ...notice, bidPbancOrd: 0, bidPrgrsOrd: 1, bidClsfNo: 1, bidPgst: "입160005" };
  // 잘못된 행이 각각 다른 개찰차수로 잘못 편입되지 않도록 고유한 값으로 구분한다.
  const rows = [
    row, { ...row }, { ...row, bidClsfNo: "2", bidPgst: "입160010" },
    { ...row, bidPbancNo: "R26BK00000002", bidPrgrsOrd: 2 },
    { ...row, bidPbancOrd: "001", bidPrgrsOrd: 3 },
    { ...row, prcmBsneSeCd: "01", bidPrgrsOrd: 4 },
    { ...row, prcmBsneSeCd: "", bidPrgrsOrd: 5 },
    { ...row, bidClsfNo: "", bidPrgrsOrd: 6 },
    { ...row, bidPrgrsOrd: "invalid" },
    { ...row, bidPgst: "입160003", bidPrgrsOrd: 7 },
    { ...row, bidPgst: undefined, bidPgstNm: "유찰", bidPrgrsOrd: 8 },
  ];
  // 빈 카탈로그 목록은 상세의 일반 진행현황으로 넘어가지 않는다.
  const payload = { dlBidPbancM: notice, dlBidBasePgstL: [{ ...row, bidPgstCd: row.bidPgst }] };
  assert.deepEqual(openingResultQueries(payload, []), []);
  // 정상화된 차수와 분류, 공통 상태 및 API 경로를 확인한다.
  const queries = openingResultQueries(payload, rows);
  assert.deepEqual(queries.map(({ openingRevision, classification, endpoint }) => [openingRevision, classification, endpoint]), [
    ["001", "1", "selectOnbsRsltFbid"], ["001", "2", "selectOnbsRsltSbidGods"],
  ]);
  // 상태 필드는 변환 결과에만 사용하고 업무진행 원본에 추가하지 않는다.
  assert.equal(Object.hasOwn(row, "bidPgstCd"), false);
});

// 설정된 경우에만 운영과 같은 마이그레이션을 적용한 격리 PostgreSQL을 사용한다.
const catalogPostgresUrl = process.env.G2B_POSTGRES_TEST_URL;
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");

/** 민간 전용 응답은 빈 배열을 허용하고 필수 배열 누락과 다른 공고 식별자를 거절한다. */
test("민간 개찰결과의 필수 배열과 공고 식별자를 검증한다", function verifyPrivateOpeningResponse() {
  // 요청한 공고와 분류에 속하는 빈 응답을 준비한다.
  const { openingResultDetail } = require("../../../src/entities/opening-result/model/opening-result-api");
  const target = { ...key, openingRevision: "001" };
  const query = { ...target, classification: "1", businessCode: "22" };
  const pbancMap = { bidPbancNo: key.number, bidPbancOrd: 0, bidPrgrsOrd: 1, bidClsfNo: 1 };
  const result = { pbancMap, noceMap: {}, grdLisList: [], oobsRsltList: [] };
  // 응답 목록이 비어 있어도 결과를 보존한다.
  const detail = openingResultDetail("selectOobsRsltDetl", { result }, target, query);
  assert.deepEqual([detail.grdLisList, detail.oobsRsltList], [[], []]);
  // 필수 배열 중 하나가 없거나 객체로 바뀌면 거절한다.
  for (const field of ["grdLisList", "oobsRsltList"]) {
    for (const value of [undefined, {}]) {
      assert.throws(() => openingResultDetail("selectOobsRsltDetl", {
        result: { ...result, [field]: value },
      }, target, query), new RegExp(field));
    }
  }
  // 공고·개찰차수 또는 분류가 다른 자료를 저장하지 않는다.
  for (const identity of [{ bidPbancNo: "other" }, { bidPbancOrd: 9 }, { bidPrgrsOrd: 2 }, { bidClsfNo: 3 }]) {
    assert.throws(() => openingResultDetail("selectOobsRsltDetl", {
      result: { ...result, pbancMap: { ...pbancMap, ...identity } },
    }, target, query), /요청한 민간 개찰결과가 아닙니다/);
  }
});

/** 민간과 연계기관의 개찰 요청, 저장 및 관계 연결을 실제 PostgreSQL에서 확인한다. */
test("민간과 연계기관은 최초 업무진행 응답으로만 개찰결과를 수집한다", { skip: !catalogPostgresUrl }, async function verifyOpeningCollection(t) {
  // 이 테스트에만 마이그레이션이 적용된 독립 DB를 지정한다.
  const localUrl = await createPostgresTestDatabase(t, catalogPostgresUrl);
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  const { closeG2bDatabase, getG2bDatabase, getG2bRepository } = require("../../../src/server/g2b/repository");
  const { openWorkRelations } = require("../../../src/server/g2b/repository/work-relations");
  const { executeNoticeJob } = require("../../../src/features/collect-g2b/api/collect-and-save-notice");
  const { collectOpeningResult } = require("../../../src/features/collect-g2b/api/opening-results");
  // 케이스마다 다른 저장 공고를 사용하며 연계기관에는 자체번호와 별도 통합번호를 제공한다.
  const cases = ["21", "22", "23", "24", "01"].map((businessCode, index) => ({
    businessCode, number: `R26B${businessCode === "01" ? "M" : "K"}0000001${index}`, revision: "000",
  }));
  // 각 케이스의 요청 횟수와 식별자를 외부 응답 대체 함수에서 검사한다.
  let scenario;
  let progressCalls = 0;
  let openingCalls = 0;
  // 민간 목록 제출은 상세 요청과 별도로 세고 후속 응답 실패를 재현한다.
  let listPages = [];
  let failOpeningPage = false;
  /**
   * 수집에 필요한 나라장터 응답을 외부 연결 없이 제공한다.
   * @param path 요청 경로.
   * @param options 요청 본문 및 헤더.
   * @returns 요청 유형에 맞는 모의 HTTP 응답.
   */
  mockFetch(t, function respond(path, options) {
    // 상세에 진행행이 있는 경우에도 업무진행의 유효한 행만 요청에 사용해야 한다.
    const { detail, progress, source, rawRevision, linked } = scenario;
    if (path === "/") return session();
    if (path.endsWith("/srchWorkPrgs.do")) {
      // 업무진행은 현재 공고 수집에서 한 번만 조회한다.
      progressCalls++;
      const { workBizNo, workBizOrd } = JSON.parse(options.body).dlWorkParamM;
      assert.deepEqual([workBizNo, workBizOrd], [source, rawRevision]);
      return success({ dlWorkPrgsL: [
        progress, progress,
        { ...progress, bidPrgrsOrd: 2, bidPgst: "입160003" },
        { ...progress, bidPrgrsOrd: 3, bidClsfNo: "" },
        { ...progress, bidPrgrsOrd: 4, bidPbancNo: "다른 공고" },
        { ...progress, bidPrgrsOrd: 5, bidClsfYn: "Y" },
        { ...progress, bidPrgrsOrd: 6, prcmBsneSeCd: "09" },
      ] });
    }
    // 공고 상세 및 부가 공지 조회는 기존의 성공 응답 구조를 유지한다.
    if (path.endsWith("/selectBidPbancDetl.do")) return success({
      result: { bidPbancMap: detail },
      dlBidBasePgstL: [{ ...progress, bidPrgrsOrd: 7, bidPgstCd: "입160005" }],
    });
    if (path.endsWith("/selectLinkInstBidPbancDtl.do")) return success({ dlUntyBidPbancM: detail });
    if (path.endsWith("/selectBidNoceDetl.do")) return success({ result: { noceList: [] } });
    if (path.endsWith("/selectCommCdList.do")) return success({ dlCommCdL: [] });
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    if (path.endsWith("/selectRsvePrceInfo.do")) {
      // 개찰완료의 기존 예정가격 조회도 정상 완료하도록 공고 식별자를 되돌려준다.
      return success({ pbancInfo: JSON.parse(options.body).dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    // 연계기관은 기존 공통 API, 민간은 전용 API를 사용해야 한다.
    openingCalls++;
    const input = JSON.parse(options.body);
    if (linked) {
      assert.match(path, /selectOnbsRsltFbid\.do$/);
      assert.deepEqual([input.dlSrchOnbsRsltBidInM.bidPbancNo, input.dlSrchOnbsRsltBidInM.bidPbancOrd], [source, rawRevision]);
      return success({ result: { bidPrgrs: input.dlSrchOnbsRsltBidInM } });
    }
    // 민간의 HTTP 계약과 빈 배열 저장을 함께 검증한다.
    assert.equal(path, "/nn/nnb/nnbd/selectOobsRsltDetl.do");
    assert.equal(new Headers(options.headers).get("Menu-Info"),
      '{"menuNo":"15620","menuCangVal":"FIUA027_01","bsneClsfCd":"%EC%97%85130020","scrnNo":"08542"}');
    const listPage = input.dlSrchCndtM.currentPage;
    // 일반용역만 여러 페이지를 사용하여 기존 저장본 보존까지 확인한다.
    const multipage = progress.prcmBsneSeCd === "22";
    if (multipage && typeof listPage === "number") {
      // 첫 상세가 아닌 목록 요청은 별도 제출 식별자로 전송한다.
      openingCalls--;
      listPages.push(listPage);
      assert.match(new Headers(options.headers).get("submissionid"), /selectOobsRsltDetlLst$/);
      if (failOpeningPage && listPage === 2) return success({ result: { oobsRsltList: [] } });
      const rows = [];
      for (let index = 0; index < (listPage === 1 ? 10 : 1); index++) {
        const rowNum = (listPage - 1) * 10 + index + 1;
        rows.push({ rowNum, totCnt: 11, nextRowYn: listPage === 1 ? "Y" : "N", currentPage: listPage });
      }
      return success({ result: { oobsRsltList: rows } });
    }
    assert.equal(new Headers(options.headers).get("submissionid"), "FIUA027_01_wframe_popupCnts_onbsRsltWfrm_selectOobsRsltDetl");
    assert.deepEqual(input.dlSrchCndtM, {
      bidPbancNo: source, bidPbancOrd: rawRevision, bidClsfNo: "1", bidPrgrsOrd: "001",
      bidPbancPgstCd: "", kbrdrId: "", etpsUntyGrpNo: "", prcrId: "", prcsRsn: "",
      cvlnOrbySeCd: "", cvlnEtpsSrngPgstCd: "", myBdonLisMovYn: "", currentPage: "", recordCountPerPage: "10",
    });
    return success({ result: { pbancMap: input.dlSrchCndtM, noceMap: {}, grdLisList: [],
      oobsRsltList: multipage ? [{ rowNum: 1, totCnt: 11, nextRowYn: "Y" }] : [] } });
  });
  try {
    // 실제 작업과 관계 저장소를 통해 각 유형의 수집 결과를 확인한다.
    const repository = getG2bRepository();
    const graph = openWorkRelations(getG2bDatabase());
    for (const { businessCode, ...storage } of cases) {
      // 연계기관 자체번호는 일반 공고번호 형식과 다르며 원본 차수 표기를 유지한다.
      const linked = businessCode === "01";
      const source = linked ? "연계-2026/개찰" : storage.number;
      const rawRevision = linked ? "00" : storage.revision;
      const title = "개찰 수집 확인 공고";
      const detail = linked ? {
        untyBidPbancNo: storage.number, untyBidPbancOrd: storage.revision,
        bidPbancUntyNo: source, bidPbancUntyOrd: rawRevision, bidPbancNm: title, prcmBsneSeCd: businessCode,
      } : { bidPbancNo: source, bidPbancOrd: rawRevision, bidPbancNm: title };
      const progress = {
        bidPbancNo: source, bidPbancOrd: rawRevision, prcmBsneSeCd: businessCode,
        bidPrgrsOrd: 1, bidClsfNo: 1, bidPgst: linked ? "입160005" : "입160010",
      };
      scenario = { linked, source, rawRevision, detail, progress };
      const input = { ...storage, title, methodCode: "", lookup: {
        rawRevision, businessCode, registrationType: linked ? "통050001" : "통050002",
        ...(linked ? { linkedInstitutionKey: storage, linkedInstitutionSourceNumber: source } : {}),
      } };
      // 업무진행 1회와 개찰 상세 1회로 유효한 분류만 저장한다.
      progressCalls = 0;
      openingCalls = 0;
      listPages = [];
      const [id] = await repository.noticeQueue.enqueue([input], true);
      // 오류가 있으면 시나리오와 작업 결과를 함께 표시한다.
      const outcome = await executeNoticeJob({ id, input, force: true, executions: 1 });
      assert.equal(outcome.kind, "success", `${businessCode}: ${outcome.error ?? ""}`);
      assert.deepEqual([progressCalls, openingCalls], [1, 1]);
      // 관계는 외부 조회 번호가 달라도 수집 공고의 저장 키에서 사용할 수 있다.
      const relations = await graph.list({ ...storage, section: "notices" });
      assert.deepEqual(relations.filter(({ section }) => section === "opening-results")
        .map(({ number, revision, openingRevision, available }) => [number, revision, openingRevision, available]),
      [[storage.number, storage.revision, "001", true]]);
      // 저장 조건을 이용한 강제 재수집은 업무진행을 추가로 호출하지 않는다.
      const resultKey = { ...storage, openingRevision: "001" };
      const saved = await repository.findOpeningResult(resultKey);
      assert.equal(saved.results.length, 1);
      assert.equal(saved.results[0].query.number, storage.number);
      if (!linked && businessCode !== "22") assert.deepEqual(saved.results[0].detail.oobsRsltList, []);
      if (businessCode === "22") {
        // 전체 행이 저장된 뒤 후속 페이지가 실패하면 현재 결과를 부분 목록으로 덮어쓰지 않는다.
        assert.deepEqual(listPages, [1, 2]);
        assert.equal(saved.results[0].detail.oobsRsltList.length, 11);
        failOpeningPage = true;
        await assert.rejects(collectOpeningResult(resultKey, [saved.results[0].query], true));
        const afterFailure = await repository.findOpeningResult(resultKey);
        assert.deepEqual(afterFailure.results, saved.results);
        failOpeningPage = false;
        // 최근 일부 목록을 저장한 상태에서는 강제 옵션 없이 전체를 다시 수집한다.
        const entry = saved.results[0];
        await repository.saveOpeningResult({
          ...saved, collectedAt: new Date().toISOString(),
          results: [{ ...entry, detail: { ...entry.detail, oobsRsltList: entry.detail.oobsRsltList.slice(0, 1) } }],
        });
        await collectOpeningResult(resultKey, [entry.query]);
        assert.equal((await repository.findOpeningResult(resultKey)).results[0].detail.oobsRsltList.length, 11);
        assert.deepEqual(listPages, [1, 2, 1, 2, 1, 2]);
        assert.deepEqual([progressCalls, openingCalls], [1, 3]);
        continue;
      }
      await collectOpeningResult(resultKey, [saved.results[0].query], true);
      assert.deepEqual([progressCalls, openingCalls], [1, 2]);
    }
  } finally {
    // 격리 DB의 연결을 닫고 기존 환경을 복구한다.
    await closeG2bDatabase();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

/** 모의 나라장터 응답으로 수집, 관계 저장, 관리자 상세 표시까지 실제 PostgreSQL 경로를 확인한다. */
test("카탈로그 개찰결과를 저장하고 관리자 연관정보에 한 번 표시한다", { skip: !catalogPostgresUrl }, async function verifySavedCatalogOpening(t) {
  // 프로젝트 저장소가 이 테스트의 격리 DB에 연결되도록 설정한다.
  const localUrl = await createPostgresTestDatabase(t, catalogPostgresUrl);
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  const { closeG2bDatabase, getG2bDatabase, getG2bRepository } = require("../../../src/server/g2b/repository");
  const { openWorkRelations } = require("../../../src/server/g2b/repository/work-relations");
  const { executeNoticeJob } = require("../../../src/features/collect-g2b/api/collect-and-save-notice");
  const { NoticeDetailPage } = require("../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage");
  // 두 개찰차수는 같은 상세 링크를 쓰며, 동일 분류의 반복 행은 한 번만 조회해야 한다.
  const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "카탈로그 개찰 공고", prcmBsneSeCd: "03" };
  const progress = { ...detail, bidPrgrsOrd: "001", bidClsfNo: "1", bidPgst: "입160005" };
  const openings = [];
  let progressCalls = 0;
  /**
   * 외부 조회 없이 업무진행과 개찰결과를 정상 응답으로 대체한다.
   * @param path 호출 경로.
   * @param options 개찰 요청 본문.
   * @returns 모의 HTTP 응답.
   */
  mockFetch(t, function respond(path, options) {
    // 기존 세션과 공고 부가 공지 응답을 제공한다.
    if (path === "/") return session();
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    // 수집 시 업무진행 응답을 한 번 요청하는지 기록한다.
    if (path.endsWith("/srchWorkPrgs.do")) {
      progressCalls++;
      return success({ dlWorkPrgsL: [progress, progress, { ...progress, bidPrgrsOrd: "002" }] });
    }
    // 카탈로그 상세에는 진행현황을 제공하지 않는다.
    if (path.endsWith("/selectCtglBidPbacDtlInfo.do")) {
      return success({ dlBidPbancM: detail, dlBidPbancItemL: [], dmItemBaseAmtList: [] });
    }
    // 검증을 통과한 유찰 조회만 기록해 정상 결과로 저장하도록 한다.
    assert.match(path, /selectOnbsRsltFbid\.do$/);
    const result = JSON.parse(options.body).dlSrchOnbsRsltBidInM;
    openings.push(result.bidPrgrsOrd);
    return success({ result: { bidPrgrs: result } });
  });
  /**
   * 실제 관리자 페이지에서 라우터 컨트롤을 제외한 상세 본문을 렌더링한다.
   * @returns 연관정보와 상세 내용을 포함한 HTML.
   */
  async function renderCatalogBody() {
    // 페이지가 기존 관계 로더와 링크 생성기를 적용한 결과를 받는다.
    const page = await NoticeDetailPage({ params: Promise.resolve(key) });
    // 현재 공고의 본문에서만 표시 여부를 확인한다.
    const body = page.props.children.find((element) => element?.props?.notice);
    return renderMarkup(await NoticeDetail({ ...body.props, renderActions: undefined }));
  }
  try {
    // 카탈로그 분류가 준비된 실제 큐 입력과 저장 진입점을 사용한다.
    const repository = getG2bRepository();
    // 확인된 차수의 관계만 저장된 경우 빈 연관정보나 개찰결과 링크가 나오지 않는다.
    await repository.save({
      ...key, title: detail.bidPbancNm, collectedAt: "2026-01-01T00:00:00Z",
      documents: { catalog: true }, payload: { dlBidPbancM: detail },
    }, ["001"]);
    assert.doesNotMatch(await renderCatalogBody(), />연관정보<|href="[^"]*\/opening-results\//);
    const input = { ...key, title: detail.bidPbancNm, methodCode: "", lookup: {
      rawRevision: key.revision, businessCode: "03", scsbdMthdDtlsCrtrNo: "00450",
    } };
    const [id] = await repository.noticeQueue.enqueue([input], true);
    assert.equal((await executeNoticeJob({ id, input, force: true, executions: 1 })).kind, "success");
    assert.equal(progressCalls, 1);
    assert.deepEqual(openings.sort(), ["001", "002"]);
    // 개찰결과가 저장된 두 차수는 공고 관계 조회에서 모두 링크 가능 상태다.
    const graph = openWorkRelations(getG2bDatabase());
    const relations = await graph.list({ ...key, section: "notices" });
    assert.deepEqual(relations.filter(({ section }) => section === "opening-results")
      .map(({ openingRevision, available }) => [openingRevision, available]).sort(), [["001", true], ["002", true]]);
    // 실제 관리자 페이지에서 공통 상세 본문의 링크를 렌더링한다.
    const markup = await renderCatalogBody();
    assert.match(markup, />연관정보</);
    assert.equal([...markup.matchAll(/href="\/admin\/g2b\/opening-results\/R26BK00000001\/000"/g)].length, 1);
    // 같은 공고를 다시 수집해도 이미 저장된 개찰 상세의 요청은 반복하지 않는다.
    assert.equal((await executeNoticeJob({ id, input, force: true, executions: 2 })).kind, "success");
    assert.equal(progressCalls, 2);
    assert.deepEqual(openings.sort(), ["001", "002"]);
  } finally {
    // 격리 DB의 연결을 닫고 기존 환경값을 복구한다.
    await closeG2bDatabase();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

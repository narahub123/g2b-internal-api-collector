// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 업무 원본을 저장하고 목록과 연결 데이터를 조회한 뒤 삭제의 연쇄 정리를 검증한다. */
test("PostgreSQL 업무 원본 저장소와 연결 데이터 삭제를 검증한다", { skip: !testUrl }, async (t) => {
  // 공고 삭제 시 함께 정리되는 관심 항목 저장소를 불러온다.
  const { openInterests } = require("../../../src/server/g2b/repository/interests");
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
    // 업무 원본과 연계 데이터가 사용할 기준 공고를 준비한다.
    const collectedAt = "2026-01-02T00:00:00Z";
    const notice = { number: "STORAGE-BID", revision: "000", collectedAt, title: "원본 공고",
      payload: { dmItemMap: { bidPbancNo: "STORAGE-BID", bidPbancOrd: "000", prcmBsneSeCd: "01", oderPlanNo: "STORAGE-PLAN" } } };
    // 트랜잭션의 의도적인 롤백과 실제 검증 오류를 구분한다.
    const rollback = new Error("업무 저장 검증 롤백");
    /** 각 저장 진입점이 정상 원본과 조회 데이터를 반영한 뒤 테스트 변경을 롤백한다. */
    await assert.rejects(db.transaction(async () => {
      // 원본 저장 후 같은 키의 오래된 응답은 현재 공고를 덮어쓰지 않는다.
      await store.save(notice);
      await store.save({ ...notice, title: "이전 공고", collectedAt: "2026-01-01T00:00:00Z" });
      assert.deepEqual(await store.findUsableNotice(notice), notice);
      assert.equal((await store.list()).find(({ number }) => number === notice.number).title, notice.title);
      assert.deepEqual(await store.findNoticesForOrderPlan("STORAGE-PLAN"), [{ number: notice.number, revision: notice.revision }]);
      // 공고 화면의 검색과 모의공고 제외 조건을 실제 목록 진입점으로 확인한다.
      const { parseNoticeListQuery } = require("../../../src/entities/notice/model/notice-list-query");
      const notices = store.collectionAttempts.noticeList;
      const publicScope = { excludeMockNotices: true };
      const noticePage = await notices.page(parseNoticeListQuery({ field: "title", q: "원본" },
        await notices.regions(publicScope), await notices.businesses(publicScope)), publicScope);
      assert.equal(noticePage.rows[0]?.number, notice.number);

      // 발주계획 첨부는 일치하는 수집 시각에 한 번만 반영하고 원본 payload를 보존한다.
      const plan = { number: "STORAGE-PLAN", collectedAt, payload: { dlOderPlanM: { bizNm: "발주계획", itemNm: "원본\0품명" } } };
      const attachments = { dlUntyAtchFileL: [] };
      await store.saveOrderPlan(plan);
      await store.saveOrderPlanAttachments(plan.number, collectedAt, attachments);
      await store.saveOrderPlanAttachments(plan.number, collectedAt, { dlUntyAtchFileL: [{ atchFileSqno: 1 }] });
      assert.deepEqual(await store.findOrderPlan(plan.number), { ...plan, attachments });
      // 발주계획의 사업명 검색은 첨부가 추가된 원본과 같은 목록 키를 반환한다.
      const { parseOrderPlanListQuery } = require("../../../src/entities/order-plan/model/order-plan-list-query");
      const plans = store.collectionAttempts.orderPlanList;
      const planPage = await plans.page(parseOrderPlanListQuery({ field: "title", q: "발주" }, await plans.businesses()));
      assert.equal(planPage.rows[0]?.number, plan.number);

      // 각 업무의 키와 원본 형식을 그대로 저장하고 상세 진입점에서 복원한다.
      const spec = { number: "STORAGE-SPEC", collectedAt, payload: { dlBfSpecM: {
        bfSpecNm: "사전규격", prcmBsneSeCd: "01", alotBgtPrspAmt: 500, specRlsDt: "2026/01/02 10:00",
      } } };
      const contract = { number: "STORAGE-CONTRACT", revision: "00", collectedAt, detail: {
        ctrtNm: "계약", prcmBsneSeCd: "05", dmstUntyGrpNm: "테스트기관", frstCtrtDt: "20260102",
      } };
      const request = { number: "STORAGE-REQUEST", revision: "000", collectedAt,
        detail: { bizNm: "계약 요청", prcmBsneAreaCd: "조070001", prcmBsneAreaNm: "물품" },
        items: [{ dtlsPrnm: "테스트 물품" }] };
      const opening = { number: notice.number, revision: notice.revision, openingRevision: "001", collectedAt, results: [] };
      await store.savePriorSpec(spec);
      await store.saveContract(contract);
      await store.saveContractRequest(request);
      await store.saveOpeningResult(opening);
      assert.deepEqual(await store.findPriorSpec(spec.number), spec);
      assert.deepEqual(await store.findContract(contract), contract);
      // 계약 목록은 화면과 같은 URL 파서로 제목 검색, 날짜 범위와 깊은 페이지 보정을 실행한다.
      const { parseContractListQuery } = require("../../../src/entities/contract/model/contract-list-query");
      const contractList = store.collectionAttempts.contractList;
      const options = await contractList.businesses();
      const titlePage = await contractList.page(parseContractListQuery({ q: "계약", field: "title", business: "05" }, options));
      assert.equal(titlePage.rows[0]?.number, contract.number);
      assert.equal(titlePage.rows[0]?.title, contract.detail.ctrtNm);
      const deepPage = await contractList.page(parseContractListQuery({ page: "65", sort: "date-asc" }, options));
      assert.equal(deepPage.page, 1);
      assert.equal(deepPage.rows[0]?.number, contract.number);
      const rangePage = await contractList.page(parseContractListQuery({ page: "65", sort: "date-asc",
        dateFrom: "2026-01-01", dateTo: "2026-01-03" }, options));
      assert.equal(rangePage.rows[0]?.number, contract.number);
      assert.deepEqual(await store.findContractRequest(request), request);
      // 계약요청은 여러 품목 중 일치하는 요청을 한 행으로 반환한다.
      const { parseContractRequestListQuery } = require("../../../src/entities/contract-request/model/contract-request-list-query");
      const requests = store.collectionAttempts.contractRequestList;
      const requestPage = await requests.page(parseContractRequestListQuery({ field: "item", q: "물품" }, await requests.businesses()));
      assert.deepEqual(requestPage.rows.map(({ number }) => number), [request.number]);
      // JSON NUL과 문자 그대로의 이스케이프를 원본에 남기고 검색에서 양쪽 품명을 이어 붙이지 않는다.
      const nulRequest = { ...request, number: "STORAGE-NUL", items: [{ dtlsPrnm: "앞쪽\0\0뒤쪽\\u0000" }] };
      await store.saveContractRequest(nulRequest);
      assert.deepEqual(await store.findContractRequest(nulRequest), nulRequest);
      const searchRequest = (q) => requests.page(parseContractRequestListQuery({ field: "item", q }, []));
      assert.equal((await searchRequest("앞쪽뒤쪽")).rows.length, 0);
      assert.deepEqual((await searchRequest("뒤쪽")).rows.map(({ number }) => number), [nulRequest.number]);
      assert.deepEqual(await store.findOpeningResult(opening), opening);
      assert.deepEqual(await store.listOpeningResults(notice), [opening]);
      // 사전규격의 예산 경계와 개찰결과의 연결 공고 제목을 화면 조회 경로로 확인한다.
      const { parsePriorSpecListQuery } = require("../../../src/entities/prior-spec/model/prior-spec-list-query");
      const specs = store.collectionAttempts.priorSpecList;
      const specOptions = await specs.businesses();
      assert.equal((await specs.page(parsePriorSpecListQuery({ budgetFrom: "500", budgetTo: "500" }, specOptions))).rows[0]?.number, spec.number);
      assert.equal((await specs.page(parsePriorSpecListQuery({ budgetFrom: "501" }, specOptions))).rows.length, 0);
      const { parseOpeningResultListQuery } = require("../../../src/entities/opening-result/model/opening-result-list-query");
      const openings = store.collectionAttempts.openingResultList;
      const openingPage = await openings.page(parseOpeningResultListQuery({ field: "title", q: notice.title }, await openings.businesses()));
      assert.equal(openingPage.rows[0]?.openingRevision, opening.openingRevision);
      assert.equal(openingPage.rows[0]?.title, notice.title);
      assert.ok(Object.values(await store.getCollectionCounts()).every((count) => Number.isInteger(count) && count >= 1));
      // 여섯 업무 카드가 목록 투영의 수집 건수를 정수로 읽는지 확인한다.
      for (const section of ["notices", "order-plans", "prior-specs", "opening-results", "contracts", "contract-requests"]) {
        const counts = await store.collectionAttempts.counts(section);
        assert.ok(counts.collected >= 1, section);
        assert.equal(counts.total, counts.collected + counts.uncollected, section);
      }

      // 저장 직전 남긴 실패 이력은 같은 업무 키로 다시 수집할 수 있다.
      const target = { section: "notices", number: notice.number, revision: notice.revision };
      const attempt = await store.collectionAttempts.start(target);
      const noticeKey = { number: notice.number, revision: notice.revision, openingRevision: "" };
      assert.equal((await store.collectionDeletion.snapshot("notices", noticeKey)).blocked, true);
      await store.collectionAttempts.finish(attempt, "failed", "테스트 실패");
      assert.deepEqual(await store.collectionAttempts.retryTarget(attempt), target);
      assert.equal((await store.collectionAttempts.latestNoticeFailure(notice.number, notice.revision)).error, "테스트 실패");

      // 관심 항목을 추가할 테스트 사용자를 등록한다.
      await db.execute("INSERT INTO auth_users (id, email, nickname) VALUES ('storage-test-user', 'storage@example.test', '테스트')");
      // 공고가 삭제되면 연결된 사용자 관심 항목과 실패 이력도 같이 정리된다.
      const interests = openInterests(db);
      const interestKey = { type: "notices", number: notice.number, revision: notice.revision };
      assert.equal(await interests.add("storage-test-user", interestKey), true);
      assert.equal(await interests.has("storage-test-user", interestKey), true);
      assert.equal((await interests.list("storage-test-user", "notices", 1)).items[0].title, notice.title);
      const deletion = await store.collectionDeletion.snapshot("notices", noticeKey);
      assert.equal(deletion.blocked, false);
      assert.equal((await store.collectionDeletion.remove("notices", [deletion.target])).ok, true);
      assert.equal(await interests.has("storage-test-user", interestKey), false);
      assert.equal(await store.collectionAttempts.retryTarget(attempt), "missing");
      // 차수가 없는 발주계획도 PostgreSQL의 조인 조건으로 관련 시도를 찾아 삭제한다.
      const planAttempt = await store.collectionAttempts.start({ section: "order-plans", number: plan.number });
      await store.collectionAttempts.finish(planAttempt, "failed");
      const planDeletion = await store.collectionDeletion.snapshot("order-plans", { number: plan.number, revision: "", openingRevision: "" });
      assert.equal((await store.collectionDeletion.remove("order-plans", [planDeletion.target])).ok, true);
      assert.equal(await store.findOrderPlan(plan.number), null);
      // 저장과 삭제가 검증된 테스트 트랜잭션을 롤백한다.
      throw rollback;
    }), (error) => {
      // SQL 및 단언 오류의 원인을 그대로 출력한다.
      if (error !== rollback) throw error;
      return true;
    });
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

// 프로젝트와 동일한 방식으로 모델과 UI를 불러온다.
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createElement } = require("react");
const { key, success, session, mockFetch } = require("../../helpers/g2b-test-fixtures.cjs");
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
const { openingResultRequest } = require("../../../src/entities/opening-result/model/opening-result-api");
const { getOpeningResultDisplay } = require("../../../src/entities/opening-result/model/opening-result-display");
const { PaginatedOpeningResultTable } = require("../../../src/entities/opening-result/ui/PaginatedOpeningResultTable");
const { collectOpeningPages } = require("../../../src/features/collect-g2b/api/opening-result-pages");

// 7개 타입에서 동일한 공고에 속한 개찰차수와 분류를 사용한다.
const target = { ...key, openingRevision: "001" };
const classification = "1";
const cases = [
  ["selectOnbsRsltRbid", "01", "재입찰", "reBidInfo"],
  ["selectOnbsRsltSbidGods", "01", "개찰완료", "successBidInfo"],
  ["selectOnbsRsltSbidSrvc", "05", "개찰완료", "successBidInfo"],
  ["selectOnbsRsltSbidFrcp", "02", "개찰완료", "successBidInfo"],
  ["selectOnbsRsltSbidCstn", "07", "개찰완료", "successBidInfo"],
  ["selectOnbsRsltSbidLase", "10", "개찰완료", "successBidInfo"],
  ["selectOnbsRsltSbidRsrv", "12", "개찰완료", "successBidInfo"],
];

/**
 * 첫 페이지 10행과 마지막 페이지 2행을 API별 응답으로 만든다.
 * @param query 저장 식별자와 외부 조회에 사용할 수 있는 연계기관 식별자.
 * @param field 해당 API의 목록 배열 이름.
 * @param page 응답할 페이지 번호.
 * @returns 개찰 응답의 result 객체.
 */
function resultPage(query, field, page) {
  // 개찰완료 공고 맵에는 개찰차수와 분류번호가 없는 응답을 재현한다.
  const source = query.linkedSource ?? query;
  const bidInfo = { bidPbancNo: source.number, bidPbancOrd: Number(source.revision) };
  const bidPrgrs = { ...bidInfo, bidPrgrsOrd: 1, bidClsfNo: 1 };
  const rows = [];
  // 재입찰 이력은 다른 개찰차수 값을 포함할 수 있는 형태로 구성한다.
  for (let index = 0; index < (page === 1 ? 10 : 2); index++) {
    const rowNum = (page - 1) * 10 + index + 1;
    rows.push({
      ...bidPrgrs, bidPrgrsOrd: field === "reBidInfo" ? rowNum : 1,
      rowNum, totCnt: 12, currentPage: page, nextRowYn: page === 1 ? "Y" : "N",
      enpsNm: `업체-${rowNum}`, bidPbancNm: `공고-${rowNum}`, hiddenInternal: "비공개",
    });
  }
  // 각 업무의 필수 상세 맵과 배열 이름을 그대로 유지한다.
  return { ...(field === "reBidInfo" ? { bidPrgrs } : { bidInfo, etcData: {} }), [field]: rows };
}

/** 7개의 API가 같은 제출 방식으로 2페이지부터 요청하고 이미 검증한 첫 페이지를 재사용하는지 확인한다. */
test("공통 개찰 7종은 필드와 제출을 유지하며 전체 목록을 수집한다", async function verifySevenEndpoints() {
  for (const [endpoint, businessCode, status, field] of cases) {
    // 외자의 경우 저장 번호와 다른 자체번호로 실제 조회하는 경로도 검증한다.
    const query = { ...target, classification, status, businessCode,
      ...(businessCode === "02" ? { linkedSource: { number: "기관-2026/공고", revision: "00" } } : {}) };
    const initial = resultPage(query, field, 1);
    const requests = [];
    /**
     * 후속 번호형 제출을 검사하고 마지막 페이지를 응답한다.
     * @param url 호출한 API 주소.
     * @param options 본문과 헤더.
     * @returns 검증용 두 번째 페이지.
     */
    async function request(url, options) {
      const input = JSON.parse(options.body).dlSrchOnbsRsltBidInM;
      const source = query.linkedSource ?? target;
      requests.push(input.currentPage);
      assert.equal(url.pathname, `/pb/pbo/pboc/OnbsRslt/${endpoint}.do`);
      assert.equal(new Headers(options.headers).get("menu-info"), "common-menu");
      assert.ok(new Headers(options.headers).get("submissionid").endsWith(endpoint));
      assert.deepEqual([input.bidPbancNo, input.bidPbancOrd, input.recordCountPerPage], [source.number, source.revision, "10"]);
      return success({ result: resultPage(query, field, 2) });
    }
    // 최초 요청은 기존 1페이지를 사용하고 0건은 추가로 조회하지 않는다.
    assert.equal(openingResultRequest(target, query).input.dlSrchOnbsRsltBidInM.currentPage, 1);
    const empty = { ...initial, [field]: [] };
    assert.equal(await collectOpeningPages(empty, target, query, endpoint, request, "common-menu"), empty);
    // 필수 상세 맵을 유지하면서 업체 순서를 원본대로 병합한다.
    const merged = await collectOpeningPages(initial, target, query, endpoint, request, "common-menu");
    assert.deepEqual(requests, [2]);
    assert.equal(initial[field].length, 10);
    assert.equal(merged[field].length, 12);
    assert.equal(merged[field][11].rowNum, 12);
    assert.equal(merged[field === "reBidInfo" ? "bidPrgrs" : "bidInfo"], initial[field === "reBidInfo" ? "bidPrgrs" : "bidInfo"]);
    // 페이지 목록에는 표시 열만 포함하고 기존 섹션명과 전체 건수를 적용한다.
    const model = getOpeningResultDisplay(query, merged, () => undefined);
    const section = model.sections.at(-1);
    assert.equal(section.title, field === "reBidInfo" ? "개찰결과" : "목록");
    assert.equal(section.totalCount, 12);
    assert.ok(section.table.rows.every((row) => !Object.hasOwn(row, "hiddenInternal")));
    // 동일 공통 테이블이 최초 화면에서 10행과 페이지 이동을 제공한다.
    const markup = await renderMarkup(createElement(PaginatedOpeningResultTable, section));
    assert.equal((markup.match(/<tbody>[\s\S]*<\/tbody>/)?.[0].match(/<tr\b/g) ?? []).length, 10);
    assert.match(markup, /전체 12건/);
    assert.match(markup, /aria-label="2 페이지"/);
  }
});

// 운영과 다른 루프백 PostgreSQL에만 격리 DB를 생성한다.
const postgresUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 후속 오류와 점검은 이전 결과를 유지하고, 미완료 저장 자료는 정상 수집에서 갱신한다. */
test("공통 목록을 전부 수집한 분류만 PostgreSQL에 반영한다", { skip: !postgresUrl }, async function verifySavedPages(t) {
  // 기존 마이그레이션으로 분리된 테스트 DB와 하나의 물품 분류를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, postgresUrl);
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  const { getG2bRepository, closeG2bDatabase } = require("../../../src/server/g2b/repository");
  const { collectOpeningResult } = require("../../../src/features/collect-g2b/api/opening-results");
  const { maintenancePage } = require("../../helpers/g2b-test-fixtures.cjs");
  const query = { ...target, classification, businessCode: "01", status: "개찰완료" };
  const repository = getG2bRepository();
  let outcome = "complete";
  const calls = [];
  /**
   * 첫 상세와 목록 및 부가 조회를 같은 세션에서 모의한다.
   * @param path 나라장터 API 경로.
   * @param options 제출한 요청.
   * @returns 지정한 성공·누락·점검 시나리오의 응답.
   */
  mockFetch(t, function respond(path, options) {
    if (path === "/") return session();
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    if (path.endsWith("/selectRsvePrceInfo.do")) {
      return success({ pbancInfo: JSON.parse(options.body).dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    assert.match(path, /selectOnbsRsltSbidGods\.do$/);
    const { currentPage } = JSON.parse(options.body).dlSrchOnbsRsltBidInM;
    calls.push(currentPage);
    // 첫 페이지 성공 후 실패하는 경우를 따로 만든다.
    if (currentPage === 2 && outcome === "maintenance") return maintenancePage();
    const result = resultPage(query, "successBidInfo", currentPage);
    if (currentPage === 2 && outcome === "missing") result.successBidInfo = [];
    return success({ result });
  });
  try {
    // 전체 결과가 저장되어도 후속 오류 또는 점검에서는 이전 결과를 보존한다.
    await collectOpeningResult(target, [query]);
    assert.deepEqual(calls, [1, 2]);
    const saved = await repository.findOpeningResult(target);
    assert.equal(saved.results[0].detail.successBidInfo.length, 12);
    for (const failure of ["missing", "maintenance"]) {
      outcome = failure;
      await assert.rejects(collectOpeningResult(target, [query], true));
      assert.deepEqual((await repository.findOpeningResult(target)).results, saved.results);
    }
    // 기존 첫 페이지만 있는 자료는 일반 수집에서 다시 읽어 전체로 교체한다.
    const entry = saved.results[0];
    await repository.saveOpeningResult({
      ...saved, collectedAt: new Date().toISOString(),
      results: [{ ...entry, detail: { ...entry.detail, successBidInfo: entry.detail.successBidInfo.slice(0, 10) } }],
    });
    outcome = "complete";
    await collectOpeningResult(target, [query]);
    assert.deepEqual(calls, [1, 2, 1, 2, 1, 2, 1, 2]);
    assert.equal((await repository.findOpeningResult(target)).results[0].detail.successBidInfo.length, 12);
  } finally {
    // 격리 DB 풀을 닫고 호출 환경을 복원한다.
    await closeG2bDatabase();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

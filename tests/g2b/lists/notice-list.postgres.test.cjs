// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase, migratePostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 실제 저장 경로가 공고 목록과 개찰 연결에 쓰는 파생값을 생성한다.
const { noticeQueryData } = require("../../../src/server/g2b/repository/query-data");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 전용 리스 응답만 저장했을 때 업무 선택지, 공개 범위, 목록과 집계가 일치하는지 확인한다.
 * @param t 격리 PostgreSQL 데이터베이스를 정리하는 테스트 컨텍스트.
 * @returns 선택지와 업무별 조회 결과를 모두 확인하면 완료된다.
 */
test("PostgreSQL 입찰공고 목록의 리스 업무 필터는 전용 상세 원본을 사용한다", { skip: !testUrl }, async function verifyLeaseFilters(t) {
  // 마이그레이션을 적용한 PostgreSQL에서 현재 목록 저장소를 연다.
  const { Pool } = require("pg");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const { parseNoticeListQuery } = require("../../../src/entities/notice/model/notice-list-query");
  const pool = new Pool({ connectionString: await createPostgresTestDatabase(t, testUrl) });
  const list = openNoticeList(new G2bDatabase(new PostgresDatabase(pool)));
  // 기존 투영 트리거로 리스 3종을 반영하고 일반용역 리스 하나는 모의공고로 둔다.
  try {
    for (const code of ["10", "11", "14"]) {
      // 리스 전용 응답에 일반 공고 맵과 별도의 업무명은 제공되지 않는다.
      const payload = { dlBidPbancM: { prcmBsneSeCd: code, pbancKndNm: code === "14" ? "모의공고" : "실공고" } };
      // 원본과 앱이 실제 저장하는 파생값을 저장해 목록 트리거를 동작시킨다.
      await pool.query("INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES ($1, '000', '2026-01-03', $2, $3)",
        [`R26BK000000${code}`, JSON.stringify({ payload }), noticeQueryData({ payload }, true)]);
    }
    // 관리자에게 세 업무를 제공하고 공개 목록에는 실제 공고의 업무만 제공한다.
    const publicOptions = { publicView: true, excludeMockNotices: true };
    const choices = await list.businesses(publicOptions);
    assert.deepEqual((await list.businesses()).map(({ value }) => value), ["10", "11", "14"]);
    assert.deepEqual(choices.map(({ value }) => value), ["10", "11"]);
    // 기존 URL 필터의 코드와 목록·집계에 적용된 업무 코드가 일치하는지 검사한다.
    const page = await list.page(parseNoticeListQuery({ business: ["11"] }, [], choices), publicOptions);
    assert.deepEqual(page.rows.map(({ number }) => number), ["R26BK00000011"]);
    assert.equal(page.counts.total, 1);
  } finally {
    // 테스트가 완료되면 풀을 닫아 격리 데이터베이스를 정리할 수 있게 한다.
    await pool.end();
  }
});

/** 유형별 원본 경로에서 금액과 통화를 읽고 수량·빈값·숫자 문자열을 처리하는지 확인한다. */
test("공고 유형별 원본 금액과 통화를 목록용 값으로 저장한다", function verifyNoticeAmounts() {
  // 각 응답에 경쟁하는 금액 필드를 넣어 유형별로 올바른 원본을 선택하는지 확인한다.
  const cases = [
    [{ dmItemMap: { prcmBsneSeCd: "07", prspAmt: " 3002593800 ", alotBgtAmt: 1 } }, 3002593800, "KRW"],
    [{ dmItemMap: { prcmBsneSeCd: "01", alotBgtAmt: 0, prspAmt: 1 } }, 0, "KRW"],
    [{ dmItemMap: { prcmBsneSeCd: "09", alotBgtAmt: "15.75" } }, 15.75, "KRW"],
    [{ dmItemMap: { prcmBsneSeCd: "05", alotBgtAmt: " " } }, null, "KRW"],
    [{ dlUntyBidPbancM: { bgtAmt: 70, alotBgtAmt: 1 } }, 70, "KRW"],
    [{ dlUntyBidPbancM: { prcmBsneSeCd: "07", bgtAmt: 80, prspAmt: 1 } }, 80, "KRW"],
    [{ dmItemMap: { prcmBsneSeCd: "07", prspAmt: 1 }, result: { bidPbancMap: { alotBgtAmt: "0", crnyCd: "EUR" } } }, 0, "EUR"],
    [{ dlBidPbancM: { alotBgtAmt: 1 }, dlBidPbancItemL: [{ alotAmt: "249335", crnyCd: "USD", qty: 3 }] }, 249335, "USD"],
    [{ dlBidPbancM: {}, dlBidPbancItemL: [{ crnyCd: "USD" }] }, null, "USD"],
    [{ dlBidPbancM: {}, dlBidPbancItemL: [{ alotAmt: 10, crnyCd: "USD" }, { alotAmt: 20, crnyCd: "EUR" }] }, null, "KRW"],
  ];
  // 원본을 실제 공고 저장 경로에 넘겨 목록용 JSON의 금액·통화를 확인한다.
  for (const [payload, budget, currency] of cases) {
    // 저장소가 목록을 만들 때 읽는 fields에서 결과를 검증한다.
    const { fields } = JSON.parse(noticeQueryData({ payload }, true));
    assert.equal(fields.budget, budget);
    assert.equal(fields.currency, currency);
  }
});

/** 통화 선택이 금액 조건과 독립적으로 목록과 집계에 적용되는지 검증한다. */
test("PostgreSQL 공고 목록은 선택한 통화를 목록과 집계에 독립적으로 적용한다", { skip: !testUrl }, async function verifyNoticeCurrencyFilter(t) {
  // 실제 프로젝트 마이그레이션과 목록 저장소를 사용하는 격리 DB를 준비한다.
  const { Pool } = require("pg");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const { parseNoticeListQuery, noticeListHref } = require("../../../src/entities/notice/model/notice-list-query");
  const { COLLECTION_LIST_PAGE_SIZE: pageSize } = require("../../../src/shared/config/collection-list");
  const pool = new Pool({ connectionString: await createPostgresTestDatabase(t, testUrl) });
  const list = openNoticeList(new G2bDatabase(new PostgresDatabase(pool)));
  // 공개 목록은 저장 공고 중 모의공고를 제외해 선택지와 금액 결과를 조회한다.
  const publicOptions = { publicView: true, excludeMockNotices: true };
  try {
    // 통화가 없는 이전 공고, 모의공고와 두 페이지에 걸친 외화 공고를 같은 날짜에 저장한다.
    const fixtures = [
      ["LEGACY", 0, undefined], ["WON", 50, "KRW"], ["MOCK", 1, "JPY"], ["USD-NULL", null, "USD"],
      ...Array.from({ length: pageSize }, (_, index) => ["USD-" + index, index, "USD"]),
    ];
    // 기존 저장 트리거로 표시·조회용 목록이 갱신되도록 원본 테이블에 삽입한다.
    for (const [number, budget, currency] of fixtures) {
      // 통화 미저장 상태와 모의공고를 포함한 파생 조회값을 생성한다.
      const payload = { dmItemMap: { pbancKndNm: number === "MOCK" ? "모의공고" : "등록공고", alotBgtAmt: budget, crnyCd: currency } };
      const lookup = JSON.parse(noticeQueryData({ payload }, true));
      if (!currency) delete lookup.fields.currency;
      await pool.query("INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES ($1, '000', '2026-01-03', $2, $3)",
        [number, JSON.stringify({ payload }), JSON.stringify(lookup)]);
    }
    // 저장된 통화만 선택지에 포함하고 모의공고에서만 쓰는 JPY는 공개 범위에서 제외한다.
    const currencies = await list.currencies(publicOptions);
    assert.deepEqual(currencies, ["KRW", "USD"]);
    assert.deepEqual(await list.currencies(), ["KRW", "JPY", "USD"]);
    /**
     * 화면과 같은 URL 검증을 거쳐 공개 목록 결과를 조회한다.
     * @param params 페이지와 금액·통화 조건을 담은 URL 매개변수.
     * @returns 공개 범위로 조회한 상태별 건수와 현재 페이지.
     * @throws 목록에서 조회 또는 집계에 실패한 경우.
     */
    function page(params) {
      // 동일한 통화 선택지로 URL을 해석한 뒤 저장소에 전달한다.
      return list.page(parseNoticeListQuery(params, [], [], currencies), publicOptions);
    }
    // 첫 진입에는 전 통화를 표시하고, 통화 없는 직접 URL의 금액 조건도 무시한다.
    const initial = await page({});
    assert.equal(initial.counts.total, pageSize + 3);
    assert.deepEqual(await page({ budgetTo: "0", sort: "budget-desc" }), initial);
    // 금액 조건 없이도 통화를 적용하고 총건수와 페이지의 공고가 같은 범위인지 확인한다.
    const usdOnly = await page({ currency: "USD" });
    assert.deepEqual(usdOnly.counts, { total: pageSize + 1, collected: pageSize + 1, uncollected: 0 });
    assert.ok(usdOnly.rows.every(({ number }) => number.startsWith("USD-")));
    const krwOnly = await page({ currency: "KRW" });
    assert.deepEqual(krwOnly.counts, { total: 2, collected: 2, uncollected: 0 });
    assert.deepEqual(krwOnly.rows.map(({ number }) => number).sort(), ["LEGACY", "WON"]);
    // 범위의 0 경계는 활성 조건이며 같은 통화의 0 금액만 조회한다.
    const exact = await page({ currency: "USD", budgetFrom: "0", budgetTo: "0" });
    assert.equal(exact.counts.total, 1);
    assert.deepEqual(exact.rows.map(({ number }) => number), ["USD-0"]);
    // 명시적 원화에는 이전 통화 미저장 행을 포함하고 숫자 기준으로 정렬한다.
    assert.deepEqual((await page({ currency: "KRW", sort: "budget-desc" })).rows.map(({ number }) => number),
      ["WON", "LEGACY"]);
    // 외화를 정렬하면 첫 행은 숫자 순서로 결정되며 빈 금액은 두 방향 모두 마지막 페이지에 남는다.
    for (const [sort, first] of [["budget-asc", 0], ["budget-desc", pageSize - 1]]) {
      const sorted = await page({ currency: "USD", sort });
      assert.equal(sorted.rows[0].sortValue, first);
      assert.equal(sorted.totalPages, 2);
      const next = await page({ currency: "USD", sort, page: "2" });
      assert.equal(next.counts.total, pageSize + 1);
      assert.deepEqual(next.rows.map(({ number, sortValue }) => [number, sortValue]), [["USD-NULL", null]]);
    }
    // URL에 외화·원화 선택을 보존하며 선택지에 없는 통화는 전체 조회로 돌아간다.
    const query = parseNoticeListQuery({ currency: "USD", sort: "budget-desc", page: "2" }, [], [], currencies);
    assert.equal(noticeListHref("/notices", query), "/notices?currency=USD&sort=budget-desc&page=2");
    assert.equal(noticeListHref("/notices", parseNoticeListQuery({ currency: "KRW" }, [], [], currencies)), "/notices?currency=KRW");
    assert.deepEqual(await page({ currency: "JPY", sort: "budget-asc" }), initial);
  } finally {
    // 테스트 완료 또는 실패 시 격리 DB 연결을 닫는다.
    await pool.end();
  }
});

/** 통화 전환과 필터 초기화에 사용하는 URL 조건 변경을 검증한다. */
test("공고 통화를 변경하면 금액 범위를 다시 사용하지 않는다", function verifyNoticeCurrencyTransitions() {
  // 공고 화면이 사용하는 실제 URL 파서, 전환 함수와 링크 생성기를 준비한다.
  const { parseNoticeListQuery, changeNoticeListCurrency, noticeListHref } = require("../../../src/entities/notice/model/notice-list-query");
  const currencies = ["KRW", "USD"];
  // 원화와 외화 양쪽에서 금액순·금액 범위와 일반 날짜 필터를 함께 적용한다.
  for (const [from, to] of [["KRW", "USD"], ["USD", "KRW"]]) {
    const query = parseNoticeListQuery({ currency: from, sort: "budget-asc", q: "공고", budgetFrom: "0", budgetTo: "100",
      page: "2", postedFrom: "2026-01-01" }, [], [], currencies);
    // 개별 통화 사이에서는 금액 경계만 삭제하고 정렬·검색·날짜 조건을 보존한다.
    const switched = changeNoticeListCurrency(query, to);
    assert.deepEqual(switched.filters, { currency: [to], posted: { from: "2026-01-01" } });
    assert.equal(switched.sort, "budget-asc");
    assert.equal(switched.page, 1);
    assert.deepEqual(switched.search, query.search);
    assert.equal(changeNoticeListCurrency(switched, from).filters.budget, undefined);
    // 모든 통화로 변경하면 금액순도 최신순으로 복귀한다.
    assert.deepEqual(changeNoticeListCurrency(query), { ...query, page: 1, sort: "posted-desc",
      filters: { posted: { from: "2026-01-01" } } });
    // 전체 통화에서 금액순을 지정한 URL을 직접 만들어도 유효한 검색 조건만 기록한다.
    assert.equal(noticeListHref("/notices", { ...query, filters: { budget: { from: 0 } }, page: 1 }), "/notices?q=%EA%B3%B5%EA%B3%A0");
    // 필터 초기화에서는 검색 및 비금액 정렬을 유지한다.
    assert.deepEqual(changeNoticeListCurrency({ ...query, sort: "title-asc", filters: {} }),
      { ...query, sort: "title-asc", filters: {}, page: 1 });
  }
});

// 신규 저장과 마이그레이션에서 비교할 원본 코드와 기존·변경 조회값이다.
const businessCases = [
  { code: "21", label: "", before: null, after: "21" },
  { code: 22, label: "원본 용역명", before: "원본 용역명", after: "22" },
  { code: " 24 ", label: "공사", before: "07", after: "24" },
  { code: "23", label: "민간기술용역", before: "민간기술용역", after: "민간기술용역" },
  { code: "01", label: "", before: "01", after: "01" },
];

/**
 * 조회값 비교에 사용할 저장 공고를 준비한다.
 * @param number 이전·신규 공고를 구별하는 번호.
 * @param business 원본 업무구분 코드와 명칭을 제공하는 비교 사례.
 * @returns 저장 경로에 전달할 공고 원본.
 */
function businessNotice(number, business) {
  // 제목과 등록 시각을 고정하고 상세 데이터 맵에는 사례별 원본을 넣는다.
  return {
    number, revision: "000", title: "업무구분 검증 공고", collectedAt: "2026-01-03",
    payload: { dmItemMap: { prcmBsneSeCd: business.code, prcmBsneSeNm: business.label } },
  };
}

/** 신규 공고의 목록 조회값과 개찰 연결 값이 각 목적에 맞게 저장되는지 확인한다. */
test("공고 목록의 신규 민간 업무 조회값은 원본 코드로 저장한다", function verifyNewBusinessValues() {
  // 모든 사례에서 실제 저장 함수의 목록 조회값을 확인한다.
  for (const business of businessCases) {
    // 목록 값과 별도로 저장되는 개찰 연결 정보도 함께 읽는다.
    const lookup = JSON.parse(noticeQueryData(businessNotice("NEW", business), true));
    // 세 민간 업무는 원본 코드, 기타 업무는 기존 조회값을 사용한다.
    assert.equal(lookup.fields.business, business.after);
    // 개찰 연결 업무는 필터 변경 전의 해석을 유지한다.
    assert.equal(lookup.linkedBusiness?.[0]?.code ?? lookup.linkedBusiness?.[0]?.label ?? null, business.before);
  }
});

/** 저장된 공고의 이전 조회값을 갱신하고 기존 목록 트리거가 반영하는지 확인한다. */
test("PostgreSQL 기존·신규 공고의 민간 업무 조회값이 일치한다", { skip: !testUrl }, async function verifyBusinessBackfill(t) {
  // 실제 마이그레이션과 목록 트리거를 사용하도록 격리 DB와 연결을 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: localUrl });
  // 마이그레이션 결과를 실제 공고 목록 필터로도 확인할 저장소를 준비한다.
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const list = openNoticeList(new G2bDatabase(new PostgresDatabase(pool)));
  try {
    // 빈 DB에서 실행한 데이터 보정 버전을 해제해 이전 조회값을 저장한 뒤 CLI로 재적용한다.
    await pool.query("DELETE FROM g2b_schema_migrations WHERE version = 17");
    // 이전·신규 저장값을 각각 삽입해 같은 마이그레이션 결과로 수렴하는지 검사한다.
    for (const [index, business] of businessCases.entries()) {
      // 구버전과 신버전에서 계산한 업무구분을 같은 원본 조건에 적용한다.
      for (const version of ["OLD", "NEW"]) {
        // 구버전 행에만 보정 전의 업무구분 조회값을 기록한다.
        const notice = businessNotice(version + index, business);
        const lookup = JSON.parse(noticeQueryData(notice, true));
        if (version === "OLD") {
          // 기존 저장 파생값을 재현한다.
          lookup.fields.business = business.before;
        }
        // 원본 보존 여부를 비교할 수 있도록 저장된 원본과 조회값을 함께 삽입한다.
        await pool.query("INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES ($1, $2, $3, $4, $5)",
          [notice.number, notice.revision, notice.collectedAt, JSON.stringify(notice), JSON.stringify(lookup)]);
      }
    }
    // 실제 CLI를 실행해 대상 공고를 보정하고 재실행해도 결과가 유지되는지 확인한다.
    migratePostgresTestDatabase(localUrl);
    migratePostgresTestDatabase(localUrl);
    // 원본과 저장 조회값, 트리거가 만든 목록 조회값을 같은 공고 키로 읽는다.
    const { rows } = await pool.query(`SELECT n.number, n.data, n.query_data::jsonb AS lookup,
      l.fields::jsonb ->> 'business' AS projected
      FROM notices n JOIN g2b_notice_list l USING (number, revision) ORDER BY n.number`);
    // 두 버전의 모든 공고가 목록에 존재하고 업무구분 외 저장 정보가 유지되는지 확인한다.
    assert.equal(rows.length, businessCases.length * 2);
    for (const row of rows) {
      // 공고 번호의 마지막 숫자로 이전·신규 행의 공통 비교 사례를 찾는다.
      const business = businessCases[Number(row.number.slice(-1))];
      const notice = businessNotice(row.number, business);
      // 저장 조회값 전체와 원본, 실제 목록에 복제된 업무구분을 각각 비교한다.
      assert.deepEqual(row.lookup, JSON.parse(noticeQueryData(notice, true)));
      assert.equal(row.data, JSON.stringify(notice));
      assert.equal(row.projected, business.after);
    }
    // 민간 세 코드를 개별 조회하면 같은 코드의 이전·신규 공고만 반환되어야 한다.
    for (const [index, business] of businessCases.slice(0, 3).entries()) {
      // 실제 목록 검색 조건과 건수 집계를 함께 실행한다.
      const page = await list.page({
        search: { field: "title", query: "" }, filters: { business: [business.after] },
        status: "collected", sort: "posted-desc", page: 1,
      });
      // 조회 대상이 일치하는지 공고 번호와 총건수로 확인한다.
      assert.deepEqual(page.rows.map(({ number }) => number).sort(), ["NEW" + index, "OLD" + index]);
      assert.equal(page.counts.total, 2);
    }
  } finally {
    // 검증 결과와 관계없이 격리 연결을 닫는다.
    await pool.end();
  }
});

/** 같은 민간 선택지를 공개·관리자 목록의 공개 범위에 맞게 적용하는지 검증한다. */
test("PostgreSQL 민간 필터는 세 업무를 묶고 다른 업무와 함께 조회한다", { skip: !testUrl }, async function verifyPrivateBusinessFilter(t) {
  // 실제 목록과 URL 처리에 사용하는 모듈 및 격리 DB를 준비한다.
  const { Pool } = require("pg");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const { parseNoticeListQuery, noticeListHref } = require("../../../src/entities/notice/model/notice-list-query");
  const pool = new Pool({ connectionString: await createPostgresTestDatabase(t, testUrl) });
  const list = openNoticeList(new G2bDatabase(new PostgresDatabase(pool)));

  /**
   * 원본과 저장 경로에서 생성한 파생값을 격리 DB에 삽입한다.
   * @param notice 저장할 시험 공고.
   * @throws DB 삽입에 실패하면 오류를 전달한다.
   */
  async function insert(notice) {
    // 기존 트리거로 목록과 선택지 집계가 함께 갱신되도록 원본 테이블에 넣는다.
    await pool.query("INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES ($1, $2, $3, $4, $5)",
      [notice.number, notice.revision, notice.collectedAt, JSON.stringify(notice), noticeQueryData(notice, true)]);
  }

  try {
    // 민간 모의공고만 존재하면 관리자 목록에만 민간 선택지가 표시된다.
    const mock = businessNotice("MOCK", businessCases[0]);
    mock.payload.dmItemMap.pbancKndNm = "모의공고";
    await insert(mock);
    assert.deepEqual(await list.businesses(), [{ value: "private", label: "민간" }]);
    assert.deepEqual(await list.businesses({ excludeMockNotices: true }), []);

    // 민간 세 업무와 별도 업무 23, 일반 물품을 같은 검색어로 등록한다.
    for (const [index, business] of businessCases.entries()) {
      // 번호를 구분하여 일치한 업무를 결과에서 확인한다.
      await insert(businessNotice("NOTICE" + index, business));
    }

    // 두 화면의 공개 범위와 URL 경로에서 같은 필터 동작을 확인한다.
    for (const publicView of [true, false]) {
      // 공개 화면은 모의공고를 제외하고 관리자 화면은 포함한다.
      const options = { publicView, excludeMockNotices: publicView };
      const businesses = await list.businesses(options);
      // 민간은 하나의 선택지로 나오고 일반 업무는 기존 선택지를 유지한다.
      assert.deepEqual(businesses.filter(({ value }) => value === "private"), [{ value: "private", label: "민간" }]);
      assert.ok(businesses.some(({ value }) => value === "01"));
      assert.ok(!businesses.some(({ value }) => ["21", "22", "24", "원본 용역명", "07"].includes(value)));

      // 두 화면의 URL 파서로 민간 단독과 일반 업무를 함께 선택한 조건을 만든다.
      const expected = ["NOTICE0", "NOTICE1", "NOTICE2"];
      for (const business of [["private"], ["private", "01"]]) {
        // URL 조건을 해석하고 기존 검색 및 정렬과 함께 실제 목록을 요청한다.
        const query = parseNoticeListQuery({ business, q: "업무구분", sort: "title-asc" }, [], businesses);
        const page = await list.page(query, options);
        // 조회 코드 23을 제외하고, 요청 범위에 따라 일반 공고와 모의공고를 포함한다.
        const matches = [...(publicView ? [] : ["MOCK"]), ...expected, ...(business.length > 1 ? ["NOTICE4"] : [])];
        assert.deepEqual(page.rows.map(({ number }) => number).sort(), matches);
        assert.equal(page.counts.total, matches.length);

        // 페이지 링크에는 원래 선택값과 검색·정렬을 유지하고 첫 페이지 링크는 페이지 값을 생략한다.
        const path = publicView ? "/" : "/admin/g2b/notices";
        const next = new URL(noticeListHref(path, { ...query, page: 2 }), "https://example.test").searchParams;
        assert.deepEqual(next.getAll("business").sort(), [...business].sort());
        assert.equal(next.get("q"), "업무구분");
        assert.equal(next.get("sort"), "title-asc");
        assert.equal(next.get("page"), "2");
        assert.equal(new URL(noticeListHref(path, query), "https://example.test").searchParams.has("page"), false);
      }
    }
  } finally {
    // 시나리오가 끝나면 임시 DB 연결을 닫는다.
    await pool.end();
  }
});

/** PostgreSQL 목록의 실제 생성 SQL과 공개 응답에서 수집 이력 의존이 제거되는지 확인한다. */
test("PostgreSQL 공고 목록은 공개 조회와 관리자 이력을 분리한다", async () => {
  // 실제 저장소의 페이지 SQL을 생성하고 드라이버에서 최종 문장과 반환 열을 확인한다.
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../../src/server/g2b/repository/notice-list-page");
  const calls = [];
  const db = new G2bDatabase(new PostgresDatabase({
    /** 목록에서 사용한 SQL을 기록하고 공개 및 관리자 응답에 해당하는 행을 반환한다. */
    async query(sql) {
      calls.push(sql);
      const row = { number: "TEST", total: "1", collected: "1", selectedCount: "1" };
      return { rows: [sql.includes("g2b_collection_attempts") ? { ...row, id: "42" } : row] };
    },
  }));
  // 공개 페이지와 관리자 기본·날짜 구간·날짜 범위 페이지에서 각각 이력 연결을 확인한다.
  const options = { where: [], values: [], order: "posted", ascending: false, excludeMockNotices: true, grams: [] };
  const result = await queryNoticePage(db, { status: "collected", page: 1 }, { ...options, publicView: true });
  assert.doesNotMatch(calls.at(-1), /latest_id|g2b_collection_attempts|attempt\.diagnostics/);
  // 공개 목록은 이미 연결된 저장 원본에서 연계기관의 불리언 값만 읽는다.
  assert.match(calls.at(-1), /saved\.data\) #> '\{documents,linkedInstitution\}'\) = 'true'::jsonb/);
  assert.equal(Object.hasOwn(result.rows[0], "id"), false);
  for (const [page, where, values] of [[1, [], []], [10000, [], []], [10000, ["posted >= ?"], ["2026-01-01"]]]) {
    const admin = await queryNoticePage(db, { status: "total", page },
      { ...options, ascending: true, excludeMockNotices: false, where, values });
    assert.doesNotMatch(calls.at(-1), /latest_id/);
    // 관리자 목록과 날짜별 조회도 같은 위치에서 연계기관 값을 읽는다.
    assert.match(calls.at(-1), /AS "linkedInstitution"/);
    assert.match(calls.at(-1), /LEFT JOIN LATERAL[\s\S]+ORDER BY id DESC LIMIT 1/);
    assert.equal(admin.rows[0].id, 42);
  }
});

/** 실제 PostgreSQL에서 연계기관 원본 표시 값이 관리자와 공개 목록에 동일하게 전달되는지 확인한다. */
test("PostgreSQL 공고 목록은 저장 원본의 연계기관 여부를 반환한다", { skip: !testUrl }, async function verifyLinkedInstitution(t) {
  // 프로젝트 마이그레이션을 적용한 격리 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../../src/server/g2b/repository/notice-list-page");
  // 목록 조회와 픽스처 등록에 같은 격리 연결을 사용한다.
  const pool = new Pool({ connectionString: localUrl });
  try {
    // 연계기관, 일반, 과거 저장본과 문자열 플래그를 구분한다.
    await pool.query(`INSERT INTO notices (number, revision, collected_at, data, query_data) VALUES
      ('LINKED', '000', '2026-01-03', '{"documents":{"linkedInstitution":true}}', '{}'),
      ('NORMAL', '000', '2026-01-03', '{"documents":{"linkedInstitution":false}}', '{}'),
      ('LEGACY', '000', '2026-01-03', '{}', '{}'),
      ('TEXT', '000', '2026-01-03', '{"documents":{"linkedInstitution":"true"}}', '{}')`);
    // 저장 원본이 없는 수집 시도를 추가해 관리자 목록의 미수집 행을 검증한다.
    await pool.query(`INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at)
      VALUES ('notices', 'PENDING', '000', '', '{}', '2026-01-03')`);
    // 실제 화면과 같은 관리자 전체 및 공개 수집 목록을 조회한다.
    const db = new G2bDatabase(new PostgresDatabase(pool));
    const options = { where: [], values: [], order: "posted", ascending: false, excludeMockNotices: false, grams: [] };
    const admin = await queryNoticePage(db, { status: "total", page: 1 }, options);
    const published = await queryNoticePage(db, { status: "collected", page: 1 }, { ...options, publicView: true });
    // 불리언 true가 들어 있는 공고에만 표시 값이 설정되어야 한다.
    for (const { rows } of [admin, published]) {
      // 정렬 조건과 무관하게 번호별 표시 값을 비교한다.
      const flags = Object.fromEntries(rows.map(
        /** @param row 목록 행. @returns 공고번호와 표시 값의 쌍. */
        function flagByNumber(row) { return [row.number, row.linkedInstitution]; },
      ));
      assert.deepEqual(flags, rows === admin.rows
        ? { LINKED: true, NORMAL: false, LEGACY: false, TEXT: false, PENDING: false }
        : { LINKED: true, NORMAL: false, LEGACY: false, TEXT: false });
    }
  } finally {
    // 성공 여부와 관계없이 격리 DB 연결을 종료한다.
    await pool.end();
  }
});

/** 실제 PostgreSQL에서 이력 전환, 목록 행 버전과 삭제·재등록 경합을 검증한다. */
test("PostgreSQL 공고 목록은 이력만 바뀔 때 동일한 목록 행을 유지한다", { skip: !testUrl, timeout: 15000 }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { queryNoticePage } = require("../../../src/server/g2b/repository/notice-list-page");
  const pool = new Pool({ connectionString: localUrl, statement_timeout: 5000 });
  const writer = await pool.connect();
  // 두 번째 연결의 잠금 대기를 제삼의 풀 연결에서 관찰한다.
  const other = await pool.connect();
  const { setTimeout: delay } = require("node:timers/promises");
  const key = "PROJECTION-NOTICE-ATTEMPT";
  let pending;

  /**
   * 대상에 새 수집 시도를 등록한다.
   * @param connection 이력을 등록할 풀 또는 관찰 대상 연결.
   * @returns 관리자 표시와 대조할 시도 ID.
   */
  async function insert(connection = pool) {
    const { rows } = await connection.query(`INSERT INTO g2b_collection_attempts
      (section, number, revision, opening_revision, input, started_at)
      VALUES ('notices', $1, '000', '', '{}', '2026-01-03') RETURNING id`, [key]);
    return Number(rows[0].id);
  }

  /** 공고의 행 버전과 수집 상태를 읽어 데이터가 같은 불필요한 UPDATE도 감지한다. */
  async function projection() {
    const { rows } = await pool.query(`SELECT ctid::text AS version, collected_at FROM g2b_notice_list
      WHERE number = $1 AND revision = '000' AND opening_revision = ''`, [key]);
    return rows[0];
  }

  /** 두 번째 연결이 첫 연결의 트랜잭션을 기다리는 동안만 경합 검증을 계속한다. */
  async function assertWaiting() {
    // 커밋을 너무 빨리 실행해 실제 경합을 검증하지 못하는 경우를 방지한다.
    for (let retry = 0; retry < 50; retry++) {
      const { rows: [activity] } = await pool.query("SELECT $1::integer = ANY(pg_blocking_pids($2)) AS waiting",
        [writer.processID, other.processID]);
      if (activity.waiting) return;
      await delay(10);
    }
    assert.fail("두 번째 연결에서 대상 잠금 대기를 확인하지 못했습니다.");
  }

  try {
    // 최초 시도만 목록 행을 생성하고, 이후 이력 변경은 같은 행 버전을 유지해야 한다.
    const first = await insert();
    const initial = await projection();
    assert.equal(initial.collected_at, null);
    const second = await insert();
    await pool.query("UPDATE g2b_collection_attempts SET status = 'failed', error = '테스트 오류' WHERE id = $1", [second]);
    assert.deepEqual(await projection(), initial);
    const db = new G2bDatabase(new PostgresDatabase(pool));
    const options = { where: ["number = ?"], values: [key], order: "posted", ascending: false, excludeMockNotices: false, grams: [] };
    const latest = await queryNoticePage(db, { status: "uncollected", page: 1 }, options);
    assert.equal(latest.rows[0].id, second);
    assert.equal(latest.rows[0].error, "테스트 오류");
    await pool.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [second]);
    assert.deepEqual(await projection(), initial);
    const previous = await queryNoticePage(db, { status: "uncollected", page: 1 }, options);
    assert.equal(previous.rows[0].id, first);

    // 마지막 이력을 삭제하는 동안 새 이력이 도착해도 커밋 후 목록에서 대상이 유지되어야 한다.
    await writer.query("BEGIN");
    await writer.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [first]);
    pending = insert(other);
    pending.catch(() => {});
    await assertWaiting();
    await writer.query("COMMIT");
    const replacement = await pending;
    assert.equal((await projection()).collected_at, null);

    // 원본은 같은 값으로 다시 저장하면 행을 쓰지 않고, 삭제하면 남은 이력만 표시한다.
    await pool.query("INSERT INTO notices VALUES ($1, '000', '2026-01-03', '{}', '{}')", [key]);
    const collected = await projection();
    await pool.query("UPDATE notices SET query_data = query_data WHERE number = $1", [key]);
    assert.deepEqual(await projection(), collected);
    await pool.query("DELETE FROM notices WHERE number = $1", [key]);
    assert.equal((await projection()).collected_at, null);
    await pool.query("DELETE FROM g2b_collection_attempts WHERE id = $1", [replacement]);
    assert.equal(await projection(), undefined);

    // 이력이 미커밋인 동안 시작한 원본 저장도 같은 키의 최종 표시 상태를 보존해야 한다.
    await writer.query("BEGIN");
    const { rows: [moved] } = await writer.query(`INSERT INTO g2b_collection_attempts
      (section, number, revision, opening_revision, input, started_at)
      VALUES ('notices', $1, '000', '', '{}', '2026-01-03') RETURNING id`, [key]);
    pending = other.query("INSERT INTO notices VALUES ($1, '000', '2026-01-03', '{}', '{}')", [key]);
    pending.catch(() => {});
    await assertWaiting();
    await writer.query("COMMIT");
    await pending;
    assert.equal((await projection()).collected_at, "2026-01-03");
    // 이력이 다른 차수로 이동하면 원본 행은 그대로이고 새 차수에 미수집 행이 생긴다.
    await pool.query("UPDATE g2b_collection_attempts SET revision = '001' WHERE id = $1", [moved.id]);
    const { rows: keys } = await pool.query("SELECT revision, collected_at FROM g2b_notice_list WHERE number = $1 ORDER BY revision", [key]);
    assert.deepEqual(keys, [{ revision: "000", collected_at: "2026-01-03" }, { revision: "001", collected_at: null }]);
  } finally {
    // 실패 중인 트랜잭션도 정리하고 테스트가 만든 대상만 제거한다.
    await writer.query("ROLLBACK");
    await pending?.catch(() => {});
    writer.release();
    other.release();
    await pool.query("DELETE FROM notices WHERE number = $1", [key]);
    await pool.query("DELETE FROM g2b_collection_attempts WHERE section = 'notices' AND number = $1", [key]);
    await pool.end();
  }
});

/** 전용 PostgreSQL 날짜 구간에서 수집 건수, 날짜 이동과 깊은 페이지 경계를 검증한다. */
test("PostgreSQL 공고 날짜 구간의 범위·수집 건수·페이지 경계를 유지한다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const list = openNoticeList(db);
  const cleanup = new Error("날짜 구간 픽스처 정리");
  try {
    // 날짜가 없는 행과 깊은 페이지의 경계를 넘는 날짜 범위를 함께 구성한다.
    await assert.rejects(db.transaction(async () => {
      await db.execute(`INSERT INTO notices SELECT 'PG-RANGE' || lpad(i::text, 4, '0'), '000', '2076-11-25', '{}',
        jsonb_build_object('fields', jsonb_build_object('posted', CASE WHEN i < 1600 THEN
          to_char(timestamp '2076-11-01' + (i / 3) * interval '8 minutes', 'YYYY-MM-DD HH24:MI:SS') END))::text
        FROM generate_series(1, 1600) i`);
      const query = { filters: { posted: { from: "2076-11-02", to: "2076-11-03" } },
        search: { field: "title", query: "" }, sort: "posted-asc", status: "total", page: 65 };
      // 일반 정렬로 기준 식별자를 구하고 구간 탐색 결과와 대조한다.
      const { rows } = await db.execute(`SELECT number FROM g2b_notice_list
        WHERE posted >= '2076-11-02' AND posted < '2076-11-04'
        ORDER BY (posted IS NULL), posted, number, revision, opening_revision`);
      const page = await list.page(query);
      assert.deepEqual(page.counts, { total: rows.length, collected: rows.length, uncollected: 0 });
      assert.deepEqual(page.rows.map(({ number }) => number), rows.slice(960, 975).map(({ number }) => number));
      // 날짜를 다른 구간으로 옮겼다가 되돌려 구간 집계의 트랜잭션 일관성을 확인한다.
      await db.execute("SAVEPOINT notice_date_bucket");
      await db.execute(`UPDATE notices SET query_data = jsonb_set(query_data::jsonb, '{fields,posted}', '"2076-11-05"')::text
        WHERE number = 'PG-RANGE0970'`);
      const updated = await list.page(query);
      assert.deepEqual(updated.counts, { total: rows.length - 1, collected: rows.length - 1, uncollected: 0 });
      await db.execute("ROLLBACK TO SAVEPOINT notice_date_bucket");
      assert.deepEqual(await list.page(query), page);
      // 종료일만 입력하면 다음 날을 배타적인 상한으로 계산하고 페이지 범위를 보정한다.
      const upper = await list.page({ ...query, filters: { posted: { to: "2076-11-02" } }, page: 99999 });
      const prior = await db.prepare("SELECT COUNT(*) AS total FROM g2b_notice_list WHERE posted < '2076-11-03'").get();
      assert.equal(upper.counts.total, Number(prior.total));
      assert.equal(upper.page, upper.totalPages);
      throw cleanup;
    }), (error) => error === cleanup);
  } finally {
    // 픽스처와 검증 쿼리를 실행한 풀을 닫는다.
    await pool.end();
  }
});

/** PostgreSQL 미수집 날짜순은 빈 날짜의 복합 키 순서와 상태 전환을 보존한다. */
test("PostgreSQL 미수집 공고의 빈 날짜 순서와 페이지 경계를 유지한다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openNoticeList } = require("../../../src/server/g2b/repository/notice-list");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const list = openNoticeList(db);
  const cleanup = new Error("미수집 페이지 픽스처 정리");
  try {
    await assert.rejects(db.transaction(async () => {
      // 검색·필터 없이 미수집 전용 날짜순 경로를 실행한다.
      const query = { filters: {}, search: { field: "title", query: "" }, sort: "posted-asc", status: "uncollected", page: 1 };
      // 수집 완료 공고가 건수에 포함되고 미수집 결과에서는 제외되는지 확인할 원본을 등록한다.
      await db.execute(`INSERT INTO notices VALUES ('PAGE-COLLECTED','000','2026-11-25','{}','{"fields":{"posted":"2026-11-25"}}')`);
      const initial = await list.page(query);
      assert.deepEqual(initial, { counts: { total: initial.counts.collected, collected: initial.counts.collected, uncollected: 0 },
        page: 1, totalPages: 0, rows: [] });
      // 빈 날짜인 미수집 대상을 17개 등록한 뒤 범위를 초과한 요청이 마지막 두 행을 반환하는지 확인한다.
      await db.execute(`INSERT INTO g2b_collection_attempts (section, number, revision, opening_revision, input, started_at, status)
        SELECT 'notices', 'PAGE' || lpad(i::text, 2, '0'), '000', '', '{}', '2026-11-25', 'failed' FROM generate_series(1, 17) i`);
      const last = await list.page({ ...query, page: 99999 });
      assert.equal(last.page, 2);
      assert.deepEqual(last.rows.map(({ number }) => number), ["PAGE16", "PAGE17"]);
      // 원본 저장으로 대상이 수집되면 다음 키가 미수집 페이지의 첫 행이 되어야 한다.
      await db.execute(`INSERT INTO notices VALUES ('PAGE01','000','2026-11-25','{}','{"fields":{"posted":"2026-11-25"}}')`);
      const collected = await list.page(query);
      assert.deepEqual(collected.counts, { total: initial.counts.total + 17, collected: initial.counts.collected + 1, uncollected: 16 });
      assert.equal(collected.rows[0].number, "PAGE02");
      // 마지막 대상의 유일한 이력을 지우면 페이지가 하나로 줄고 마지막 키가 앞으로 당겨진다.
      await db.execute("DELETE FROM g2b_collection_attempts WHERE section = 'notices' AND number = 'PAGE17'");
      const afterDelete = await list.page({ ...query, page: 99 });
      assert.equal(afterDelete.page, 1);
      assert.equal(afterDelete.totalPages, 1);
      assert.equal(afterDelete.rows.at(-1).number, "PAGE16");
      throw cleanup;
    }), (error) => error === cleanup);
  } finally {
    // 픽스처가 롤백된 뒤 연결을 반환한다.
    await pool.end();
  }
});

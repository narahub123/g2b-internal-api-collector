// PostgreSQL 목록 결과와 표시 상태를 검증할 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Pool } = require("pg");
// 실제 앱과 같은 TypeScript 저장소를 테스트에서 실행한다.
require("../../../scripts/register-project-typescript.cjs");
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
const { openG2bRepository } = require("../../../src/server/g2b/repository/collection-repository");
const { noticeListHref, parseNoticeListQuery } = require("../../../src/entities/notice/model/notice-list-query");

// 운영 DB 대신 루프백 테스트 서버가 준비된 경우에만 실행한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 공고를 실제 저장한 뒤 사용자·관리자 목록의 지역 조건과 페이지 결과를 검증한다.
 * @param {import("node:test").TestContext} t 임시 DB 정리 훅을 등록할 테스트 컨텍스트.
 * @throws 저장, 조회, DB 정리 또는 기대 결과 검증에 실패하면 테스트 오류를 전달한다.
 */
test("PostgreSQL 입찰공고는 시·도 하위 지역을 포함하고 지역 제한 없는 공고를 제외한다", { skip: !testUrl }, async (t) => {
  // 마이그레이션을 적용한 임시 DB에서 목록과 인덱스 트리거를 실행한다.
  const pool = new Pool({ connectionString: await createPostgresTestDatabase(t, testUrl) });
  // 테스트 헬퍼가 임시 DB를 삭제하기 전에 풀의 연결을 정리한다.
  try {
    // 저장과 조회가 같은 테스트 DB를 사용하도록 연결한다.
    const store = openG2bRepository(new G2bDatabase(new PostgresDatabase(pool)));
    const list = store.collectionAttempts.noticeList;
    // 상위 지역 선택지가 하위 지역 하나만 저장된 경우에도 만들어지는지 먼저 확인한다.
    await store.save({ number: "RG-GANGNAM", revision: "000", collectedAt: "2026-01-02T00:00:00Z", title: "강남",
      payload: { dmItemMap: { rgnLmtYn: "Y", rgnLmtCn: "[서울특별시 강남구]", prcmBsneSeCd: "01",
        pbancPstgDt: "2026/01/01 09:00:00" } } });
    assert.deepEqual(await list.regions(), ["서울특별시", "서울특별시 강남구"]);

    // 일치, 중복, 별도 표기, 다른 지역, 전국 및 누락을 서로 다른 공고에 저장한다.
    for (const [suffix, regions, limited] of [
      ["SEOUL", "[서울특별시]", "Y"], ["BOTH", "[서울특별시][서울특별시 강남구]", "Y"],
      ["BUSAN", "[부산광역시 중구]", "Y"], ["JOINED", "[서울특별시강남구]", "Y"],
      ["ALL", null, "N"], ["MISSING", null, null],
    ]) {
      // 날짜와 업무구분을 맞춰 동일 조건에서 일반 조회로도 확인할 수 있게 한다.
      await store.save({ number: "RG-" + suffix, revision: "000", collectedAt: "2026-01-02T00:00:00Z", title: suffix,
        payload: { dmItemMap: { rgnLmtYn: limited, rgnLmtCn: regions, rgnLmtYnNm: limited === "N" ? "해당없음" : null,
          prcmBsneSeCd: "01", pbancPstgDt: "2026/01/01 09:00:00" } } });
    }
    // 4개 이하 지역 매핑이 후보 조회의 제한에 걸리지 않도록 다른 공고 수를 재현한다.
    await pool.query("UPDATE g2b_collection_list_counts SET total = 500 WHERE section = 'notices' AND scope = 'all'");
    // 관리자와 사용자 목록에서 실제 화면의 선택지와 URL 파서를 사용한다.
    for (const scope of [{}, { excludeMockNotices: true, publicView: true }]) {
      // 현재 화면에서 유효한 지역과 업무구분을 준비한다.
      const regions = await list.regions(scope);
      const businesses = await list.businesses(scope);
      /**
       * 화면과 같은 파서 및 목록 저장소를 호출해 식별자와 전체 건수를 비교한다.
       * @param {Record<string, string | string[]>} params 목록에 전달할 URL 조건.
       * @param {string[]} expected 오름차순으로 정렬한 예상 공고 번호.
       * @throws 조회에 실패하거나 공고 번호 또는 전체 건수가 예상과 다르면 오류를 전달한다.
       */
      const check = async (params, expected) => {
        // URL 필터를 적용한 뒤 페이지와 집계를 함께 검증한다.
        const result = await list.page(parseNoticeListQuery(params, regions, businesses), scope);
        assert.deepEqual(result.rows.map(({ number }) => number).sort(), expected);
        assert.equal(result.counts.total, expected.length);
      };
      // 날짜 없는 후보 조회와 날짜·업무 조건이 있는 일반 조회의 결과는 일치한다.
      const seoul = ["RG-BOTH", "RG-GANGNAM", "RG-SEOUL"];
      await check({ region: "서울특별시" }, seoul);
      await check({ region: "서울특별시", postedFrom: "2026-01-01", business: "01" }, seoul);
      await check({ region: "서울특별시 강남구" }, ["RG-BOTH", "RG-GANGNAM"]);
      // 복수 선택은 합집합이며 붙여 쓴 기존 선택지도 별도로 검색할 수 있다.
      await check({ region: ["서울특별시", "서울특별시 강남구", "부산광역시"] }, ["RG-BOTH", "RG-BUSAN", "RG-GANGNAM", "RG-SEOUL"]);
      await check({ region: "서울특별시강남구" }, ["RG-JOINED"]);
      // 페이지 링크에는 선택값만 남고 페이지가 없는 변경 요청은 첫 페이지를 사용한다.
      const selected = parseNoticeListQuery({ region: "서울특별시", page: "2" }, regions, businesses);
      const link = new URL(noticeListHref("/", selected), "http://localhost");
      assert.deepEqual(link.searchParams.getAll("region"), ["서울특별시"]);
      assert.equal(link.searchParams.get("page"), "2");
      assert.equal(parseNoticeListQuery({ region: "서울특별시 강남구" }, regions, businesses).page, 1);
    }
    // 지역 필터를 해제하면 전국과 지역 누락 공고도 목록에서 다시 읽힌다.
    const unfiltered = await list.page(parseNoticeListQuery({}, [], []));
    assert.ok(unfiltered.rows.some(({ number }) => number === "RG-ALL"));
    assert.ok(unfiltered.rows.some(({ number }) => number === "RG-MISSING"));
  } finally {
    // 단언이 실패해도 임시 DB 삭제 훅이 열린 풀을 강제 종료하지 않도록 먼저 닫는다.
    await pool.end();
  }
});

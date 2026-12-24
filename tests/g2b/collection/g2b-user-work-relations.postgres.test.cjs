// Node 테스트와 단언 도구를 불러와 저장된 관계의 화면 표시를 검증한다.
const { test } = require("node:test");
const assert = require("node:assert/strict");
// 화면 렌더링과 PostgreSQL 마이그레이션에 기존 테스트 도구를 사용한다.
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
const { createElement } = require("react");
const { Pool, DatabaseError } = require("pg");
// 운영 연결을 사용하지 않고 루프백 격리 DB에서 실제 저장소를 검증한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 실제 페이지의 본문에서 연관 업무 목록과 기존 필드의 링크를 검증할 HTML을 만든다.
 * @param {object} page 페이지가 반환한 React 요소.
 * @returns {Promise<string>} 이동 버튼과 관리자 작업 영역을 제외한 상세 HTML.
 * @throws 상세 본문이 없거나 렌더링에 실패한 경우.
 */
function renderBody(page) {
  // 사용자와 관리자가 공유하는 실제 상세 본문을 원본 prop으로 찾는다.
  const body = page.props.children.find(
    /**
     * 페이지 내부에서 탐색 컨트롤과 업무 상세 요소를 구분한다.
     * @param {object} element 후보 React 요소.
     * @returns {boolean} 원본 상세를 표시하는 요소 여부.
     */
    (element) => Boolean(element?.props?.notice || element?.props?.plan || element?.props?.spec
      || element?.props?.results || element?.props?.contractRequest || element?.props?.contract),
  );
  // 찾은 본문은 기존 상세 렌더링 경로로 실행한다.
  assert.ok(body);
  return renderMarkup(createElement(body.type, { ...body.props, actions: undefined, renderActions: undefined }));
}

/**
 * 기존 링크와 분리해 연관 업무 목록의 HTML을 읽는다.
 * @param {string} html 상세 본문 HTML.
 * @returns {string} 연관 업무 목록 또는 목록이 없을 때 빈 문자열.
 */
function relatedMarkup(html) {
  // 목록의 접근성 라벨을 사용해 아코디언의 위치와 상관없이 추가 관계를 찾는다.
  return html.match(/<ul aria-label="연관 업무"[^>]*>[\s\S]*?<\/ul>/)?.[0] ?? "";
}

/**
 * 저장 원본만으로 사용자 상세 여섯 곳과 관리자 개찰 링크의 표시를 검증한다.
 * @param {import("node:test").TestContext} t 관계 조회 계측과 격리 DB 정리에 사용하는 테스트 컨텍스트.
 * @throws DB 설정, 저장, 렌더링 또는 링크 검증에 실패한 경우.
 */
async function verifyWorkRelationPages(t) {
  // 앱과 관계 저장소를 마이그레이션이 적용된 동일한 격리 PostgreSQL에 연결한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const pool = new Pool({ connectionString: localUrl });
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { closeG2bDatabase, getG2bRepository, useTestG2bDatabase } = require("../../../src/server/g2b/repository");
  const { openWorkRelations } = require("../../../src/server/g2b/repository/work-relations");
  const { G2bDetailPage } = require("../../../src/_pages/g2b/ui/G2bDetailPage");
  const { NoticeDetailPage } = require("../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage");
  const db = new G2bDatabase(new PostgresDatabase(pool));
  useTestG2bDatabase(db);
  const store = getG2bRepository();

  // 여러 업무가 동일 공고를 참조하도록 기본 번호와 차수를 정한다.
  const collectedAt = "2026-01-02T00:00:00Z";
  const plan = { number: "PAGE-PLAN" };
  const spec = { number: "PAGE-SPEC" };
  const contract = { number: "PAGE-CONTRACT", revision: "00" };
  const request = { number: "PAGE-REQUEST", revision: "000" };
  const notice = { number: "PAGE-NOTICE", revision: "000" };
  const catalog = { number: "PAGE-CATALOG", revision: "000" };
  const empty = { number: "PAGE-EMPTY", revision: "000" };
  const reversed = { number: "PAGE-REVERSED", revision: "000" };
  const mock = { number: "PAGE-MOCK", revision: "000" };
  const detail = { bidPbancNo: notice.number, bidPbancOrd: notice.revision, bidPbancNm: "일반 공고", prcmBsneSeCd: "03" };
  const progress = { ...detail, bidPrgrsOrd: "001", bidClsfNo: "1", bidPgstNm: "유찰", bidPbancNoOrd: notice.number };

  try {
    // 기존 발주계획 원본에 사전규격을 넣지 않아 역방향 저장 관계가 화면에서 드러나게 한다.
    await store.saveOrderPlan({ ...plan, collectedAt, payload: { dlOderPlanM: { bizNm: "발주계획" } } });
    await store.savePriorSpec({ ...spec, collectedAt, payload: { dlBfSpecM: { bfSpecNm: "사전규격", oderPlanNo: plan.number } } });
    await store.saveContract({ ...contract, collectedAt, detail: { ctrtNm: "계약" }, companies: [], services: [], items: [] });
    await store.saveContractRequest({ ...request, collectedAt, detail: { bizNm: "계약요청" }, items: [] });
    // 일반 공고는 기존 진행현황, 사전규격과 계약 원본 링크를 함께 제공한다.
    await store.save({ ...notice, collectedAt, title: detail.bidPbancNm, contracts: [contract], contractRequests: [request],
      payload: { dmItemMap: { ...detail, oderPlanNo: plan.number, bfSpecRegNo: spec.number, relaPbancNo: "PAGE-MISSING-000" },
        dlBidBasePgstL: [progress] } }, ["001", "002"]);
    // 카탈로그와 미수집 공고도 같은 상세 진입점의 픽스처로 준비한다.
    await store.save({ ...catalog, collectedAt, title: "카탈로그 공고", documents: { catalog: true },
      payload: { dlBidPbancM: { ...detail, bidPbancNo: catalog.number, bidPbancNm: "카탈로그 공고" } } }, ["001", "002"]);
    await store.save({ ...empty, collectedAt, title: "개찰 미수집 공고",
      payload: { dmItemMap: { ...detail, bidPbancNo: empty.number, bidPbancNm: "개찰 미수집 공고" } } }, ["001"]);
    // 기존 원본 필드에 없는 역방향 공고 두 개 중 모의공고는 관리자만 연결할 수 있다.
    for (const [key, kind] of [[reversed, "일반공고"], [mock, "모의공고"]]) {
      // 양쪽 공고에 링크를 만들 수 있도록 원본 관계 번호를 저장한다.
      await store.save({ ...key, collectedAt, title: kind, payload: { dmItemMap: { ...detail, bidPbancNo: key.number,
        bidPbancNm: kind, pbancKndNm: kind, relaPbancNo: notice.number + "-000" } } });
    }
    // 두 차수에서 같은 공고 상세 개찰결과 주소로 연결하는 관계를 저장한다.
    for (const key of [notice, catalog]) {
      for (const openingRevision of ["001", "002"]) {
        await store.saveOpeningResult({ ...key, openingRevision, collectedAt, results: [] });
      }
    }

    // 관계 SELECT만 세어 원본 조회와 관계 조회의 호출 범위를 구분한다.
    const prepare = db.prepare.bind(db);
    let reads = 0;
    let failRelations = false;
    /**
     * 관계 SELECT를 계측하거나 해당 조회에만 PostgreSQL 오류를 주입한다.
     * @param {string} sql 저장소가 준비할 쿼리.
     * @returns {object} 원본 명령 또는 관계 조회 계측 래퍼.
     */
    function countRelationQuery(sql) {
      // 원본 상세 쿼리는 실제 준비된 명령을 그대로 사용한다.
      const prepared = prepare(sql);
      if (!sql.includes("WITH requested AS") || !sql.includes("g2b_work_relations")) return prepared;
      return {
        /**
         * 정상 시 PostgreSQL의 실제 관계 결과를 읽고 오류 경로에서 지정한 예외를 발생시킨다.
         * @param {...unknown} args 관계 키와 대상 공개 여부를 전달하는 바인딩.
         * @returns {Promise<object[]>} 기존 관계 조회 결과.
         * @throws 오류 복구를 검사할 때 PostgreSQL 관계 조회 오류를 발생시킨다.
         */
        async all(...args) {
          // 정상 요청과 실패 요청 모두 조회 시도 한 건으로 센다.
          reads++;
          if (failRelations) throw Object.assign(new DatabaseError("relation missing", 0, "error"), { code: "42P01" });
          return prepared.all(...args);
        },
      };
    }
    t.mock.method(db, "prepare", countRelationQuery);

    // 각 업무에 원본 필드 이외에 표시되어야 하는 연관 상세 주소를 지정한다.
    const cases = [
      ["order-plans", plan, "/g2b/prior-specs/PAGE-SPEC"],
      ["prior-specs", spec, "/g2b/notices/PAGE-NOTICE/000"],
      ["notices", notice, "/g2b/notices/PAGE-REVERSED/000"],
      ["opening-results", notice, "/g2b/contracts/PAGE-CONTRACT/00"],
      ["contract-requests", request, "/g2b/contracts/PAGE-CONTRACT/00"],
      ["contracts", contract, "/g2b/contract-requests/PAGE-REQUEST/000"],
    ];
    /**
     * 특정 업무의 실제 사용자 페이지 본문을 렌더링한다.
     * @param {string} section 나라장터 업무 경로 구분.
     * @param {object} key 업무 번호 및 필요한 차수.
     * @returns {Promise<string>} 사용자 상세 본문의 HTML.
     */
    function renderUser(section, key) {
      // 동일한 반환 경로에서 페이지의 관계 조회와 본문 렌더링이 이어지게 한다.
      return G2bDetailPage({ section, params: Promise.resolve(key), searchParams: Promise.resolve({}) }).then(renderBody);
    }

    // 여섯 사용자 페이지가 저장 관계를 한 번씩 읽고 반드시 사용자 경로를 제공해야 한다.
    for (const [section, key, href] of cases) {
      const before = reads;
      const links = relatedMarkup(await renderUser(section, key));
      assert.equal(reads - before, 1, section);
      assert.ok(links.includes('href="' + href + '"'), section);
      assert.doesNotMatch(links, /href="\/admin\//);
    }
    // 사용자 공고의 목록에서 겹치는 원본 필드 및 상세로 갈 수 없는 대상이 빠지는지 확인한다.
    const userNotice = await renderUser("notices", notice);
    assert.doesNotMatch(relatedMarkup(userNotice), /PAGE-(PLAN|SPEC|CONTRACT|REQUEST|MOCK|MISSING)/);
    const adminRelations = await openWorkRelations(db).list({ section: "notices", ...notice });
    assert.equal(adminRelations.find(({ number }) => number === mock.number)?.available, true);

    // 일반·카탈로그·미수집 공고를 양쪽 화면에서 확인한다.
    for (const key of [notice, catalog, empty]) {
      const user = key === notice ? userNotice : await renderUser("notices", key);
      const admin = await renderBody(await NoticeDetailPage({ params: Promise.resolve(key) }));
      for (const [html, prefix] of [[user, ""], [admin, "/admin"]]) {
        const list = relatedMarkup(html);
        const href = 'href="' + prefix + '/g2b/opening-results/' + key.number + '/000"';
        // 개찰차수가 주소를 공유해도 연관 업무 목록에는 링크 하나만 제공한다.
        assert.equal(list.split(href).length - 1, key === empty ? 0 : 1);
        // 일반 공고는 입찰진행현황의 동일 개찰결과 링크도 함께 제공한다.
        assert.equal(html.split(href).length - 1, key === notice ? 2 : key === catalog ? 1 : 0);
        if (key === empty) assert.equal(list, "");
      }
    }

    // 관계 조회만 실패할 때 원본 공고와 기존 진행현황 링크는 렌더링되어야 한다.
    failRelations = true;
    /**
     * 예상된 관계 실패 로그를 콘솔에 출력하지 않고 호출 인자를 기록한다.
     */
    function captureLog() {}
    const log = t.mock.method(console, "error", captureLog);
    const fallback = await renderUser("notices", notice);
    assert.match(fallback, /일반 공고/);
    assert.match(fallback, /href="\/g2b\/opening-results\/PAGE-NOTICE\/000"/);
    assert.equal(relatedMarkup(fallback), "");
    assert.equal(log.mock.calls[0].arguments[0], "[나라장터 관계 조회]");
    assert.equal(log.mock.calls[0].arguments[1].sqlState, "42P01");
  } finally {
    // 공유 저장소를 비우고 직접 생성한 풀의 연결을 닫는다.
    await closeG2bDatabase();
    await pool.end();
  }
}

// 마이그레이션을 실행할 로컬 접속 정보가 있는 환경에서 시나리오를 시작한다.
test("사용자 상세 여섯 곳과 관리자 공고에서 저장된 연관 업무를 표시한다", { skip: !testUrl }, verifyWorkRelationPages);


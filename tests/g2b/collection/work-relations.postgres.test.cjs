// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 실제 PostgreSQL에서 관계 정책과 원본 저장의 독립적인 성공을 확인한다. */
test("업무 관계는 양방향으로 조회하고 부분 수집과 관계 오류에서 원본을 보존한다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openG2bRepository } = require("../../../src/server/g2b/repository/collection-repository");
  const { openWorkRelations } = require("../../../src/server/g2b/repository/work-relations");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openG2bRepository(db);
  const relations = openWorkRelations(db);
  // 원본 커밋이 다른 연결에도 보이는지 확인할 별도 풀을 확보한다.
  const observer = new Pool({ connectionString: localUrl, max: 1 });
  // 관계를 양쪽에서 확인할 원본과 상세 수집 없이 확인할 대상 키를 준비한다.
  const collectedAt = "2026-01-02T00:00:00Z";
  const plan = { number: "WORK-PLAN", collectedAt, payload: { dlOderPlanM: { bfSpecRegList: [{ bfSpecRegNo: "WORK-SPEC" }] } } };
  const spec = { number: "WORK-SPEC", collectedAt, payload: { dlBfSpecM: { oderPlanNo: plan.number } } };
  const notice = { number: "WORK-NOTICE", revision: "000", collectedAt, title: "관계 검증",
    payload: { dmItemMap: { bidPbancNo: "WORK-NOTICE", bidPbancOrd: "000", bfSpecRegNo: spec.number,
      oderPlanNo: plan.number, relaPbancNo: "WORK-NOTICE-002" } },
    contracts: [{ number: "WORK-CONTRACT", revision: "00" }],
    contractRequests: [{ number: "WORK-REQUEST", revision: "000" }] };
  const planKey = { section: "order-plans", number: plan.number };
  const specKey = { section: "prior-specs", number: spec.number };
  const noticeKey = { section: "notices", number: notice.number, revision: notice.revision };

  try {
    // 원본 저장 진입점에서 같은 관계를 양쪽에서 동시 확인해도 한 행을 공유한다.
    await Promise.all([store.saveOrderPlan(plan), store.savePriorSpec(spec)]);
    assert.deepEqual((await relations.list(planKey)).map(({ section, number }) => [section, number]), [["prior-specs", spec.number]]);
    assert.deepEqual((await relations.list(specKey)).map(({ number }) => number), [plan.number]);

    // 공고에서 여섯 종류의 대상을 확인하고 수집되지 않은 개찰차수를 간접 조회 기준으로 사용한다.
    await store.save(notice, ["001"]);
    assert.deepEqual((await relations.list(noticeKey)).map(({ section }) => section), [
      "contract-requests", "contracts", "notices", "opening-results", "order-plans", "prior-specs",
    ]);
    const openingKey = { ...noticeKey, section: "opening-results", openingRevision: "001" };
    const openingLinks = await relations.list(openingKey);
    assert.deepEqual(openingLinks.map(({ section, kind, available }) => [section, kind, available]), [
      ["contracts", "indirect", false], ["notices", "direct", true],
    ]);
    assert.deepEqual(await relations.list({ ...openingKey, revision: "002" }), []);
    // 계약요청과 계약은 동일 공고를 경유할 때만 서로를 제공한다.
    assert.deepEqual((await relations.list({ section: "contracts", ...notice.contracts[0] }))
      .map(({ section, kind }) => [section, kind]), [["contract-requests", "indirect"], ["notices", "direct"]]);

    // 최신 응답의 참조 누락과 오래된 응답의 새 참조는 기존 관계를 바꾸지 않는다.
    await store.save({ ...notice, collectedAt: "2026-01-03T00:00:00Z", contractRequests: [], contracts: [],
      payload: { dmItemMap: { bidPbancNo: notice.number, bidPbancOrd: notice.revision } } });
    await store.save({ ...notice, contracts: [{ number: "WORK-OLD", revision: "00" }] });
    assert.equal((await relations.list(noticeKey)).length, 6);

    // 공통 식별자 쓰기 뒤 관계 테이블에 도달했을 때 SQL 오류가 발생하도록 한다.
    await pool.query("ALTER TABLE g2b_work_relations ADD CONSTRAINT g2b_test_relation_failure CHECK (false) NOT VALID");
    const failed = { ...notice, collectedAt: "2026-01-04T00:00:00Z", title: "관계 오류 뒤 저장",
      contracts: [{ number: "WORK-NEW", revision: "00" }] };
    // 로그에서 실패한 원본 키와 실제 제약 오류를 추적할 수 있어야 한다.
    const log = t.mock.method(console, "error", () => {});
    await store.save(failed, ["009"]);
    assert.deepEqual(log.mock.calls[0].arguments[1], {
      section: "notices", number: notice.number, revision: notice.revision, openingRevision: null,
      name: "error", sqlState: "23514", constraint: "g2b_test_relation_failure",
      message: "행이 데이터베이스 검사 제약을 위반했습니다.",
    });
    log.mock.restore();
    const saved = await observer.query("SELECT data FROM notices WHERE number = $1 AND revision = $2", [notice.number, notice.revision]);
    assert.deepEqual(JSON.parse(saved.rows[0].data), failed);
    assert.equal((await relations.list(noticeKey)).length, 6);
    const discarded = await pool.query("SELECT 1 FROM g2b_work_ids WHERE number = $1 AND opening_revision = '009'", [notice.number]);
    assert.equal(discarded.rowCount, 0);
    await pool.query("ALTER TABLE g2b_work_relations DROP CONSTRAINT g2b_test_relation_failure");

    // 원본을 지울 때 다른 원본이 확인한 근거는 유지한다.
    const planDeletion = await store.collectionDeletion.snapshot("order-plans", planKey);
    assert.equal((await store.collectionDeletion.remove("order-plans", [planDeletion.target])).ok, true);
    assert.equal((await relations.list(specKey)).some(({ section, available }) => section === "order-plans" && !available), true);
    const specDeletion = await store.collectionDeletion.snapshot("prior-specs", specKey);
    assert.equal((await store.collectionDeletion.remove("prior-specs", [specDeletion.target])).ok, true);
    assert.equal((await relations.list(specKey)).some(({ section }) => section === "order-plans"), false);
    assert.equal((await relations.list(specKey)).some(({ section }) => section === "notices"), true);
  } finally {
    // 재실행 가능한 전용 DB를 유지하도록 테스트 원본과 관계를 정리한다.
    await pool.query("ALTER TABLE g2b_work_relations DROP CONSTRAINT IF EXISTS g2b_test_relation_failure");
    await pool.query("DELETE FROM notices WHERE number = $1", [notice.number]);
    await pool.query("DELETE FROM order_plans WHERE number = $1", [plan.number]);
    await pool.query("DELETE FROM prior_specs WHERE number = $1", [spec.number]);
    await pool.query("DELETE FROM g2b_work_ids WHERE number LIKE 'WORK-%'");
    await observer.end();
    await pool.end();
  }
});

/** 별칭 확정 시 원본 관계를 유지한 채 실제 번호로 양방향 조회하는지 검증한다. */
test("발주계획 별칭은 현재 매핑을 기준으로 기존 관계를 합친다", { skip: !testUrl }, async (t) => {
  // 실제 스키마와 픽스처를 다른 시나리오에서 격리한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
  const { openG2bRepository } = require("../../../src/server/g2b/repository/collection-repository");
  const { openWorkRelations } = require("../../../src/server/g2b/repository/work-relations");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openG2bRepository(db);
  const graph = openWorkRelations(db);
  const lookup = "ALIAS-LOOKUP", actual = "ALIAS-PLAN", alternate = "ALIAS-ALTERNATE";
  const collectedAt = "2026-01-02T00:00:00Z";
  const first = { number: "ALIAS-A", revision: "000", title: "첫 공고", collectedAt,
    payload: { dmItemMap: { bidPbancNo: "ALIAS-A", bidPbancOrd: "000", oderPlanNo: lookup } } };
  const rollback = new Error("별칭 테스트 데이터 정리");
  try {
    await assert.rejects(db.transaction(async () => {
      // 실제 번호가 아직 없는 동안에는 조회 번호로 관계를 저장한다.
      await store.save(first);
      await store.saveOrderPlan({ number: actual, collectedAt, payload: { dlOderPlanM: {} } });
      // 기존 별칭 저장 인터페이스로 공통 ID 없이 매핑만 확정된 경우를 만든다.
      await db.prepare("INSERT INTO g2b_order_plan_alias_apply VALUES (?, ?)").run(lookup, actual);
      const work = { section: "order-plans", number: actual };
      assert.deepEqual((await graph.list(work)).map(({ number }) => number), [first.number]);
      assert.deepEqual((await graph.list({ section: "notices", ...first })).map(({ number, available }) => [number, available]), [[actual, true]]);

      // 공고 수집이 실제 번호를 확인하면 두 물리 ID를 경유한 같은 대상을 한 번만 반환한다.
      await store.save({ ...first, number: "ALIAS-B", orderPlanNumber: actual,
        payload: { dmItemMap: { ...first.payload.dmItemMap, bidPbancNo: "ALIAS-B" } } });
      await store.save({ ...first, orderPlanNumber: actual });
      const before = await db.execute("SELECT * FROM g2b_work_relations ORDER BY lower_id, upper_id");
      for (const number of [lookup, actual]) {
        assert.deepEqual((await graph.list({ ...work, number })).map((row) => row.number), ["ALIAS-A", "ALIAS-B"]);
      }
      assert.deepEqual((await graph.list({ section: "notices", ...first })).map(({ number }) => number), [actual]);

      // 별칭을 바꾸거나 해제하면 현재 매핑만 반영하고 저장 근거를 보존한다.
      await db.prepare("INSERT INTO g2b_order_plan_alias_apply VALUES (?, ?)").run(lookup, alternate);
      assert.deepEqual((await graph.list({ ...work, number: alternate })).map(({ number }) => number), ["ALIAS-A"]);
      assert.deepEqual((await graph.list({ section: "notices", ...first })).map(({ number, available }) => [number, available]),
        [[alternate, false], [actual, true]]);
      await db.prepare("INSERT INTO g2b_order_plan_alias_apply VALUES (?, NULL)").run(lookup);
      assert.deepEqual((await graph.list({ ...work, number: lookup })).map(({ number }) => number), ["ALIAS-A"]);
      assert.deepEqual(await db.execute("SELECT * FROM g2b_work_relations ORDER BY lower_id, upper_id"), before);
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await pool.end();
  }
});

// 테스트 결과와 실행 순서를 검증하는 Node 테스트 도구를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
// 테스트에서 프로젝트의 TypeScript 모듈을 불러올 수 있게 한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 DB 검증에만 독립 PostgreSQL 환경을 준비한다.
const { createPostgresTestDatabase } = require("../helpers/postgres-test-database.cjs");
// 테스트용 서버 URL이 설정된 경우에만 실제 DB 검증을 등록한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/** 중복 등록과 선점 차단을 확인한 뒤 결과를 저장·조회하고 사용자 연결을 삭제한다. */
test("PostgreSQL 사업자 등록과 수집 결과 저장 및 삭제를 검증한다", { skip: !testUrl }, async (t) => {
  // 실제 마이그레이션이 적용된 독립 DB를 준비한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  // 검증할 저장소와 PostgreSQL 연결 구성을 불러온다.
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openBusinessInformation } = require("../../src/server/g2b/repository/business-information");
  // 같은 테스트 안에서 실제 DB 트랜잭션과 동시 요청을 실행한다.
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  try {
    // 사업자 정보에 연결할 사용자와 저장소를 준비한다.
    const business = openBusinessInformation(db);
    // 사업자 등록의 소유자로 사용할 테스트 계정을 생성한다.
    await db.execute("INSERT INTO auth_users (id, email, nickname) VALUES ('storage-test-user', 'storage@example.test', '테스트')");
    // 같은 사용자가 같은 번호를 등록하면 기존 등록을 반환해야 한다.
    const id = await business.register("storage-test-user", "2208162517");
    assert.equal(await business.register("storage-test-user", "2208162517"), id);
    // 기존 방식으로 생성된 행에는 번호가 없고 동시 보완 중 한 값만 저장된다.
    assert.deepEqual(await business.registeredBusinessGroup("storage-test-user", "2208162517"), { id, groupNumber: null });
    const concurrent = await Promise.all([
      business.saveBusinessGroup("storage-test-user", id, "2208162517", "CN_TEST_FIRST"),
      business.saveBusinessGroup("storage-test-user", id, "2208162517", "CN_TEST_OTHER"),
    ]);
    assert.equal(concurrent[0], concurrent[1]);
    assert.equal((await business.registeredBusinessGroup("storage-test-user", "2208162517")).groupNumber, concurrent[0]);
    const now = Date.now();
    const claimed = await business.claim(id, "storage-token", now, now + 60_000, "2026-01-02");
    assert.equal(claimed.length, 7);
    assert.deepEqual(await business.claim(id, "storage-other", now + 1, now + 60_000, "2026-01-02", true), []);
    assert.equal(await business.complete(id, "basic", "storage-token", [{ corpNm: "검증업체" }]), "saved");
    assert.equal((await business.listForUser("storage-test-user"))[0].name, "검증업체");
    const detail = await business.detailForUser("storage-test-user", id);
    assert.deepEqual(detail.sections.basic, { status: "succeeded", items: [{ corpNm: "검증업체" }] });
    assert.equal(await business.removeRegistration("storage-test-user", id, "2208162517"), true);
    assert.equal(await business.detailForUser("storage-test-user", id), undefined);
    // 번호 조회 도중 등록이 해제됐으면 늦은 결과가 업체를 되살리지 않는다.
    assert.equal(await business.saveBusinessGroup("storage-test-user", id, "2208162517", "CN_TEST_LATE"), undefined);
    assert.equal(await business.registeredBusinessGroup("storage-test-user", "2208162517"), undefined);

    // 실제 등록 서비스는 첫 조회에서 공유 번호를 저장하고 재등록에서 재사용한다.
    const { openBusinessRegistration } = require("../../src/features/business-information/server/registration");
    let lookups = 0;
    const registration = openBusinessRegistration(db, async () => [], async (number) => {
      lookups++;
      if (number === "6168122531") throw new Error("업체 정보 조회 실패");
      return "CN_TEST_REGISTER";
    });
    const registeredId = await registration.register("storage-test-user", "6078178313");
    assert.deepEqual(await business.registeredBusinessGroup("storage-test-user", "6078178313"), {
      id: registeredId, groupNumber: "CN_TEST_REGISTER",
    });
    assert.equal(await registration.register("storage-test-user", "6078178313"), registeredId);
    assert.equal(lookups, 1);
    // 조달업체 오류가 발생해도 사업자 등록을 완료하고 통합단체번호만 비워 둔다.
    const unresolvedId = await registration.register("storage-test-user", "6168122531");
    assert.deepEqual(await business.registeredBusinessGroup("storage-test-user", "6168122531"), { id: unresolvedId, groupNumber: null });
  } finally {
    // 테스트 DB 삭제 전에 이 시나리오가 소유한 연결을 반환한다.
    await pool.end();
  }
});

/**
 * 실제 등록·갱신·재시도 경로에서 최초 발급과 일부 실패의 저장 결과를 검증한다.
 * @param {import("node:test").TestContext} t 격리 DB 정리를 예약하는 테스트 컨텍스트.
 * @returns {Promise<void>} 버전, 등록 관계와 수집 상태를 확인하면 완료된다.
 * @throws 격리 DB 준비, 수집 저장 또는 결과 단언이 실패하면 원인을 전달한다.
 */
async function verifyRecommendationCollection(t) {
  // 모의 API와 실제 저장소를 같은 PostgreSQL 테스트 DB에 연결한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openBusinessInformation } = require("../../src/server/g2b/repository/business-information");
  const { openBusinessRegistration } = require("../../src/features/business-information/server/registration");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openBusinessInformation(db);

  // 등록 번호와 모의 응답 상태를 여러 사용자와 수집 요청에서 공유한다.
  const number = "2208162517";
  const calls = [];
  let region = "011";
  let name = "기존 업체";
  let industry = "001";
  let sanction = [];
  let noProducts = false;
  let failIndustry = true;
  let gate;

  /**
   * 현재 시나리오의 합성 원본을 제공하며 필요한 경우 동시 진입 검증까지 응답을 지연한다.
   * @param {string} kind 수집할 업무 유형.
   * @returns {Promise<object[]>} 해당 유형의 모의 원본 행.
   * @throws 업종 실패 모드에서는 모의 API 오류를 전달한다.
   */
  async function collect(kind) {
    // 실행 요청의 유형을 기록하고 대기 중이면 테스트의 다음 조작을 기다린다.
    calls.push(kind);
    if (gate) {
      gate.entered.resolve();
      await gate.release.promise;
    }
    // 각 유형에서 변경, 실패와 정상 빈 응답을 독립적으로 재현한다.
    if (kind === "basic") return [{ bizno: number, rgnCd: region, corpNm: name }];
    if (kind === "industry") {
      if (failIndustry) throw new Error("업종 응답 실패");
      return [{ indstrytyCd: industry }];
    }
    if (kind === "product" && !noProducts) return [{ dtilPrdctClsfcNo: "0015000000" }];
    if (kind === "sanction") return sanction;
    // 제재와 확인서의 정상 빈 응답도 완료 처리한다.
    return [];
  }

  /** 외부 조회 없이 등록을 완료할 고정 통합단체번호를 제공한다. @returns {Promise<string>} 합성 단체번호. */
  async function lookupGroup() {
    // 최초 등록 시 실제 서비스의 통합단체번호 저장 경로를 사용한다.
    return "CN_RECOMMENDATION";
  }

  /**
   * 등록된 추천 버전과 현재 원본의 해시를 같은 문장에서 읽는다.
   * @param {number} id 공유 사업자의 내부 ID.
   * @returns {Promise<object>} 기존 상세 버전, 저장된 추천 버전과 현재 원본 해시.
   * @throws PostgreSQL 조회가 실패하면 원인을 전달한다.
   */
  async function versions(id) {
    // 수집 결과가 읽히는 시점에 두 버전 및 현재 원본의 일관성을 비교한다.
    const { rows } = await pool.query(`
      SELECT data_version AS legacy, recommendation_data_version AS version,
        public.g2b_business_recommendation_digest(id) AS digest FROM businesses WHERE id = $1
    `, [id]);
    return rows[0];
  }

  // 운영 진입점에 합성 수집기와 조회기를 주입하고 실제 DB 동작을 수행한다.
  const service = openBusinessRegistration(db, collect, lookupGroup);
  try {
    // 두 사용자가 같은 사업자를 공유하도록 준비한다.
    await pool.query(`INSERT INTO auth_users(id,email,nickname) VALUES
      ('a','a@example.test','가'),('b','b@example.test','나')`);
    const id = await service.register("a", number);
    // 최초 시도에서 업종만 실패했으므로 추천 버전은 아직 발급되지 않는다.
    assert.equal((await versions(id)).version, null);
    assert.equal((await store.detailForUser("a", id)).sections.sanction.status, "succeeded");

    // 실패 유형만 다시 호출하여 네 추천 유형이 완료될 때 최초 버전을 발급한다.
    failIndustry = false;
    calls.length = 0;
    await service.retry("a", id);
    assert.deepEqual(calls, ["industry"]);
    const initial = await versions(id);
    assert.match(initial.version, /^[0-9a-f]{64}$/);
    assert.equal(initial.version, initial.digest);
    assert.equal(await service.register("b", number), id);

    // 동일 응답과 비추천 필드 변경 후에도 추천 버전은 유지되고 상세 캐시 버전은 기존 방식으로 바뀐다.
    assert.deepEqual(await service.refresh("a", id, number), { status: "finished", saved: 7, total: 7 });
    const identical = await versions(id);
    assert.equal(identical.version, initial.version);
    assert.notEqual(identical.legacy, initial.legacy);
    name = "표시 상호 변경";
    await service.refresh("a", id, number);
    const renamed = await versions(id);
    assert.equal(renamed.version, initial.version);
    assert.notEqual(renamed.legacy, identical.legacy);
    await assert.rejects(store.itemsForVersion(id, identical.legacy));
    assert.equal((await store.itemsForVersion(id, renamed.legacy)).basic[0].corpNm, name);

    // 권한 없는 사용자와 등록번호 불일치는 외부 조회 전에 차단한다.
    calls.length = 0;
    await assert.rejects(service.refresh("other", id, number), /등록/);
    await assert.rejects(service.refresh("a", id, "6168122531"), /등록/);
    assert.deepEqual(calls, []);

    // 업종 실패와 함께 기본 지역을 변경하고 물품을 비우는 전체 갱신을 시작한다.
    region = "026";
    noProducts = true;
    failIndustry = true;
    gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
    const refresh = service.refresh("a", id, number);
    try {
      // 다른 사용자의 전체 갱신과 재시도는 선점 중인 같은 요청을 중복 실행하지 못한다.
      await gate.entered.promise;
      assert.deepEqual(await service.refresh("b", id, number), { status: "busy" });
      await service.retry("b", id);
      assert.equal(calls.length, 7);
    } finally {
      // 중간 단언이 실패해도 이미 실행한 수집을 종료할 수 있게 응답을 해제한다.
      gate.release.resolve();
      gate = undefined;
      await refresh;
    }
    assert.deepEqual(await refresh, { status: "finished", saved: 6, total: 7 });

    // 다른 등록 사용자는 성공한 변경, 정상 빈 결과, 실패한 업종의 이전 원본을 함께 읽는다.
    assert.equal((await store.listForUser("b"))[0].name, name);
    const { sections } = await store.detailForUser("b", id);
    assert.equal(sections.basic.items[0].rgnCd, "026");
    assert.deepEqual(sections.industry, { status: "failed", items: [{ indstrytyCd: "001" }] });
    assert.deepEqual(sections.product, { status: "succeeded", items: [] });
    const partial = await versions(id);
    assert.notEqual(partial.version, renamed.version);
    assert.equal(partial.version, partial.digest);

    // 업종만 다시 실패하고 나머지 응답이 동일하면 기존 추천 버전을 유지한다.
    assert.deepEqual(await service.refresh("b", id, number), { status: "finished", saved: 6, total: 7 });
    assert.equal((await versions(id)).version, partial.version);
    // 반대로 실패 유형의 재시도가 선점 중이면 전체 갱신이 일부 유형도 확보하지 못한다.
    failIndustry = false;
    industry = "002";
    calls.length = 0;
    gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
    const retry = service.retry("b", id);
    try {
      await gate.entered.promise;
      assert.deepEqual(await service.refresh("a", id, number), { status: "busy" });
      assert.deepEqual(calls, ["industry"]);
    } finally {
      gate.release.resolve();
      gate = undefined;
      await retry;
    }
    const recovered = await versions(id);
    assert.notEqual(recovered.version, partial.version);
    assert.equal(recovered.version, recovered.digest);

    // 제재 행이 추가될 때에도 다른 유형을 유지한 채 새 버전으로 반영한다.
    sanction = [{ rsttProgrsNm: "진행", rsttBgnDate: "20261129", rsttEndDate: "20261231" }];
    await service.refresh("a", id, number);
    const sanctioned = await versions(id);
    assert.notEqual(sanctioned.version, recovered.version);
    assert.equal(sanctioned.version, sanctioned.digest);

    // 수집 중 마지막 사용자 연결을 삭제하면 늦게 도착한 완료와 버전 갱신이 모두 무시된다.
    gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
    const pending = service.refresh("a", id, number);
    try {
      await gate.entered.promise;
      assert.equal(await store.removeRegistration("a", id, number), true);
      assert.equal(await store.removeRegistration("b", id, number), true);
    } finally {
      gate.release.resolve();
      gate = undefined;
      await pending;
    }
    assert.deepEqual(await pending, { status: "finished", saved: 0, total: 7 });
    assert.equal(await versions(id), undefined);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM business_basic")).rows[0].count, 0);
  } finally {
    // 모든 작업이 끝난 연결을 닫고 격리 DB 정리를 진행한다.
    await pool.end();
  }
}

// SQLite의 전체 갱신·삭제 회귀 경로를 PostgreSQL에서 추천 버전과 함께 검증한다.
test("PostgreSQL 수집 성공과 실패 유형을 분리하고 추천 버전을 안전하게 반영한다", { skip: !testUrl }, verifyRecommendationCollection);

/**
 * 버전 저장 실패, 만료된 실행권과 동시 완료를 실제 PostgreSQL에서 검증한다.
 * @param {import("node:test").TestContext} t 격리 DB 정리와 시계 복구를 관리하는 테스트 컨텍스트.
 * @returns {Promise<void>} 두 버전과 원본의 커밋·롤백 결과를 검증하면 완료된다.
 * @throws 테스트 DB 준비, 실행권 처리 또는 결과 단언에 실패하면 원인을 전달한다.
 */
async function verifyRecommendationRollback(t) {
  // 마이그레이션을 적용한 격리 DB에서 서비스와 같은 PostgreSQL 저장소를 연다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const { Pool } = require("pg");
  const { PostgresDatabase } = require("../../src/server/g2b/repository/postgres-database");
  const { G2bDatabase } = require("../../src/server/g2b/repository/database");
  const { openBusinessInformation } = require("../../src/server/g2b/repository/business-information");
  const pool = new Pool({ connectionString: localUrl });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openBusinessInformation(db);

  // 두 버전, 기본 원본, 기본 상태를 같은 스냅샷으로 조회한다.
  const stateSql = `SELECT b.data_version AS legacy, b.recommendation_data_version AS version,
      public.g2b_business_recommendation_digest(b.id) AS digest, p.payload, c.status, c.lease_token
    FROM businesses b
    LEFT JOIN business_basic p ON p.business_id = b.id
    LEFT JOIN business_collection c ON c.business_id = b.id AND c.kind = 'basic'
    WHERE b.id = 10`;

  /**
   * 실행권 시각을 직접 제어하며 운영과 같은 쓰기 트랜잭션에서 수집을 선점한다.
   * @param {string} token 신규 실행권 토큰.
   * @param {number} until 만료 시각.
   * @param {string} date SMPP 작업에 저장할 기준일.
   * @param {boolean} [refresh=false] 완료된 유형까지 다시 선점할지 여부.
   * @returns {Promise<string[]>} 이번 시도가 확보한 유형.
   * @throws 선점 상태 저장이 실패하면 DB 오류를 전달한다.
   */
  function claim(token, until, date, refresh = false) {
    /** 사업자 잠금을 유지하는 트랜잭션에서 실행권을 획득한다. @returns {Promise<string[]>} 새로 선점한 유형. */
    function acquire() {
      // 테스트 시각을 저장소의 비교 시각으로 전달한다.
      return store.claim(10, token, now, until, date, refresh);
    }
    // 실제 등록과 갱신의 실행권 확보 규약으로 선점을 수행한다.
    return db.transaction(acquire);
  }

  // 실제 대기 없이 정확한 만료 경계를 만들도록 애플리케이션 시계를 고정한다.
  let now = 1_000;
  /** 테스트가 지정한 현재 시각을 반환한다. @returns {number} 테스트 시각의 밀리초 값. */
  function clock() {
    return now;
  }
  t.mock.method(Date, "now", clock);
  try {
    // 버전이 아직 없는 사업자를 만든 뒤 만료된 실행권이 어떤 원본도 쓰지 못하는지 확인한다.
    await pool.query("INSERT INTO businesses(id,registration_number) VALUES (10,'2208162517')");
    assert.equal((await claim("old", 2_000, "20261126")).length, 7);
    assert.deepEqual(await claim("concurrent", 3_000, "20261126"), []);
    now = 2_000;
    assert.equal(await store.complete(10, "basic", "old", [{ rgnCd: "099" }]), "lease-lost");
    assert.equal((await pool.query(stateSql)).rows[0].payload, null);

    // 이전 완료·실패 응답이 새 실행권을 건드리지 못하고 새 시도만 각 유형을 저장한다.
    assert.equal((await claim("new", 3_000, "20261127")).length, 7);
    assert.equal(await store.complete(10, "basic", "old", [{ rgnCd: "099" }]), "lease-lost");
    await store.fail(10, "basic", "old", { name: "Error", message: "지연된 실패" });
    assert.equal(await store.complete(10, "basic", "new", [{ rgnCd: "011" }]), "saved");
    const { rows: [incomplete] } = await pool.query(stateSql);
    assert.equal(incomplete.payload, '{"rgnCd":"011"}');
    assert.equal(incomplete.version, null);
    assert.equal((await pool.query("SELECT reference_date FROM business_collection WHERE kind = 'women'")).rows[0].reference_date, "20261127");

    // 서로 다른 추천 유형 완료가 병렬 호출돼도 마지막 커밋의 원본이 발급 해시와 일치한다.
    assert.deepEqual(await Promise.all([
      store.complete(10, "industry", "new", [{ indstrytyCd: "001" }]),
      store.complete(10, "product", "new", []),
      store.complete(10, "sanction", "new", []),
    ]), ["saved", "saved", "saved"]);
    const { rows: [issued] } = await pool.query(stateSql);
    assert.match(issued.version, /^[0-9a-f]{64}$/);
    assert.equal(issued.version, issued.digest);

    // 테스트 트리거로 추천 버전 쓰기만 거부해 원본을 저장한 뒤 오류가 나는 상황을 만든다.
    await pool.query(`
      CREATE FUNCTION reject_recommendation_version() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '추천 버전 저장 실패';
      END;
      $$;
      CREATE TRIGGER reject_recommendation_version BEFORE UPDATE OF recommendation_data_version ON businesses
      FOR EACH ROW EXECUTE FUNCTION reject_recommendation_version();
    `);
    // SMPP는 버전 갱신을 시도하지 않고 다른 유형의 종료 상태와 무관하게 커밋된다.
    assert.equal(await store.complete(10, "women", "new", [{ certSeCode: "03" }]), "saved");
    assert.equal((await pool.query(stateSql)).rows[0].version, issued.version);

    // 만료된 상태를 이어받아 같은 기본 원본을 저장하면 추천 컬럼을 다시 쓰지 않는다.
    now = 3_000;
    assert.equal((await claim("same", 4_000, "20261128", true)).length, 7);
    assert.equal(await store.complete(10, "basic", "same", [{ rgnCd: "011" }]), "saved");
    assert.equal((await pool.query(stateSql)).rows[0].version, issued.version);

    // 변경된 기본 원본의 해시 쓰기가 실패하면 원본, 완료 상태와 두 버전이 모두 복원된다.
    now = 4_000;
    assert.equal((await claim("changed", 5_000, "20261129", true)).length, 7);
    const { rows: [before] } = await pool.query(stateSql);
    await assert.rejects(store.complete(10, "basic", "changed", [{ rgnCd: "026" }]), /추천 버전 저장 실패/);
    assert.deepEqual((await pool.query(stateSql)).rows[0], before);

    // 실패 기록은 기본 유형의 진단만 남기고 다른 추천 유형은 독립적으로 완료한다.
    await store.fail(10, "basic", "changed", { name: "Error", message: "추천 버전 저장 실패" });
    assert.equal(await store.complete(10, "sanction", "changed", []), "saved");
    const { rows: [failed] } = await pool.query(stateSql);
    assert.equal(failed.status, "failed");
    assert.equal(failed.payload, before.payload);
    assert.equal(failed.version, before.version);

    // 실패 원인을 제거하면 다른 유형이 아직 실행 중이어도 실패한 기본 유형만 다시 선점할 수 있다.
    await pool.query("DROP TRIGGER reject_recommendation_version ON businesses");
    assert.deepEqual(await claim("retry", 5_000, "20261129"), ["basic"]);
    assert.equal(await store.complete(10, "basic", "retry", [{ rgnCd: "026" }]), "saved");
    const { rows: [retried] } = await pool.query(stateSql);
    assert.equal(retried.payload, '{"rgnCd":"026"}');
    assert.notEqual(retried.version, before.version);
    assert.equal(retried.version, retried.digest);
  } finally {
    // 실패 시에도 격리 DB 삭제 전에 모든 연결을 반환한다.
    await pool.end();
  }
}

// 이전 SQLite의 실행권 만료 회귀에 추천 버전 저장 실패와 최신 원본 검증을 추가한다.
test("PostgreSQL 추천 버전 쓰기 실패를 롤백하고 유효 실행권만 저장한다", { skip: !testUrl }, verifyRecommendationRollback);

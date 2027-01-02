// 실제 저장소와 프로젝트 마이그레이션으로 추천 데이터의 원자성을 검증한다.
require("../../../scripts/register-project-typescript.cjs");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Pool } = require("pg");
const { setTimeout: delay } = require("node:timers/promises");
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");
const { openG2bRepository } = require("../../../src/server/g2b/repository/collection-repository");
const { openInterests } = require("../../../src/server/g2b/repository/interests");
const { noticeFields } = require("../../../src/server/g2b/repository/notice-list");

// 유효한 공고의 수집 시점과 루프백 검증 연결을 사용한다.
const stamp = "2026-01-02T00:00:00Z";
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 정상 입찰공고와 추천 제한이 있는 원본 목록을 구성한다.
 * @param {string} number 공고번호.
 * @param {string} revision 세 자리 공고차수.
 * @param {string} status 정상·수정·취소를 표시하는 원본 코드.
 * @returns {object} 실제 저장소의 입력 공고.
 */
function notice(number, revision = "000", status = "공400001") {
  // 같은 추천 조건으로 반복 저장할 수 있는 합성 공고를 반환한다.
  return { number, revision, collectedAt: stamp, title: number, payload: {
    dmItemMap: { bidPbancNo: number, bidPbancOrd: revision, pbancSttsCd: status, prcmBsneSeCd: "01",
      stdCtrtMthdCd: "계030002", rgnLmtYn: "Y", rgnLmtCn: "[서울특별시]", lcnsLmtYn: "Y",
      bofcBdngPrmsYn: "N", bidQlfcRegDt: "2026-01-02 12:30:00", mnftrItemLmtYn: "Y",
      itemClsfBdngLmtAtrbCd: "01" },
    dmItemList1: [{ endDtNm: "BIDPBANC_SLPRRCPTDDLNDT", endDt: "2026-01-03 12:30:00" }],
    dmItemLmtList1: [{ bidLmtUntyCd: "0100000000" }, { bidLmtUntyCd: "1215000000" }, { bidLmtUntyCd: "bad" }],
    dmItemLmtList2: [{ lmtGupSqno: "01", bidLmtUntyCd: "0002" }, { lmtGupSqno: "01", bidLmtUntyCd: "0004" },
      { lmtGupSqno: "02", bidLmtUntyCd: "0005" }],
    dmLcnsLmtPrmsIntpList: [{ bidLmtUntyCd: "0002", bidPrmsIntpCd: "0003" }, { bidLmtUntyCd: "0002", bidPrmsIntpCd: "0007" }],
    dmItemItemList: [{ dtlsPrnmNo: "0012345678" }],
    dmEtpsGrpList: [{ bzmnRegNo: "0012345678" }],
  } };
}

/** 공고 유형별 원본 분기, 업종 논리 관계와 날짜·지역·물품 코드 보존을 검증한다. */
function verifyFields() {
  // 일반 상세에서 검색 마감과 자격등록 마감이 분리되고 선행 0이 유지되는지 확인한다.
  const normal = JSON.parse(noticeFields(JSON.stringify(notice("NORMAL"))));
  assert.equal(normal.deadline, "2026-01-03 12:30:00");
  assert.equal(normal.qualificationDeadline, "2026-01-02 12:30:00");
  assert.equal(normal.recommendationVersion, 1);
  assert.equal(normal.noticeStatusCode, "공400001");
  assert.equal(normal.contractMethodCode, "계030002");
  assert.equal(normal.regionLimited, "Y");
  assert.equal(normal.branchBiddingAllowed, "N");
  assert.equal(normal.licenseLimited, "Y");
  assert.equal(normal.itemClassificationRestriction, "01");
  assert.equal(normal.manufacturingItemLimited, "Y");
  assert.deepEqual(normal.purchaseItemCodes, ["0012345678"]);
  assert.deepEqual(normal.eligibleRegionCodes, ["01", "12150"]);
  assert.equal(normal.eligibleRegionCodeState, "incomplete");
  assert.deepEqual(normal.licenseGroups.anyOf, [
    { group: "01", allOf: [{ restricted: "0002", permitted: ["0003", "0007"] }, { restricted: "0004", permitted: [] }] },
    { group: "02", allOf: [{ restricted: "0005", permitted: [] }] },
  ]);
  // 외자·리스·비축의 전용 맵에서는 동일한 품목 필드와 날짜 원본을 읽는다.
  const dedicated = JSON.parse(noticeFields(JSON.stringify({ payload: {
    dlBidPbancM: { prcmBsneSeCd: "12", bidQlfcRegDt: "20260102", bidQlfcRegDtTime: "12:30:00" },
    dlBidPbancItemL: [{ dtlsPrnmNo: "0000123400" }],
    catalogItemPages: [{ dlBidPbancItemL: [{ dtlsPrnmNo: "0000123401" }] }],
  } })));
  assert.deepEqual(dedicated.purchaseItemCodes, ["0000123400", "0000123401"]);
  assert.equal(dedicated.noticeStatusCode, null);
  assert.equal(dedicated.qualificationDeadline, "2026-01-02 12:30:00");
  // 기타 공고는 다른 맵에서 상태를 읽고 없는 제한 목록을 정상 누락으로 표시한다.
  const etc = JSON.parse(noticeFields(JSON.stringify({ payload: { dlUntyBidPbancM: { pbancSttsCd: "공400003" } } })));
  assert.equal(etc.noticeStatusCode, "공400003");
  assert.equal(etc.eligibleRegionCodeState, "missing");
  // 민간은 참가자격 일정과 전용 지역·업종 키를 사용한다.
  const privateNotice = JSON.parse(noticeFields(JSON.stringify({ payload: { result: {
    bidPbancMap: { pbancSttsCd: "공400002", rgnLmtYn: "Y" }, pbancOrgMap: { bidQlfcRegDt: "2026-01-02 15:45" },
    bidLmtRgnList: [{ sbxBidLmtUntyCd: "1215000000" }],
    bidLmtIntpList: [{ sbxBidLmtUntyCd: "0002" }],
    dmLcnsLmtPrmsIntpList: [{ bidLmtUntyCd: "0002", bidPrmsIntpCd: "0003" }],
  } } })));
  assert.equal(privateNotice.qualificationDeadline, "2026-01-02 15:45:00");
  assert.deepEqual(privateNotice.eligibleRegionCodes, ["12150"]);
  assert.deepEqual(privateNotice.licenseGroups.anyOf, [{ group: null, allOf: [{ restricted: "0002", permitted: ["0003"] }] }]);
  // 공사 전용 지역 제한과 기술용역 전용 업종 제한을 각각 의미가 같은 원본 목록에서 읽는다.
  const construction = JSON.parse(noticeFields(JSON.stringify({ payload: {
    dmItemMap: { prcmBsneSeCd: "07" }, dmItemList5: [{ bidLmtUntyCd: "1100000000" }],
    dmItemList7: [{ bidLmtUntyCd: "0002" }],
  } })));
  assert.deepEqual(construction.eligibleRegionCodes, ["11"]);
  const technical = JSON.parse(noticeFields(JSON.stringify({ payload: {
    dmItemMap: { prcmBsneSeCd: "05" }, dmRgnLmtList: [{ bidLmtUntyCd: "1215000000" }],
    dmLcnsLmtList: [{ lmtGupSqno: "02", bidLmtUntyCd: "0007" }],
  } })));
  assert.deepEqual(technical.eligibleRegionCodes, ["12150"]);
  assert.deepEqual(technical.licenseGroups.anyOf, [{ group: "02", allOf: [{ restricted: "0007", permitted: null }] }]);
}

// PostgreSQL 연결이 없어도 원본 유형별 가공 로직을 검증한다.
test("업무별 추천용 데이터를 가공한다", verifyFields);

/**
 * 원본·목록·지역 키, 발급, 이전 결과 삭제 및 실패 롤백을 격리 DB에서 확인한다.
 * @param {import("node:test").TestContext} t 테스트 DB 정리 컨텍스트.
 * @throws 마이그레이션, 저장 또는 결과 검증에 실패하면 오류를 전달한다.
 */
async function verifyStorage(t) {
  // 운영과 분리된 DB에 실제 마이그레이션과 공고 저장소를 연결한다.
  const pool = new Pool({ connectionString: await createPostgresTestDatabase(t, testUrl) });
  const db = new G2bDatabase(new PostgresDatabase(pool));
  const store = openG2bRepository(db);
  try {
    // 이전 형식의 원본·검색값이 남아 있는 동안 목록 번호도 미발급 상태인지 확인한다.
    const old = notice("REC");
    await pool.query("INSERT INTO notices VALUES ($1, $2, $3, $4, $5)", [
      old.number, old.revision, old.collectedAt, JSON.stringify(old), JSON.stringify({ usable: 1, fields: { regions: ["서울특별시"] } }),
    ]);
    assert.equal((await pool.query("SELECT change_version FROM g2b_notice_list WHERE number = 'REC'")).rows[0].change_version, null);
    // 정상 재수집에서 처음 발급하고 목록과 역색인의 원본 값이 일치하는지 확인한다.
    assert.equal(await store.save(old), true);
    const projected = await pool.query("SELECT n.change_version AS source, l.change_version AS projection, n.query_data::jsonb->'fields' AS source_fields, l.fields::jsonb AS list_fields FROM notices n JOIN g2b_notice_list l USING (number, revision) WHERE n.number = 'REC'");
    assert.equal(projected.rows[0].source, "1");
    assert.equal(projected.rows[0].projection, "1");
    assert.deepEqual(projected.rows[0].source_fields, projected.rows[0].list_fields);
    assert.deepEqual((await pool.query("SELECT kind, region FROM g2b_notice_region_keys WHERE number = 'REC' ORDER BY kind, region")).rows, [
      { kind: "1", region: "서울특별시" }, { kind: "2", region: "01" }, { kind: "2", region: "12150" },
    ]);
    // 동일 추천 입력과 추천에 무관한 제목은 번호를 유지하고 오래된 정상 응답은 쓰기를 생략한다.
    assert.equal(await store.save({ ...old, title: "수정 제목", collectedAt: "2026-01-03T00:00:00Z" }), true);
    assert.equal(await store.save(old), false);
    assert.equal((await pool.query("SELECT last_version FROM g2b_notice_change_counter")).rows[0].last_version, "1");
    // 코드만 바뀐 목록에서도 새 역색인이 추가되고 이전 코드가 제거되는지 확인한다.
    const changed = notice("REC");
    changed.collectedAt = "2026-01-04T00:00:00Z";
    changed.payload.dmItemLmtList1 = [{ bidLmtUntyCd: "2600000000" }];
    await store.save(changed);
    assert.deepEqual((await pool.query("SELECT region FROM g2b_notice_region_keys WHERE number = 'REC' AND kind = 2")).rows, [{ region: "26" }]);
    // 좋아요, 다른 차수, 다른 공고를 보존하는지 확인할 자료를 준비한다.
    await store.save(notice("REC", "002"));
    await store.save(notice("OTHER"));
    await pool.query("INSERT INTO auth_users (id, email, nickname) VALUES ('rec-like', 'rec@example.test', '테스트')");
    const interests = openInterests(db);
    const liked = { type: "notices", number: "REC", revision: "000" };
    assert.equal(await interests.add("rec-like", liked), true);
    await pool.query("INSERT INTO businesses (id, registration_number) VALUES (111, '0000000111'), (112, '0000000112')");
    // 사업자별 추천 행을 만든 뒤 중복 키 및 두 외래키를 검증한다.
    const insert = "INSERT INTO recommendation_results SELECT $1, $2, $3, 40, now(), now(), '{}'::jsonb";
    await pool.query(insert, [111, "REC", "000"]);
    await pool.query(insert, [112, "REC", "000"]);
    await pool.query(insert, [111, "REC", "002"]);
    await pool.query(insert, [111, "OTHER", "000"]);
    await assert.rejects(pool.query(insert, [111, "REC", "000"]), { code: "23505" });
    await assert.rejects(pool.query(insert, [999, "REC", "000"]), { code: "23503" });
    await assert.rejects(pool.query(insert, [111, "REC", "999"]), { code: "23503" });
    // 가공 단계에서 예외가 생겨도 기존 정상 저장 데이터와 전역 번호가 유지된다.
    const invalid = notice("REC", "000");
    invalid.payload.dmItemMap.invalid = 1n;
    await assert.rejects(store.save(invalid), TypeError);
    assert.deepEqual(await store.findUsableNotice(changed), changed);
    // 각 DB 단계에 독립된 실패를 주입하고 롤백 뒤에는 다음 공고 처리가 가능한지 확인한다.
    const faultTables = [
      ["g2b_notice_change_counter", "UPDATE"],
      ["notices", "INSERT"],
      ["g2b_notice_list", "INSERT"],
      ["g2b_notice_region_keys", "INSERT"],
    ];
    await pool.query(`CREATE FUNCTION reject_rec_write() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION '테스트 공고 쓰기 실패'; END; $$`);
    for (const [table, event] of faultTables) {
      // 동일한 실패를 네 저장 지점에 하나씩 적용하고 신규 차수의 흔적이 없는지 확인한다.
      await pool.query(`CREATE TRIGGER reject_rec_write BEFORE ${event} ON ${table}
        FOR EACH ROW EXECUTE FUNCTION reject_rec_write()`);
      await assert.rejects(store.save(notice("REC", "001", "공400003")), /테스트 공고 쓰기 실패/);
      await pool.query(`DROP TRIGGER reject_rec_write ON ${table}`);
      assert.equal((await pool.query("SELECT last_version FROM g2b_notice_change_counter")).rows[0].last_version, "4");
      assert.equal((await pool.query("SELECT * FROM notices WHERE number = 'REC' AND revision = '001'")).rowCount, 0);
      assert.deepEqual(await store.findUsableNotice(changed), changed);
      assert.equal((await pool.query("SELECT * FROM recommendation_results")).rowCount, 4);
    }
    // 추천 삭제가 실패하면 번호 발급, 원본, 목록과 지역 키도 함께 롤백하는지 확인한다.
    await pool.query(`CREATE FUNCTION reject_rec_delete() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION '테스트 추천 삭제 실패'; END; $$;
      CREATE TRIGGER reject_rec_delete BEFORE DELETE ON recommendation_results
      FOR EACH ROW EXECUTE FUNCTION reject_rec_delete();`);
    const correction = notice("REC", "001", "공400002");
    await assert.rejects(store.save(correction), /테스트 추천 삭제 실패/);
    assert.equal((await pool.query("SELECT last_version FROM g2b_notice_change_counter")).rows[0].last_version, "4");
    for (const table of ["notices", "g2b_notice_list", "g2b_notice_region_keys"]) {
      assert.equal((await pool.query(`SELECT * FROM ${table} WHERE number = 'REC' AND revision = '001'`)).rowCount, 0);
    }
    assert.equal((await pool.query("SELECT * FROM recommendation_results")).rowCount, 4);
    // 실패 원인을 제거해 재시도하면 발급 번호와 이전 추천 삭제가 정상 반영된다.
    await pool.query("DROP TRIGGER reject_rec_delete ON recommendation_results");
    assert.equal(await store.save(correction), true);
    assert.equal((await pool.query("SELECT change_version FROM notices WHERE number = 'REC' AND revision = '001'")).rows[0].change_version, "5");
    assert.deepEqual((await pool.query("SELECT number, revision FROM recommendation_results ORDER BY number, revision")).rows, [
      { number: "OTHER", revision: "000" }, { number: "REC", revision: "002" },
    ]);
    assert.equal(await interests.has("rec-like", liked), true);
    assert.equal((await pool.query("SELECT * FROM notices WHERE number = 'REC' AND revision = '000'")).rowCount, 1);
    // 동일 키·서로 다른 공고를 함께 저장해 중복 발급 없이 마지막 두 번호를 받는지 확인한다.
    await Promise.all([store.save(notice("CON-A")), store.save(notice("CON-A")), store.save(notice("CON-B"))]);
    assert.deepEqual((await pool.query("SELECT change_version FROM notices WHERE number LIKE 'CON-%' ORDER BY change_version")).rows,
      [{ change_version: "6" }, { change_version: "7" }]);
    // 첫 트랜잭션이 커밋하기 전에는 다음 번호를 발급하거나 원본을 노출할 수 없는지 확인한다.
    const firstSaved = Promise.withResolvers();
    const releaseCommit = Promise.withResolvers();
    /**
     * 첫 공고의 쓰기를 완료한 뒤 테스트가 해제할 때까지 트랜잭션을 유지한다.
     * @returns 첫 공고 원본을 반영한 작업의 완료 상태.
     */
    async function holdFirstCommit() {
      await store.save(notice("ORDER-A"));
      firstSaved.resolve();
      await releaseCommit.promise;
    }
    const first = db.transaction(holdFirstCommit);
    let second;
    try {
      // 먼저 발급한 작업이 잠금을 보유하는 동안 두 번째 작업을 독립 연결에서 시작한다.
      await Promise.race([firstSaved.promise, first]);
      second = store.save(notice("ORDER-B"));
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        // 두 번째 작업이 실제 관리 행 잠금을 기다리는지 관찰한다.
        const { rows } = await pool.query(`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%UPDATE g2b_notice_change_counter%'
        ) AS waiting`);
        waiting = rows[0].waiting;
        if (!waiting) await delay(10);
      }
      assert.equal(waiting, true);
      assert.equal((await pool.query("SELECT * FROM notices WHERE number LIKE 'ORDER-%'")).rowCount, 0);
    } finally {
      // 단언이 실패해도 첫 번째 작업을 풀어 연결 정리 중에 교착되지 않도록 한다.
      releaseCommit.resolve();
      await Promise.all([first, second]);
    }
    // 커밋된 두 공고의 번호가 발급 순서와 일치하는지 확인한다.
    assert.deepEqual((await pool.query("SELECT number, change_version FROM notices WHERE number LIKE 'ORDER-%' ORDER BY change_version")).rows,
      [{ number: "ORDER-A", change_version: "8" }, { number: "ORDER-B", change_version: "9" }]);
    // 사업자 삭제와 원본 공고 삭제의 CASCADE, 지역 키 정리를 검증한다.
    await pool.query(insert, [112, "REC", "002"]);
    await pool.query("DELETE FROM businesses WHERE id = 112");
    assert.equal((await pool.query("SELECT * FROM recommendation_results WHERE business_id = 112")).rowCount, 0);
    await pool.query("DELETE FROM notices WHERE number = 'OTHER'");
    assert.equal((await pool.query("SELECT * FROM recommendation_results WHERE number = 'OTHER'")).rowCount, 0);
    assert.equal((await pool.query("SELECT * FROM g2b_notice_region_keys WHERE number = 'OTHER'")).rowCount, 0);
    // 재공고는 이전 추천을 유지하고 정상 취소는 같은 번호의 이전 추천만 삭제한다.
    await pool.query(insert, [111, "REC", "000"]);
    await store.save(notice("REC", "003", "공400004"));
    assert.equal((await pool.query("SELECT * FROM recommendation_results WHERE number = 'REC'")).rowCount, 2);
    await store.save(notice("REC", "004", "공400003"));
    assert.equal((await pool.query("SELECT * FROM recommendation_results WHERE number = 'REC'")).rowCount, 0);
    // 지명업체와 공동도급 원본·가공 변경이 각각 실제 번호 발급을 일으키는지 확인한다.
    const duty = notice("DUTY");
    Object.assign(duty.payload.dmItemMap, { prcmBsneSeCd: "07", rgnDutyJintSyddYn: "Y", rgnDutyJintSyddRt: "49",
      odn1DutyLgdngCd: "1100000000", odn1DutyLgdngNm: "서울특별시" });
    await store.save(duty);
    duty.payload.dmEtpsGrpList[0].bzmnRegNo = "0098765432";
    await store.save(duty);
    duty.payload.dmItemMap.rgnDutyJintSyddRt = "50";
    await store.save(duty);
    duty.payload.dmItemMap.odn1DutyLgdngCd = "2600000000";
    duty.payload.dmItemMap.odn1DutyLgdngNm = "부산광역시";
    await store.save(duty);
    const { rows: [dutyResult] } = await pool.query("SELECT change_version, query_data::jsonb->'odnDutyLgdngList' AS regions FROM notices WHERE number = 'DUTY'");
    assert.equal(dutyResult.change_version, "15");
    assert.equal(dutyResult.regions.length, 1);
  } finally {
    // 검증 DB가 삭제되기 전에 앱과 검증에 사용한 접속을 종료한다.
    await pool.end();
  }
}

// 루프백 환경이 명시된 경우 통합 저장 및 실패 검증을 실행한다.
test("추천 원본·목록·역색인·변경 번호와 이전 결과 삭제를 함께 저장한다", { skip: !testUrl }, verifyStorage);

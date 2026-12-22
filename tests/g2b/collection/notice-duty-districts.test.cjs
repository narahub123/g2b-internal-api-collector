// 수집 모듈과 같은 TypeScript 해석 경로에서 가공 함수와 저장 진입점을 검증한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");
const { buildLegalDistrictLookup, buildOdnDutyLgdngList } = require("../../../src/entities/notice/model/duty-legal-districts");
const { noticeQueryData } = require("../../../src/server/g2b/repository/query-data");

// 존재 코드와 폐지 코드를 함께 준비해 누락값 보완에 사용할 행을 구별한다.
const lookup = buildLegalDistrictLookup([
  { code: "0111111111", name: "서울특별시", status: "존재" },
  { code: "2200000000", name: "부산광역시", status: "존재" },
  { code: "3300000000", name: "폐지 지역", status: "폐지" },
]);

/**
 * 공사 상세의 지역 필드만 사례마다 교체할 수 있는 저장용 원본을 구성한다.
 * @param {string} number 사례를 구별하는 공고번호.
 * @param {object} regions 상세 원본에 덮어쓸 지역 또는 적용 조건.
 * @returns {object} 가공과 저장에 같은 형태로 전달할 공고.
 */
function notice(number, regions = {}) {
  // 식별자와 업무코드를 실제 저장 경로가 읽는 상세 맵에 함께 넣는다.
  return {
    number, revision: "000", collectedAt: "2026-01-02T00:00:00Z", title: "지역의무공동도급 공고",
    payload: { dmItemMap: { bidPbancNo: number, bidPbancOrd: "000", prcmBsneSeCd: "07", rgnDutyJintSyddYn: "Y", ...regions } },
  };
}

/** 지역 개수와 슬롯 순서에 관계없이 전체 지역명 순서로 가공되는지 확인한다. */
test("지역의무공동도급 지역을 통합하고 존재하는 사전 행으로 보완한다", function verifyRegionMerge() {
  // 전체 문자열은 코드만 있는 부산, 선행 0이 있는 서울, 전체 이름 전용 지역을 포함한다.
  const original = notice("MERGE", {
    odn1DutyLgdngCd: " 0111111111 ",
    odn1DutyLgdngNm: " 서울특별시 ",
    odn2DutyLgdngCd: "2200000000",
    odn3DutyLgdngCd: "3300000000",
    odnDutyLgdngNm: "[부산광역시][대구광역시][][서울특별시][광주광역시][부산광역시][폐지 지역]",
  });
  // 전체 이름 순서, 일치값 보완, 폐지 코드 제외, 마지막에 붙는 미연결 코드를 확인한다.
  assert.deepEqual(buildOdnDutyLgdngList(original, lookup), [
    { code: "2200000000", name: "부산광역시" },
    { code: null, name: "대구광역시" },
    { code: "0111111111", name: "서울특별시" },
    { code: null, name: "광주광역시" },
    { code: null, name: "폐지 지역" },
    { code: "3300000000", name: null },
  ]);
  // 이름에서 코드, 코드에서 이름을 찾으면서 원본의 두 값이 있으면 그대로 보존한다.
  assert.deepEqual(buildOdnDutyLgdngList(notice("LOOKUP", {
    odn1DutyLgdngNm: "서울특별시",
    odn2DutyLgdngCd: "2200000000",
    odn3DutyLgdngCd: "3300000000",
    odn3DutyLgdngNm: "원본 지역명",
  }), lookup), [
    { code: "0111111111", name: "서울특별시" },
    { code: "2200000000", name: "부산광역시" },
    { code: "3300000000", name: "원본 지역명" },
  ]);
  // 가공 과정에서 표시용 원본 문자열을 수정하지 않는다.
  assert.equal(original.payload.dmItemMap.odnDutyLgdngNm, "[부산광역시][대구광역시][][서울특별시][광주광역시][부산광역시][폐지 지역]");
});

/** 사전이 없어도 조회용 JSON이 빈 배열과 대상 외 공고를 구별하는지 확인한다. */
test("조회용 JSON은 사전 없이 원본 지역을 보존하고 대상 외에는 키를 생략한다", function verifyQueryData() {
  // 사전이 없는 호출과 유효한 지역 정보가 없는 수집을 각각 확인한다.
  assert.deepEqual(JSON.parse(noticeQueryData(notice("ORIGINAL", { odn1DutyLgdngCd: "0111111111" }), true)).odnDutyLgdngList,
    [{ code: "0111111111", name: null }]);
  assert.deepEqual(JSON.parse(noticeQueryData(notice("EMPTY", { odnDutyLgdngNm: "[ ]" }), true)).odnDutyLgdngList, []);
  // 업무구분이나 지역의무공동도급 조건 중 하나라도 다르면 키를 추가하지 않는다.
  assert.equal(Object.hasOwn(JSON.parse(noticeQueryData(notice("OTHER", { prcmBsneSeCd: "01" }), true)), "odnDutyLgdngList"), false);
  assert.equal(Object.hasOwn(JSON.parse(noticeQueryData(notice("NO", { rgnDutyJintSyddYn: "N" }), true)), "odnDutyLgdngList"), false);
});

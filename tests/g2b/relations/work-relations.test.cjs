const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");

/** 공고 원본의 직접 참조만 추출하고 확인된 개찰차수를 연결한다. */
test("공고 관계 추출은 정확한 차수와 업무 키를 보존한다", () => {
  // 일반 공고의 관련 공고 필드와 이미 검증된 계약 키를 준비한다.
  const { noticeRelations } = require("../../../src/server/g2b/repository/work-relations");
  const keys = noticeRelations({
    payload: { dmItemMap: { relaPbancNo: "R24BK00000001-003", bfSpecRegNo: "SPEC" } },
    contracts: [{ number: "CONTRACT", revision: "01" }],
  }, ["002"]);
  // 원본 근거와 별도로 확인한 개찰차수를 각각 유지한다.
  assert.deepEqual(keys.map(({ section, number, revision, openingRevision }) => [section, number, revision, openingRevision]), [
    ["prior-specs", "SPEC", undefined, undefined],
    ["notices", "R24BK00000001", "003", undefined],
    ["contracts", "CONTRACT", "01", undefined],
    ["opening-results", undefined, undefined, "002"],
  ]);
});

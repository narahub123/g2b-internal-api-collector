// 공통 문서구분 명칭을 실제 프로젝트 변환기로 검사한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");
const {
  NOTICE_ATTACHMENT_KIND_CODES,
  getNoticeAttachmentKindName,
} = require("../../../src/shared/model/g2b/attachment-kind-codes");

/** 공통 문서구분 코드의 기본 명칭과 보충 명칭이 동일한지 검증한다. */
test("공통 문서구분 코드는 동일한 표시 명칭을 반환한다", function verifyAttachmentKindNames() {
  const cases = [
    ["첨020297", "공고서(원본)"],
    ["첨020417", "공고서(변환본)"],
    ["첨020033", "규격서"],
    ["첨020066", "제안요청서"],
    ["첨020298", "내역서"],
    ["첨020299", "영문요약서"],
    ["첨020300", "과업지시서"],
    ["첨020301", "설계지침서"],
    ["첨020329", "최종제안요청서 교부안내서"],
    ["첨020330", "최종제안요청서"],
    ["첨020109", "기타"],
  ];

  // 등록된 전체 코드와 표시 명칭을 확인한다.
  assert.equal(NOTICE_ATTACHMENT_KIND_CODES.length, cases.length);
  for (const [code, expected] of cases) {
    assert.equal(getNoticeAttachmentKindName(code), expected);
    assert.equal(getNoticeAttachmentKindName(code, false), expected);
    assert.equal(getNoticeAttachmentKindName(code, true), expected);
  }
});

/** 미등록 코드와 빈 문서구분 코드의 기존 반환값을 검증한다. */
test("공통 문서구분에 없는 코드와 빈 값은 기존 방식으로 처리한다", function verifyUnknownAttachmentKindNames() {
  // 등록되지 않은 코드는 원본 코드를 반환한다.
  assert.equal(getNoticeAttachmentKindName("첨029999"), "첨029999");
  assert.equal(getNoticeAttachmentKindName("첨029999", true), "첨029999");

  // 문서구분 코드가 없으면 빈 문자열을 반환한다.
  assert.equal(getNoticeAttachmentKindName(""), "");
  assert.equal(getNoticeAttachmentKindName(null), "");
  assert.equal(getNoticeAttachmentKindName(undefined), "");
});

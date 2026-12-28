const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { createElement } = require("react");
const { NoticeTable } = require("../../../src/entities/notice/ui/NoticeTable");

/** 별도 정렬 설정이 없는 표의 기본 가로·세로 정렬을 확인한다. */
test("공통 공고 표는 기본적으로 가운데 정렬한다", async () => {
  const markup = await renderMarkup(
    createElement(NoticeTable, {
      title: "투찰가능한업종",
      columns: ["업종코드", "업종명"],
      rows: [[{ value: "0001" }, { value: "일반건설업" }]],
    }),
  );

  // 순번 열을 포함한 표의 기본 가로·세로 정렬과 데이터 열의 정렬을 확인한다.
  assert.match(markup, /<table[^>]*class="[^"]*text-center[^"]*"/);
  assert.match(markup, /<tr\b[^>]*class="[^"]*\balign-middle\b[^"]*"/);
  assert.match(
    markup,
    /<th[^>]*class="[^"]*text-center[^"]*"[^>]*>업종코드<\/th>/,
  );
  assert.match(
    markup,
    /<th[^>]*class="[^"]*text-center[^"]*"[^>]*>업종명<\/th>/,
  );
  assert.match(
    markup,
    /<td[^>]*class="[^"]*text-center[^"]*"[^>]*><div[^>]*>0001<\/div><\/td>/,
  );
  assert.match(
    markup,
    /<td[^>]*class="[^"]*text-center[^"]*"[^>]*><div[^>]*>일반건설업<\/div><\/td>/,
  );
});

/** 같은 열에서도 헤더와 본문의 정렬을 독립적으로 지정할 수 있는지 확인한다. */
test("공통 공고 표는 헤더와 본문의 열별 정렬을 독립적으로 적용한다", async () => {
  const markup = await renderMarkup(
    createElement(NoticeTable, {
      title: "정렬 확인",
      columns: ["항목", "금액"],
      rows: [[{ value: "항목명" }, { value: "1000" }]],
      columnAlignments: [
        { header: "right", body: "left" },
        { header: "left", body: "right" },
      ],
    }),
  );

  // 헤더와 본문에 서로 다른 정렬 방향이 적용되는지 확인한다.
  assert.match(markup, /<th[^>]*class="[^"]*text-right[^"]*"[^>]*>항목<\/th>/);
  assert.match(markup, /<th[^>]*class="[^"]*text-left[^"]*"[^>]*>금액<\/th>/);
  assert.match(
    markup,
    /<td[^>]*class="[^"]*text-left[^"]*"[^>]*><div[^>]*>항목명<\/div><\/td>/,
  );
  assert.match(
    markup,
    /<td[^>]*class="[^"]*text-right[^"]*"[^>]*><div[^>]*>1000<\/div><\/td>/,
  );
});

/** 기존 오른쪽 정렬을 유지하고 명시적인 열별 정렬을 우선하는지 확인한다. */
test("공통 공고 표는 기존 오른쪽 정렬과 열별 정렬의 우선순위를 유지한다", async () => {
  const markup = await renderMarkup(
    createElement(NoticeTable, {
      title: "정렬 우선순위 확인",
      columns: ["기존 금액", "지정 금액"],
      rows: [
        [
          { value: "1000", alignRight: true },
          { value: "2000", alignRight: true },
        ],
      ],
      columnAlignments: [{}, { body: "left" }],
    }),
  );

  // 기존 셀 정렬과 명시적으로 지정한 열별 정렬을 확인한다.
  assert.match(
    markup,
    /<td[^>]*class="[^"]*text-right[^"]*"[^>]*><div[^>]*>1000<\/div><\/td>/,
  );
  assert.match(
    markup,
    /<td[^>]*class="[^"]*text-left[^"]*"[^>]*><div[^>]*>2000<\/div><\/td>/,
  );
});

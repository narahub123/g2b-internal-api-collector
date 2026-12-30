const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { createElement } = require("react");
const { NoticeTable } = require("../../../src/entities/notice/ui/NoticeTable");
// 공고 원본을 실제 상세와 같은 표 모델로 변환한다.
const { getNoticeDisplay } = require("../../../src/entities/notice/model/notice-display");

/**
 * 표의 각 행에서 셀 순서, 내용, 가로·세로 병합을 추출한다.
 * @param markup 헤더 또는 본문의 HTML.
 * @returns 표시 순서상의 행별 셀 정보.
 */
function readRows(markup) {
  // 원래 표시 순서대로 헤더와 데이터 셀을 순회한다.
  return Array.from(markup.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs), ([, row]) =>
    Array.from(row.matchAll(/<t[hd]\b([^>]*)>(.*?)<\/t[hd]>/gs), ([, attributes, value]) => [
      value.replace(/<[^>]+>/g, ""),
      Number(/colSpan="(\d+)"/i.exec(attributes)?.[1] ?? 1),
      Number(/rowSpan="(\d+)"/i.exec(attributes)?.[1] ?? 1),
    ]),
  );
}

/** 대상 업무와 원본 그리드별로 헤더 및 본문 병합과 데이터 표시를 검증한다. */
test("구매대상물품 표는 대상 업무의 원본 열을 두 행으로 렌더링한다", async function verifyPurchaseItemLayouts() {
  // 소수 자릿수, 자체물품의 두 필드, 합성 납품기한 및 의도적으로 비운 규격을 검증한다.
  const item = {
    bidClsfNo: "2", dmstUntyGrpNm: "수요처", dtlsPrnmNm: "품명", dlvgdsPlacNm: "납품처",
    prchsDtlItemQty: "1234.50", prchsDtlItemUprc: "1000.250", prchsDtlItemUntValNm: "개",
    prchsDtlItemUntVal: "상자", dtlsPrnmNo: "11111", itemIdnfNo: "22222", dlvgdsTermNody: "30",
    dlvgdsTermDt: "20261231", dlvgdsTermYmd: "20261231", dlvgdsTerm: "기존 납품기한",
    devyCndtNm: "현장인도", iritemClsfNm: "자체품명", iritemClsfNo: "자체번호",
  };
  // 같은 원본 형식을 쓰는 유형도 각 업무에서 독립적으로 구조 적용을 확인한다.
  for (const code of ["01", "03"]) {
    for (const [method, internal, catalog] of [
      ["낙030005", false, false], ["낙030005", true, false],
      ["낙030009", false, false], ["낙030009", true, false],
      ["낙030008", false, false], ["낙030010", false, true],
    ]) {
      // 카탈로그 전용 응답과 일반 품목 배열에서 각각 기존 바인딩을 사용한다.
      const detail = { prcmBsneSeCd: code, scsbdMthdCd: method, iritemClsfNoUseYn: internal ? "Y" : "N" };
      const payload = catalog
        ? { dlBidPbancM: detail, dlBidPbancItemL: [item], catalogItemPages: [{ dlBidPbancItemL: [item] }] }
        : { dmItemMap: detail, [internal ? "dmItrlItemItemList" : "dmItemItemList"]: [item, item] };
      const section = getNoticeDisplay(payload, catalog ? { catalog: true } : undefined)
        .find(({ title }) => title === "구매대상물품");
      // 표시 모델은 수집 페이지의 품목을 헤더 구조와 무관하게 한 건씩 유지한다.
      assert.equal(section.rows.length, 2);
      const markup = await renderMarkup(createElement(NoticeTable, section));
      const header = readRows(/<thead\b[^>]*>(.*?)<\/thead>/s.exec(markup)[1]);
      const body = readRows(/<tbody>(.*?)<\/tbody>/s.exec(markup)[1]);
      // 두 간소화된 그리드는 분류·물품식별번호 독립 열이 없고 납품기한을 한 칸에 표시한다.
      const compact = catalog || method === "낙030008";
      const detailNumber = catalog ? "세부품명번호/물품식별번호" : "세부품명번호";
      assert.deepEqual(header, [
        [["No", 1, 2], ...(compact ? [] : [["분류", 1, 2]]), ["수요기관", 3, 1], ["세부품명", 3, 1],
          ...(internal ? [["자체물품명", 1, 1]] : []), ...(compact ? [] : [["납품일수", 1, 1]]), ["납품장소", 1, 1]],
        ["수량", "단위", "추정단가(원)", detailNumber, ...(compact ? [] : ["물품식별번호"]), "규격",
          ...(internal ? ["자체물품번호"] : []), compact ? "납품기한(일수)" : "납품기한", "인도조건"]
          .map((name) => [name, 1, 1]),
      ]);
      // 병합과 둘째 행에 빈 규격 셀이 유지되는지 확인하고 포맷을 유형별로 비교한다.
      const delivery = catalog ? "2026/12/31 30" : compact ? item.dlvgdsTerm : "2026/12/31";
      const lower = [compact ? "1,235" : "1,234.50", compact ? "상자" : "개",
        "1,000.250", "11111", ...(compact ? [] : ["22222"]), "", ...(internal ? ["자체번호"] : []),
        delivery, "현장인도"].map((value) => [value, 1, 1]);
      assert.deepEqual(body, ["1", "2"].flatMap((number) => [
        [[number, 1, 2], ...(compact ? [] : [["2", 1, 2]]), ["수요처", 3, 1], ["품명", 3, 1],
          ...(internal ? [["자체품명", 1, 1]] : []), ...(compact ? [] : [["30", 1, 1]]), ["납품처", 1, 1]],
        lower,
      ]));
    }
  }
});

/** 같은 제목이어도 제외 유형에는 기존 한 행 구조와 빈 열 숨김을 유지한다. */
test("업무구분 04와 과거 MAS·MSC 구매대상물품 표는 한 행으로 유지한다", async function verifyLegacyPurchaseItems() {
  // 전용 수집 표시가 없는 기존 저장본을 재현해 업무 코드와 낙찰방법을 각각 검사한다.
  for (const [code, method] of [["04", "낙030008"], ["01", "낙030004"], ["03", "낙030031"]]) {
    const section = getNoticeDisplay({
      dmItemMap: { prcmBsneSeCd: code, scsbdMthdCd: method },
      dmItemItemList: [{ dtlsPrnmNm: "품명", prchsDtlItemQty: "1.50" }],
    }).find(({ title }) => title === "구매대상물품");
    // 개별 표의 빈 열을 숨기는 기존 동작과 수량 소수점 형식이 유지되는지 확인한다.
    const markup = await renderMarkup(createElement(NoticeTable, section));
    assert.deepEqual(readRows(markup), [
      [["No", 1, 1], ["세부품명", 1, 1], ["수량", 1, 1]],
      [["1", 1, 1], ["품명", 1, 1], ["1.50", 1, 1]],
    ]);
  }
});

/**
 * 관리자와 사용자 상세가 같은 공통 구매대상물품 표와 빈 목록 숨김을 적용하는지 검증한다.
 * @param t 저장소 조회를 대체하고 테스트 후 원복하는 테스트 컨텍스트.
 */
test("관리자와 사용자 상세에서 구매대상물품 표를 동일하게 표시한다", async function verifyPurchaseItemPages(t) {
  // 실제 저장소 호출만 대체해 양쪽 상세가 한 저장본을 조회하도록 구성한다.
  const repositoryPath = require.resolve("../../../src/server/g2b/repository");
  const originalRepository = require.cache[repositoryPath];
  const key = { number: "R26BK00007775", revision: "000" };
  const payload = {
    dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: "01" },
    dmItemItemList: [{ dtlsPrnmNm: "공통표 품목" }],
  };
  const notice = { ...key, title: "공통표 공고", payload };
  // 저장소 모의 구현은 공고 조회와 수집 실패·관련 자료의 빈 응답만 제공한다.
  require.cache[repositoryPath] = {
    id: repositoryPath, filename: repositoryPath, loaded: true,
    exports: {
      getG2bRepository: () => ({
        find: async () => notice,
        collectionAttempts: { latestNoticeFailure: async () => undefined },
      }),
      getG2bDatabase: () => ({ dialect: "postgres", prepare: () => ({ all: async () => [] }) }),
    },
  };
  // 테스트를 마친 뒤 다른 상세 테스트에 대체 모듈이 남지 않도록 정리한다.
  t.after(() => {
    if (originalRepository) require.cache[repositoryPath] = originalRepository;
    else delete require.cache[repositoryPath];
  });
  // 관리자와 사용자 페이지에서 실제 공통 상세 엘리먼트를 읽는다.
  const { NoticeDetailPage } = require("../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage");
  const { G2bDetailPage } = require("../../../src/_pages/g2b/ui/G2bDetailPage");
  const { cloneElement } = require("react");
  const params = Promise.resolve(key);
  // 품목이 있는 경우와 없는 경우에서 양쪽 표의 마크업을 비교한다.
  for (const expectedRows of [4, 0]) {
    const pages = [
      await NoticeDetailPage({ params }),
      await G2bDetailPage({ section: "notices", params, searchParams: Promise.resolve({}) }),
    ];
    const tables = [];
    // 페이지의 바깥 레이아웃과 관리자 액션을 제외하고 공통 상세 본문을 렌더링한다.
    for (const page of pages) {
      const detail = page.props.children.find((child) => child?.props?.notice);
      const markup = await renderMarkup(cloneElement(detail, { renderActions: undefined }));
      tables.push(/<table\b[^>]*aria-label="구매대상물품"[^>]*>.*?<\/table>/s.exec(markup)?.[0] ?? "");
    }
    // 두 화면의 표 배치가 같으며 빈 배열에는 구매대상물품 표가 나타나지 않는다.
    assert.equal(tables[0], tables[1]);
    assert.equal(readRows(tables[0]).length, expectedRows);
    // 다음 검증에서는 원본 품목 배열이 비어 있는 저장본을 사용한다.
    payload.dmItemItemList = [];
  }
});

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

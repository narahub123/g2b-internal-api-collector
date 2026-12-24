// 프로젝트의 TypeScript 모델과 React 컴포넌트를 테스트에서 읽을 수 있게 한다.
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { createElement } = require("react");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { key, success } = require("../../helpers/g2b-test-fixtures.cjs");
const { collectOpeningPages, openingResultHasMore } =
  require("../../../src/features/collect-g2b/api/opening-result-pages");
const { privateOpeningEndpoint } =
  require("../../../src/entities/opening-result/model/opening-result-api");
const { getOpeningResultDisplay } =
  require("../../../src/entities/opening-result/model/opening-result-display");
const { OpeningResultDetail } =
  require("../../../src/entities/opening-result/ui/OpeningResultDetail");

// 요청과 화면이 같은 공고·차수·분류를 사용하도록 공통 조건을 준비한다.
const query = { ...key, openingRevision: "001", classification: "1", businessCode: "22", status: "개찰완료" };

/**
 * 목록 응답에서 보내는 업체 행·공고 식별자·페이지 메타데이터를 생성한다.
 * @param first 첫 행의 순번.
 * @param length 생성할 행 수.
 * @param total 전체 행 수.
 * @param more 다음 페이지 여부.
 * @returns 원본 목록과 같은 형식의 업체 행.
 */
function pageRows(first, length, total, more) {
  // 원본의 행 순번과 업체 이름을 페이지마다 다르게 만든다.
  const rows = [];
  for (let offset = 0; offset < length; offset++) {
    const rowNum = first + offset;
    rows.push({
      bidPbancNo: query.number, bidPbancOrd: 0, bidPrgrsOrd: 1, bidClsfNo: 1,
      rowNum, totCnt: total, nextRowYn: more, ibxGrpNm: `업체-${rowNum}`,
    });
  }
  return rows;
}

/** 최초 상세 재사용과 번호가 지정된 목록 제출의 순서·검증을 확인한다. */
test("민간 목록은 종료가 확인될 때까지 순서대로 수집한다", async function verifyPages() {
  // 최초 상세에는 첫 페이지뿐이며 공고와 공지는 이미 검증된 것으로 준비한다.
  const first = pageRows(1, 10, 21, "Y");
  const detail = { pbancMap: {}, noceMap: {}, grdLisList: [], oobsRsltList: first };
  const requested = [];
  /**
   * 목록 요청만 받고 21건의 원본 목록을 세 페이지로 나눠 반환한다.
   * @param url 민간 API 주소.
   * @param options 요청 헤더 및 본문.
   * @returns 요청한 페이지의 모의 HTTP 응답.
   */
  async function request(url, options) {
    // 직접 실행하는 후속 목록 제출의 ID, 메뉴, 페이지 번호를 확인한다.
    const header = new Headers(options.headers);
    const { currentPage, recordCountPerPage } = JSON.parse(options.body).dlSrchCndtM;
    assert.equal(url.pathname, "/nn/nnb/nnbd/selectOobsRsltDetl.do");
    assert.match(header.get("submissionid"), /selectOobsRsltDetlLst$/);
    assert.equal(JSON.parse(header.get("Menu-Info")).menuNo, "15620");
    assert.equal(recordCountPerPage, "10");
    requested.push(currentPage);
    return success({ result: { oobsRsltList: currentPage === 1 ? first :
      currentPage === 2 ? pageRows(11, 10, 21, "Y") : pageRows(21, 1, 21, "N") } });
  }
  // 빈 배열과 완결된 1페이지는 기존 상세 목록을 그대로 쓴다.
  for (const oobsRsltList of [[], pageRows(1, 2, 2, "N")]) {
    const complete = { ...detail, oobsRsltList };
    assert.equal(await collectOpeningPages(complete, query, query, privateOpeningEndpoint, request), complete);
  }
  // 세 페이지가 병합되며 초기 목록을 중복하여 넣지 않는다.
  assert.equal(openingResultHasMore(detail.oobsRsltList), true);
  const merged = await collectOpeningPages(detail, query, query, privateOpeningEndpoint, request);
  assert.deepEqual(requested, [1, 2, 3]);
  assert.equal(merged.oobsRsltList.length, 21);
  assert.equal(merged.oobsRsltList[20].rowNum, 21);
  assert.equal(merged.pbancMap, detail.pbancMap);
  assert.equal(openingResultHasMore(merged.oobsRsltList), false);
});

/** 같은 목록 반복과 종료 전 누락을 분류 실패로 전달한다. */
test("민간 목록은 누락·중복·충돌 페이지를 저장 결과로 반환하지 않는다", async function verifyBadPages() {
  // 각 케이스의 첫 페이지는 정상이며 두 번째 페이지만 달라진다.
  const first = pageRows(1, 10, 12, "Y");
  const detail = { oobsRsltList: first };
  for (const next of [[], first, pageRows(11, 1, 12, "N"), pageRows(11, 2, 13, "N")]) {
    /**
     * 첫 페이지와 잘못된 두 번째 페이지를 차례로 응답한다.
     * @param url 목록 주소.
     * @param options 현재 페이지가 포함된 요청 본문.
     * @returns 스키마 또는 종료 정보가 잘못된 모의 응답.
     */
    async function request(url, options) {
      const { currentPage } = JSON.parse(options.body).dlSrchCndtM;
      return success({ result: { oobsRsltList: currentPage === 1 ? first : next } });
    }
    // 오류가 나도 호출자가 가진 이전 상세 배열의 내용은 유지된다.
    await assert.rejects(collectOpeningPages(detail, query, query, privateOpeningEndpoint, request), /민간 개찰결과/);
    assert.equal(detail.oobsRsltList.length, 10);
  }
});

/** 공통 상세에서 민간 공개 분기와 페이지 목록의 최초 렌더링을 확인한다. */
test("민간 개찰 상세에 공개 목록과 전체 건수 및 공지사항을 표시한다", async function verifyDisplay() {
  // 공개할 첫 행과 금액을 가려야 하는 다음 행을 포함한 결과를 준비한다.
  const rows = pageRows(1, 12, 12, "N");
  Object.assign(rows[0], { bidUfnsRsnCd: "입200001", ibxOnbsRnkg: 1, ibxBdngAmt: 12345 });
  Object.assign(rows[1], { bidUfnsRsnCd: "입200002", ibxOnbsRnkg: 2, ibxBdngAmt: 98765 });
  const detail = { pbancMap: { bidPbancPgstCd: "입160010", ibxOnbsPrnmntDt: "2026-01-01 10:00:00" },
    noceMap: { pstNo: "1", bulkPstCn: "민간 개찰 공지 본문" }, grdLisList: [], oobsRsltList: rows };
  /** @returns 저장된 공고의 내부 상세 주소. */
  function noticePath() { return "/notices/sample"; }
  // 공개 표시 데이터에는 마스킹된 금액만 남고, 저장 원본은 유지된다.
  const display = getOpeningResultDisplay(query, detail, noticePath);
  assert.equal(display.sections[1].table.rows[1].ibxBdngAmt, "");
  assert.equal(display.sections[1].table.rows[1].ibxOnbsRnkg, "-");
  assert.equal(rows[1].ibxBdngAmt, 98765);
  // 관리자와 사용자가 공유하는 본문이 최초 10행 및 클라이언트 페이지 이동을 제공한다.
  const markup = await renderMarkup(createElement(OpeningResultDetail, {
    noticeKey: key, noticePath, results: [{ ...key, openingRevision: "001", results: [{ query, detail }] }],
  }));
  assert.match(markup, /개찰예정일시|\/notices\/sample/);
  assert.match(markup, /민간 개찰 공지 본문/);
  assert.match(markup, /전체 12건/);
  assert.match(markup, /aria-label="2 페이지"/);
  assert.match(markup, /업체-10/);
  assert.doesNotMatch(markup, /업체-11|98,765|유의사항/);
  // 이전 차수는 재입찰 현황이 우선하고 입찰취소는 기존 사유 화면을 사용한다.
  assert.equal(getOpeningResultDisplay(query, { ...detail, pbancMap: { maxPrgrsYn: "N" } }, noticePath).status, "재입찰");
  assert.equal(getOpeningResultDisplay({ ...query, status: "입찰취소" }, detail, noticePath).sections[0].title, "입찰이 취소되었습니다.");
});

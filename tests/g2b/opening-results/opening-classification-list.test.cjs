// 프로젝트와 같은 경로로 수집 모듈을 불러온다.
require("../../../scripts/register-project-typescript.cjs");
// 공고 상세의 JSX와 Next.js 요청 컨텍스트를 테스트에서 사용한다.
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
// HTTP 모의 응답과 검증 도구를 준비한다.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { key, mockFetch, session, success } = require("../../helpers/g2b-test-fixtures.cjs");
const { createG2bSession } = require("../../../src/shared/api/g2b/g2b-session");
const { openingResultQueries } = require("../../../src/entities/opening-result/model/opening-result");
const { collectNoticeOpeningResults } = require("../../../src/features/collect-g2b/api/opening-results");
const { fetchOpeningResultList, resolveGangwonOpeningClassifications } = require("../../../src/features/collect-g2b/api/opening-result-list");

// 목록 API에서 사용하는 공고와 차수다.
const row = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPrgrsOrd: "000", prcmBsneSeCd: "01" };

/**
 * 열 건과 한 건을 반환하는 응답에서 마지막 빈 페이지까지 같은 세션을 쓰는지 확인한다.
 * @param t 모의 HTTP 요청을 원상 복구할 테스트 컨텍스트.
 */
async function verifyPages(t) {
  // 각 구간과 응답 상태를 순서대로 검증한다.
  const requests = [];
  /**
   * 세션이 없는 분류 조회를 거부하고 정상 요청에 목록 페이지를 제공한다.
   * @param path 요청 URL 경로.
   * @param options HTTP 본문과 헤더.
   * @returns 세션 발급, 접근 거부 또는 목록 응답.
   */
  function respond(path, options) {
    // 익명 요청 생성기는 홈페이지에서 쿠키를 받는다.
    if (path === "/") return session();
    // 세션을 전달하지 않은 API 요청을 나라장터 규격으로 거부한다.
    if (!new Headers(options.headers).get("Cookie"))
      return Response.json({ ErrorCode: -801 }, { status: 403 });
    // 목록의 익명 세션과 요청 구간을 검사한다.
    assert.equal(new Headers(options.headers).get("Cookie"), "SESSION=test");
    const input = JSON.parse(options.body).dlSrchOnbsRsltClsfListInM;
    assert.equal(input.bidPbancNo, key.number);
    assert.equal(input.lastIndex, input.firstIndex + 9);
    requests.push(input.firstIndex);
    // 열 건, 한 건, 정상 종료 순으로 응답한다.
    const count = input.firstIndex === 1 ? 10 : input.firstIndex === 11 ? 1 : 0;
    const onbsRsltClsfList = [];
    // 한 페이지의 원본 행을 공고와 분류 단위로 만든다.
    for (let i = 0; i < count; i++) {
      onbsRsltClsfList.push({ ...row, bidClsfNo: String(input.firstIndex + i), bidPgstCd: "유찰" });
    }
    // 실제 배열 필드에 응답을 넣어 반환한다.
    return success({ result: { onbsRsltClsfList } });
  }
  // 무세션 요청과 발급 세션 요청을 같은 모의 서버에서 비교한다.
  mockFetch(t, respond, undefined, true);
  await assert.rejects(fetchOpeningResultList(key, fetch), /접근이 거부/);
  const request = await createG2bSession();
  const entries = await fetchOpeningResultList(key, request);
  // 한 건만 남았어도 빈 페이지를 확인하고 원본 순서를 보존한다.
  assert.deepEqual(requests, [1, 11, 21]);
  assert.equal(entries.length, 11);
  assert.equal(entries[10].raw.bidClsfNo, "11");
}
test("익명 세션으로 마지막 빈 페이지까지 분류 목록을 수집한다", verifyPages);

/** 제외된 진행현황 행은 차수와 분류가 일치한 목록 상태로만 복원되는지 확인한다. */
function verifyExcluded() {
  // 상세 화면에서 제외로 표시한 분류를 준비한다.
  const progress = { ...row, bidClsfNo: "99", bidClsfYn: "Y", bidPgstCd: "입160006" };
  const payload = { dmItemMap: row, dlBidBasePgstL: [progress] };
  // 목록에는 다른 차수의 분류와 동일 차수의 유찰을 넣는다.
  const list = new Map([
    ["001/99", { raw: { ...row, bidPrgrsOrd: "001", bidClsfNo: "99", bidPgstCd: "개찰완료" } }],
    ["000/99", { raw: { ...row, bidClsfNo: "99", bidPgstCd: "유찰" } }],
  ]);
  // 목록 유무에 따른 조회 조건과 상태를 비교한다.
  assert.deepEqual(openingResultQueries(payload), []);
  // 목록에서 진행현황에 없던 개찰차수도 독립된 조회 대상으로 포함한다.
  const queries = openingResultQueries(payload, undefined, undefined, list);
  assert.equal(queries.length, 2);
  const query = queries.find(({ openingRevision }) => openingRevision === "000");
  assert.equal(query.openingRevision, "000");
  assert.equal(query.status, "유찰");
  assert.equal(query.endpoint, "selectOnbsRsltFbid");
}
test("제외된 분류는 같은 차수에 확인된 개찰 상태로 상세를 복원한다", verifyExcluded);

/** 진행현황이 없는 공고에서도 검증된 목록 분류만 상세 조회 대상으로 삼는지 확인한다. */
function verifyListOnly() {
  // 정상 행과 상세 조회에 사용할 수 없는 행을 같은 목록에 준비한다.
  const list = new Map([
    ["000/1", { raw: { ...row, bidClsfNo: "1", bidPgstCd: "유찰" } }],
    ["000/2", { raw: { ...row, bidClsfNo: "2", bidPgstCd: "개찰대기" } }],
    ["000/3", { raw: { ...row, bidClsfNo: "3", bidPgstCd: "유찰", prcmBsneSeCd: "12" } }],
    ["000/4", { raw: { ...row, bidClsfNo: "4", bidPgstCd: "유찰", bidPbancOrd: "001" } }],
  ]);
  // 진행현황이 누락된 응답에서도 같은 공고·업무와 지원 상태의 분류를 찾는다.
  const queries = openingResultQueries({ dmItemMap: row }, undefined, undefined, list);
  assert.deepEqual(queries.map(({ classification, endpoint }) => [classification, endpoint]), [
    ["1", "selectOnbsRsltFbid"],
  ]);
}
test("진행현황 없이 목록에만 있는 유효한 개찰 분류를 상세 대상으로 추가한다", verifyListOnly);

/**
 * 강원랜드 식자재의 상태별 보정이 원본 행을 바꾸지 않는지 확인한다.
 * @param t 모의 HTTP 요청을 원상 복구할 테스트 컨텍스트.
 */
async function verifyGangwon(t) {
  // 개찰완료·유찰과 다른 기관의 행을 나란히 준비한다.
  const entries = [
    { raw: { ...row, dmstUntyGrpNo: "IN0100000059188", bidClsfNo: "74", bidPgstCd: "개찰완료" } },
    { raw: { ...row, dmstUntyGrpNo: "IN0100000059188", bidClsfNo: "99", bidPgstCd: "유찰" } },
    { raw: { ...row, dmstUntyGrpNo: "IN0100000050000", bidClsfNo: "3", bidPgstCd: "개찰완료" } },
  ];
  // 판정과 분류번호 요청 횟수를 추적한다.
  const calls = [];
  /**
   * 식자재 여부와 개찰완료 상세용 분류번호를 공유 세션에 반환한다.
   * @param path 호출한 경로.
   * @param options 요청에 담긴 헤더와 본문.
   * @returns 조회 종류에 해당하는 원본 맵.
   */
  function respond(path, options) {
    // 홈페이지에서 쿠키를 발급한다.
    if (path === "/") return session();
    // 보정 요청도 목록과 같은 방법으로 발급된 익명 세션을 확인한다.
    assert.equal(new Headers(options.headers).get("Cookie"), "SESSION=test");
    const input = JSON.parse(options.body).dlPbancInfoM;
    calls.push(path.split("/").at(-1));
    // 공고 판정 뒤 개찰완료 행에 대해서만 분류번호를 반환한다.
    if (path.endsWith("GangwonYn.do")) return success({ dlPbancInfoM: { ...input, gangwonFdmtItemYn: "Y" } });
    assert.equal(input.bidClsfNo, "74");
    return success({ dlPbancInfoM: { bidClsfNo: "8" } });
  }
  // 보정 완료 후 원본과 별도의 조회 키를 검증한다.
  mockFetch(t, respond);
  const request = await createG2bSession();
  assert.deepEqual(await resolveGangwonOpeningClassifications(entries, request), []);
  assert.deepEqual(calls, ["selectPbancFdmtItemGangwonYn.do", "selectPbancFdmtItemGangwonBidClsfNo.do"]);
  assert.deepEqual(entries.map(({ raw }) => raw.bidClsfNo), ["74", "99", "3"]);
  assert.deepEqual(entries.map(({ detailClassification }) => detailClassification), ["8", "1", undefined]);
}
test("강원랜드 식자재 상세용 분류만 상태별로 보정한다", verifyGangwon);

/**
 * 중간 페이지 오류는 완성 목록과 정상 0건으로 집계하지 않는지 확인한다.
 * @param t 모의 HTTP 요청을 원상 복구할 테스트 컨텍스트.
 */
async function verifyIncompleteList(t) {
  /**
   * 첫 페이지 이후 같은 분류만 반환해 반복 페이지를 재현한다.
   * @param path 호출한 경로.
   * @returns 익명 세션 또는 계속 반복되는 첫 번째 행.
   */
  function respond(path) {
    // 홈페이지에서 익명 세션을 발급한다.
    if (path === "/") return session();
    // 동일한 차수와 분류를 반환해 두 번째 페이지에서 실패하도록 한다.
    return success({ result: { onbsRsltClsfList: [{ ...row, bidClsfNo: "1", bidPgstCd: "유찰" }] } });
  }
  // 수집 서비스는 첫 페이지의 행을 공개 가능한 목록으로 반환하지 않아야 한다.
  mockFetch(t, respond, undefined, true);
  // 유효한 제외 분류를 넣어 공통 수집기가 목록을 실제로 시작하도록 한다.
  const progress = { ...row, bidClsfNo: "1", bidClsfYn: "Y" };
  const outcome = await collectNoticeOpeningResults({ dmItemMap: row, dlBidBasePgstL: [progress] }, key);
  assert.equal(outcome.list, undefined);
  assert.equal(outcome.listFailed, true);
  assert.match(String(outcome.listError?.message), /반복/);
  assert.deepEqual(outcome.failures, []);
}
test("반복 페이지가 오면 목록 갱신 실패를 차수별 상세 오류와 분리한다", verifyIncompleteList);

/** 공고 상세의 초기 접힘과 개별 상세 링크에 쓰는 기존 목록 표를 확인한다. */
async function verifyInlineList() {
  // 공고 상세의 서버 렌더러와 테스트 HTML 변환을 준비한다.
  const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
  // 첫 페이지를 넘어가는 원본 행을 포함한 저장 자료를 준비한다.
  const openingList = [];
  for (let i = 1; i <= 11; i++) {
    openingList.push({
      raw: { ...row, rowNum: i, bidClsfNo: String(i), bidPgstCd: "유찰", bidPbancNm: `개찰 목록 항목 ${i}번` },
    });
  }
  // 진행현황은 기존 화면 위치를 유지하는 데에만 사용한다.
  const payload = {
    dmItemMap: { ...row, bidPbancNm: "검증 공고" },
    dlBidBasePgstL: [{ ...row, bidClsfNo: "1", bidPgstNm: "상세조회", bidClsfYn: "Y" }],
  };
  // 실제로 저장된 한 분류만 링크가 연결되는 공고 상세를 만든다.
  const element = await NoticeDetail({
    notice: { ...key, title: "검증 공고", payload, documents: { openingList } },
    /** @returns 현재 공고에서 저장한 한 개찰차수와 분류. */
    loadOpeningResults: async () => [{ openingRevision: "000", results: [{ query: { classification: "1" } }] }],
    links: {
      /** @returns 기존 개찰결과 화면으로 이동하는 내부 주소. */
      openingResultPath: () => "/opening-results/test",
    },
  });
  // 첫 진입에는 표 셀의 열기 버튼과 개찰결과 제목만 보인다.
  const html = await renderMarkup(element);
  assert.match(html, /입찰진행현황[\s\S]*<td[^>]*>[\s\S]*aria-expanded="false"[^>]*>상세조회<\/button>/);
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*>개찰결과/);
  assert.doesNotMatch(html, /전체 11건|개찰 목록 항목 1번/);
  // 펼친 영역에서 재사용하는 표의 첫 페이지 경계와 개별 링크를 별도로 검증한다.
  const { createElement } = require("react");
  const { PaginatedOpeningResultTable } = require("../../../src/entities/opening-result/ui/PaginatedOpeningResultTable");
  const listHtml = await renderMarkup(createElement(PaginatedOpeningResultTable, {
    table: {
      columns: [{ key: "bidPbancNm", label: "공고명" }, { key: "bidPgstCd", label: "진행상태" }],
      rows: openingList.map(({ raw }) => raw),
    },
    totalCount: 11,
    statusLinks: ["/opening-results/test#opening-000-1"],
  }));
  assert.match(listHtml, /전체 11건/);
  assert.match(listHtml, /개찰 목록 항목 10번/);
  assert.doesNotMatch(listHtml, /개찰 목록 항목 11번/);
  assert.match(listHtml, /href="\/opening-results\/test#opening-000-1"/);
}
test("공고 상세의 개찰결과는 처음에 접혀 있고 목록과 상세 링크는 공용 표를 유지한다", verifyInlineList);

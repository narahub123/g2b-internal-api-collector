// 외부 요청을 대체하고 리스 상세의 수집 및 렌더링 결과를 검사할 도구다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { group, success, session, mockFetch } = require("../../helpers/g2b-test-fixtures.cjs");
const { collectNotice } = require("../../../src/features/collect-g2b/api/notices");
const { getNoticeDisplay } = require("../../../src/entities/notice/model/notice-display");
const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
const { noticeAttachmentGroup } = require("../../../src/entities/notice/model/notice-detail");
const { openingResultQueries } = require("../../../src/entities/opening-result/model/opening-result");
const { noticeQueryData } = require("../../../src/server/g2b/repository/query-data");

// 실제 공고의 식별 정보 대신 유효한 테스트 키를 사용한다.
const key = { number: "R26BK00000001", revision: "000" };

/**
 * 공고번호 접두어와 관계없이 낙찰방법 원본값을 표시하고 세부기준만 조건부로 표시하는지 검증한다.
 */
test("리스 낙찰방법은 원본값을 표시하고 세부기준은 R·T 공고에 표시한다", function verifyAwardMethod() {
  // R·T 및 그 외 접두어에 같은 원본 값을 넣어 세부기준 표시 조건만 비교한다.
  for (const [number, showDetail] of [["R26BK00000001", true], ["T26BK00000001", true], ["20261200001", false]]) {
    // 리스 원본 본문에 낙찰방법과 세부기준을 모두 제공한다.
    const payload = leasePayload("10", "조020001");
    Object.assign(payload.dlBidPbancM, {
      bidPbancNo: number, scsbdMthdNm: "최저가낙찰제", scsbdMthdDtlsNm: "최저가낙찰자",
    });
    // 시설대여(리스)공고상세에 표시할 필드에서 낙찰방법과 세부기준을 찾는다.
    const { fields } = getNoticeDisplay(payload, { lease: true }, () => undefined)[0];
    // 낙찰방법 값은 모든 접두어에서 같고 세부기준만 표시 조건을 따른다.
    assert.equal(fields.find(({ label }) => label === "낙찰방법")?.value, "최저가낙찰제");
    assert.equal(fields.find(({ label }) => label === "낙찰방법세부기준")?.value, showDetail ? "최저가낙찰자" : undefined);
  }
});

/**
 * 제공된 중앙조달·자체조달 응답의 표시 차이에 필요한 필드를 재현한다.
 * @param businessCode 리스 전용 API를 공유하는 업무 코드.
 * @param method 조달방식 코드.
 * @returns 리스 전용 상세 본문과 품목, 입찰진행현황을 가진 응답.
 */
function leasePayload(businessCode, method) {
  // 외자 유찰은 입찰진행현황에만 포함한 원본 응답 구조를 재현한다.
  const foreign = businessCode === "11";
  // 업무별 표시와 첨부 목록 접근에 필요한 원본 구조를 반환한다.
  return {
    ErrorCode: 0,
    dlBidPbancM: {
      bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: businessCode, prcmMthoSeCd: method,
      bidPbancNoOrd: `${key.number}-${key.revision}`, bidPbancNm: "리스 공고",
      lastPbancYn: foreign ? "N" : "Y", pbancKndNm: "실공고", pbancSttsNm: "등록공고",
      laseMtnb: "72개월", laseWncrItrt: "4.405%", laseDolrItrt: "%", sumLaseCtrtFee: "0원",
      laseAplcnItrtCndtNm: "3년고정금리", itemPbancUntyAtchFileNo: group,
    },
    dlBidPbancItemL: [{
      dtlsPrnmNm: foreign ? null : "컴퓨터서버", prchsDtlItemQty: foreign ? null : 1,
      gbCd: "총액계약", itemCtrtFee: 0, laseCtrtFee: 7440604, itemPymtAmt: 1564201117, dlvgdsTermYmd: "20261103",
    }],
    dlBidPgstL: foreign ? [{
      bidPbancNo: key.number, bidPbancOrd: key.revision, bidPrgrsOrd: "000", bidClsfNo: "1",
      bidClsfYn: "N", bidPgstCd: "입160005", bidPgstNm: "유찰",
    }] : [],
    dlBidprgrL: [],
  };
}

/**
 * 확인된 업무진행 코드로 리스 전용 API를 호출하고 원본과 관련공고를 저장하는지 검증한다.
 * @param t 외부 요청을 교체하는 테스트 컨텍스트.
 * @returns 상세·첨부·관련공고·목록 투영 검증이 끝나는 시점에 완료된다.
 */
test("리스 자체조달 상세와 부가 자료를 기존 수집 경로에서 읽는다", async function verifyCollection(t) {
  // 자체조달 응답의 본문과 품목은 수집 과정에서 변경되면 안 된다.
  const payload = leasePayload("10", "조020002");
  // 번호와 차수를 가진 관련공고는 부가 응답으로 분리한다.
  const related = { relaPbancList: [{ bidPbancNo: key.number, bidPbancOrd: "001" }] };
  // 실제 사이트 대신 상세 제출과 부가 조회의 응답을 제공한다.
  mockFetch(t, function respond(path, options) {
    // 공용 첨부 조회를 위한 익명 세션에 쿠키를 제공한다.
    if (path === "/") return session();
    // 업무진행 행이 정확히 일치할 때 해당 업무 코드를 선택할 수 있다.
    if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [payload.dlBidPbancM] });
    // 공용 게시글과 첨부 조회는 성공하고 목록은 빈 상황이다.
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    if (path.endsWith("/selectUntyAtchFileList.do")) return success({ dlUntyAtchFileL: [] });
    // 별도 related 맵에서 원본 관련공고 배열을 받는다.
    if (path.endsWith("/selectRelaPbancList.do")) return success({ dmParamMap: related });
    // 상세 호출이 전용 경로와 캡처의 식별값을 전달하는지 검사한다.
    assert.equal(path, "/pn/pnp/pnpe/BidPbac/selectLaseBidPbacDtlInfo.do");
    assert.match(options.headers.submissionid, /mainWframe_sbmBidPbacRqdc$/);
    const { dlBidPbancM: request } = JSON.parse(options.body);
    assert.deepEqual(Object.entries(request).filter(([, value]) => value !== ""), [
      ["bidPbancNo", key.number], ["bidPbancOrd", key.revision], ["prcmBsneSeCd", "10"],
    ]);
    return success(payload);
  });
  // 업무 코드를 넣지 않은 큐 입력에서도 업무진행 행을 근거로 리스를 선택한다.
  const { notice } = await collectNotice(key, "", undefined, { rawRevision: "000", registrationType: "" });
  // 저장할 전용 원본과 첨부 식별값 및 목록용 업무 코드를 확인한다.
  assert.deepEqual(notice.payload, { ...payload, leaseRelated: related });
  assert.equal(notice.documents.lease, true);
  assert.equal(noticeAttachmentGroup(notice.payload), group);
  assert.equal(JSON.parse(noticeQueryData(notice, true)).fields.business, "10");
  // 자체조달 화면은 예가와 관련공고를 표시하고 빈 진행현황을 숨긴다.
  // 저장되지 않은 관련공고에는 상세 컴포넌트가 원본 링크를 제공한다.
  const markup = await renderMarkup(await NoticeDetail({ notice, links: {
    /** @returns 미수집 관련공고를 뜻하는 undefined. */
    noticePath: () => undefined,
  } }));
  // 리스 전용 상세 섹션명을 표시하고 기존 공고일반 제목은 표시하지 않는다.
  assert.match(markup, />시설대여\(리스\)공고상세</);
  assert.doesNotMatch(markup, />공고일반</);
  assert.match(markup, /예가/);
  assert.match(markup, /4\.405%/);
  assert.match(markup, /2026\/11\/03/);
  // 관련공고는 집행 정보에서 이동하여 최종 연관정보 영역에만 표시한다.
  const [body, relations] = markup.split(">연관정보<");
  assert.doesNotMatch(body, /R26BK00000001-001/);
  assert.match(relations, /R26BK00000001-001/);
  assert.doesNotMatch(markup, /입찰진행현황|외자리스정보|내자리스정보|달러금리/);
});

/**
 * 외자 유찰 행과 중앙조달 품목의 표시가 원본 데이터셋에 맞게 연결되는지 확인한다.
 */
test("리스 외자 중앙조달에서 빈 dlBidprgrL과 별개로 유찰과 개찰 링크를 표시한다", function verifyOpening() {
  // 실제 응답과 같이 별도 진행 배열을 비워 두고 상태 행만 제공한다.
  const payload = leasePayload("11", "조020001");
  // 개찰 수집에서 리스 업무와 재입찰 차수, 유찰 상태를 함께 넘겨야 한다.
  assert.deepEqual(openingResultQueries(payload), [{
    ...key, openingRevision: "000", classification: "1", businessCode: "11",
    status: "유찰", endpoint: "selectOnbsRsltFbid",
  }]);
  // 상세 모델에 기존 개찰 결과 주소를 전달해 상태 셀의 연결을 확인한다.
  const sections = getNoticeDisplay(payload, { lease: true }, () => "/opening-result");
  const progress = sections.find(({ title }) => title === "입찰진행현황");
  assert.deepEqual(progress.rows[0].at(-1), { value: "유찰", href: "/opening-result" });
  // 품명과 수량이 없어도 수수료와 품대, 납품기한이 있는 행은 유지한다.
  const items = sections.find(({ title }) => title === "시설대여(리스)대상물품");
  assert.deepEqual(items.rows[0].slice(-4).map(({ value }) => value), ["0원", "7,440,604원", "1,564,201,117원", "2026/11/03"]);
  assert.ok(sections.some(({ title }) => title === "외자리스정보"));
  assert.ok(!sections.some(({ title }) => title === "내자리스정보"));
});

/**
 * 내자와 일반용역 중앙조달에 공통 리스정보를 제공하고 이전 저장본은 기존 표시를 유지하는지 확인한다.
 */
test("내자와 일반용역 중앙조달은 내자리스정보를 표시한다", function verifyCentralBranches() {
  // 확보한 내자 사례와 원본 스크립트의 일반용역 분기를 각각 검사한다.
  for (const code of ["10", "14"]) {
    // 전용 수집 상태에서만 조달방식에 맞는 리스정보가 표시되어야 한다.
    const payload = leasePayload(code, "조020001");
    assert.ok(getNoticeDisplay(payload, { lease: true }, () => undefined).some(({ title }) => title === "내자리스정보"));
    assert.ok(!getNoticeDisplay(payload, undefined, () => undefined).some(({ title }) => title === "내자리스정보"));
  }
});

/**
 * 다른 리스 업무의 응답을 잘못 저장하지 않고 부가 조회 전에 실패하는지 검사한다.
 * @param t 외부 요청을 교체하는 테스트 컨텍스트.
 * @returns 수집 오류의 응답 맵을 확인한 뒤 완료된다.
 */
test("리스 상세는 공고 식별자가 같아도 업무 코드가 다르면 수집을 중단한다", async function verifyBusinessMismatch(t) {
  // 요청 업무는 일반용역이며 상세는 같은 식별자의 외자 응답을 반환한다.
  const payload = leasePayload("11", "조020001");
  // 상세 이후 첨부·개찰·관련공고 요청이 나가면 테스트를 실패시킨다.
  mockFetch(t, function respond(path, options) {
    // 목록에서 업무가 이미 확인된 일반용역 리스에는 진행 메타데이터가 필요 없다.
    if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
    // 공통 리스 상세 API에도 요청한 업무 코드가 그대로 전달되어야 한다.
    assert.ok(path.endsWith("/selectLaseBidPbacDtlInfo.do"));
    assert.equal(JSON.parse(options.body).dlBidPbancM.prcmBsneSeCd, "14");
    return success(payload);
  });
  // 공통 응답 유효성 검사가 일치하지 않는 업무의 본문을 거부해야 한다.
  await assert.rejects(collectNotice(key, "", undefined, {
    businessCode: "14", rawRevision: "000", registrationType: "",
  }), /상세 응답/);
});

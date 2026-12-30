// 앱과 같은 모듈 변환을 적용한 후 수집과 표시 진입점을 사용한다.
require("../../../scripts/register-project-typescript.cjs");
// API 계약과 저장 상태를 검증하는 도구 및 공통 응답 픽스처다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
const { collectedAt, group, key, mockFetch, session, success } = require("../../helpers/g2b-test-fixtures.cjs");
const { collectNotice } = require("../../../src/features/collect-g2b/api/notices");
const { getNoticeDisplay, getNoticeAttachmentFiles, getRelatedNoticeKeys } = require("../../../src/entities/notice/model/notice-display");
const { noticeQueryData } = require("../../../src/server/g2b/repository/query-data");

// 모의 응답에서 현재 공고와 구분되는 관련공고 차수다.
const relatedKey = { ...key, revision: "001" };
// 공개 여부와 무관하게 두 행을 원본 응답에 보존하는지 검사한다.
const attachmentRows = [
  { atchFileSqno: 1, scrnIndtYn: "Y", orgnlAtchFileNm: "공고.pdf", atchFileKndCd: "첨020297" },
  { atchFileSqno: 2, scrnIndtYn: "N", orgnlAtchFileNm: "비공개.pdf" },
];

/**
 * 비축 HAR의 필드 구성을 따라 공고 본문과 물품·진행 정보를 구성한다.
 * @param code 모의 수집에서 확인한 비축 업무 코드.
 * @param page 요청한 구매 대상물품 페이지.
 * @param pages 검증에 사용하는 전체 페이지 수.
 * @returns 비축 상세 원본 응답으로 사용할 객체.
 */
function reservePayload(code, page, pages) {
  // 단위·실수요자·페이지 종료 처리를 확인할 물품과 화면 노출 값을 반환한다.
  return {
    ErrorCode: 0,
    dlBidPbancM: {
      bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "비축 공고",
      prcmBsneSeCd: code, rsrvSeNm: "비축", rsrvCtrtFormNm: "계약 형태",
      itemPbancUntyAtchFileNo: group, pbancPstgDt: "20261201090000", slprRcptBgngDt: "20261202090000",
      scsbdMthdDtlsNm: "세부기준", ppsCtrtPicNm: "숨김 필드",
    },
    dlBidPbancItemL: [{
      bidClsfNo: "1", dtlsPrnmNm: `물품 ${page}`, prchsDtlItemQty: 10,
      prchsDtlItemUntVal: "물230002", prchsDtlItemUntNm: "TON",
      currentPage: page, totCnt: pages, nextRowYn: page < pages ? "Y" : "N",
    }],
    dlBidPgstL: [{ subject: "입찰서제출", startDt: "20261202090000" }],
    dlBidBasePgstL: [],
    dlBidprgrL: [],
  };
}

/**
 * 나라장터 HTTP를 대체해 전용 분기와 부가 조회를 실제 수집 진입점에서 검증한다.
 * @param t 테스트 실행이 끝나면 요청 대체를 복구하는 컨텍스트.
 * @param code 업무진행 응답의 비축 내자 또는 외자 코드.
 * @param detail 응답 오류 및 품목 페이지를 시나리오별로 공급하는 함수.
 * @returns 전용 상세 페이지 순서와 안내문 전용 API 호출 기록.
 */
function mockReserve(t, code, detail) {
  // 전용 조회를 몇 번 했는지와 페이지 순서를 확인할 기록이다.
  const requests = [];
  // 부가 조회가 오류를 흡수하더라도 제거 대상에 접근한 사실을 남긴다.
  const noticeCalls = [];
  // 상세에 사용되는 각 공개 요청에 원본 계약과 같은 응답을 제공한다.
  mockFetch(t, function respond(path, options) {
    // 기존 첨부 모듈이 익명 세션을 준비할 때 필요한 쿠키다.
    if (path === "/") return session();
    // 목록에 업무코드가 없어도 정확한 공고차수의 진행 행에서 비축을 판별한다.
    if (path.endsWith("/srchWorkPrgs.do")) return success({
      dlWorkPrgsL: [{ bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: code }],
    });
    // 공통 게시글과 관련공고는 기존 제출을 사용한다.
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    if (path.endsWith("/selectRelaPbancList.do")) return success({
      dmParamMap: { relaPbancList: [{ bidPbancNo: relatedKey.number, bidPbancOrd: relatedKey.revision }] },
    });
    // 문서구분과 공동 다운로드 주소를 검증할 공개 첨부다.
    if (path.endsWith("/selectUntyAtchFileList.do")) return success({
      dlUntyAtchFileL: attachmentRows,
    });
    // 세 안내문 전용 요청은 호출 경로를 기록한 뒤 실패시킨다.
    if (/\/(selectBidAtchFileChkList|selectPbancPstgDt|selectMenuAtetMatrBySqno)\.do$/.test(path)) {
      noticeCalls.push(path);
      assert.fail("안내문 전용 API가 호출됐습니다.");
    }
    // 예상하지 못한 일반 상세 호출을 실패시키고 전용 제출의 요청 계약을 검사한다.
    assert.equal(path, "/pn/pnp/pnpe/BidPbac/selectRsrvBidPbacDtlInfo.do");
    assert.match(options.headers.submissionid, /mainWframe_sbmBidPbacRqdc$/);
    // HAR과 같은 본문에 공고번호, 차수, 업무코드, 페이지를 전달한다.
    const { dlBidPbancM: input } = JSON.parse(options.body);
    assert.deepEqual(Object.fromEntries(Object.entries(input).filter(([, value]) => value !== "")), {
      bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: code, currentPage: input.currentPage,
    });
    // 실제로 보낸 페이지를 기록한 뒤 해당 페이지 원본을 반환한다.
    requests.push(input.currentPage);
    return success(detail(input.currentPage));
  });
  // 모의 요청 종료 후 상세 순서와 안내문 미호출을 검증할 수 있게 한다.
  return { requests, noticeCalls };
}

/**
 * 내자·외자 분기와 원본 페이지 보존, 첨부 및 전용 상세 표시를 함께 검증한다.
 * @param t 공고 유형별 HTTP 대체를 분리해 실행할 상위 테스트 컨텍스트.
 */
test("비축 내자·외자를 전용 수집하고 물품·첨부·연관공고를 원본 순서로 표시한다", async function verifyReserveTypes(t) {
  // 내자는 캡처 응답의 단일 페이지, 외자는 후속 페이지를 포함하는 모의 응답을 검증한다.
  for (const [code, pages] of [["12", 1], ["13", 2]]) {
    /**
     * 업무 코드별 응답을 수집하고 상세·목록에서 사용할 결과를 확인한다.
     * @param scenario 이 업무 코드의 HTTP 요청을 대체하는 컨텍스트.
     */
    await t.test(code, async function verifyType(scenario) {
      // 전용 응답의 페이지 순서를 추적하고 업무진행에서 얻은 코드로 수집한다.
      const { requests, noticeCalls } = mockReserve(scenario, code, (page) => reservePayload(code, page, pages));
      const { notice } = await collectNotice(key, "", undefined, { rawRevision: key.revision });
      // 첫 응답을 변경하지 않고 후속 페이지 응답을 별도 보관하는지 확인한다.
      assert.deepEqual(requests, pages === 1 ? [1] : [1, 2]);
      assert.deepEqual(notice.payload.dlBidPbancItemL, reservePayload(code, 1, pages).dlBidPbancItemL);
      assert.equal(notice.payload.reserveItemPages?.length ?? 0, pages - 1);
      assert.equal(notice.documents.reserve, true);
      // 안내문을 조회하거나 저장 모델에 넣지 않고 비공개 행까지 원본 첨부 응답을 유지한다.
      assert.deepEqual(noticeCalls, []);
      assert.equal(Object.hasOwn(notice.documents, "reserveAttachmentNotice"), false);
      assert.deepEqual(notice.documents.attachments.dlUntyAtchFileL, attachmentRows);
      // 공용 첨부 다운로드와 관련공고 링크, 목록의 업무 구분에 필요한 값을 검증한다.
      assert.deepEqual(getRelatedNoticeKeys(notice.payload), [relatedKey]);
      // 공개 첨부 한 건만 목록에 반환하고 기존 문서구분을 적용한다.
      const files = getNoticeAttachmentFiles(notice.payload, notice.documents);
      assert.equal(files.length, 1);
      const [file] = files;
      assert.equal(file.documentType, "공고서(원본)");
      // 공통 다운로드 주소의 경로와 비축 업무코드를 검증한다.
      const download = new URL(file.href);
      assert.match(download.pathname, /\/downloadFile\.do$/);
      assert.equal(download.searchParams.get("prcmBsneSeCd"), code);
      assert.equal(JSON.parse(noticeQueryData(notice, true)).fields.business, code);
      // 전용 화면의 섹션 순서와 물품 행 및 원본에서 숨긴 필드를 확인한다.
      const sections = getNoticeDisplay(notice.payload, notice.documents, () => undefined);
      assert.deepEqual(sections.map(({ title }) => title), [
        "공고일반", "입찰집행 및 진행 정보", "구매 대상물품", "파일첨부", "입찰진행정보", "입찰진행현황", "연관정보",
      ]);
      // 마이그레이션 전 저장본의 안내문 필드가 있어도 같은 상세 화면을 구성한다.
      assert.deepEqual(getNoticeDisplay(notice.payload, {
        ...notice.documents,
        reserveAttachmentNotice: { appliesFrom: "20260202", notice: { dlMenuAtetMatrM: { bulkAtetMatr: "기존 안내문" } } },
      }, () => undefined), sections);
      // 관련공고를 집행 정보에서 제거하고 연관정보 후보에 원본 차수로 전달한다.
      assert.equal(sections[1].relatedNotices, undefined);
      assert.deepEqual(sections.at(-1).relatedNotices, [relatedKey]);
      assert.equal(sections[2].rows.length, pages);
      assert.ok(sections[2].rows[0].some(({ value }) => value === "미정"));
      assert.ok(sections[2].rows[0].some(({ value }) => value === "TON"));
      assert.doesNotMatch(JSON.stringify(sections), /숨김 필드/);
    });
  }
});

// 환경에서 로컬 PostgreSQL을 제공하면 기존 저장본과 워커의 재수집 동작도 검증한다.
const testUrl = process.env.G2B_POSTGRES_TEST_URL;

/**
 * 기존 비축 공고의 일반 상세 조회, 실패 시 보존과 성공 시 동일 키 갱신을 검증한다.
 * @param t 독립 PostgreSQL DB와 HTTP 대체의 정리를 관리하는 컨텍스트.
 */
test("PostgreSQL에서 기존 비축 공고는 수동 재수집 성공 시에만 전용 상세로 바뀐다", { skip: !testUrl }, async function verifyRefresh(t) {
  // 프로젝트 마이그레이션을 적용한 독립 DB를 실제 저장소가 사용하도록 연결한다.
  const localUrl = await createPostgresTestDatabase(t, testUrl);
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = localUrl;
  const { getG2bRepository, closeG2bDatabase } = require("../../../src/server/g2b/repository");
  const { executeNoticeJob } = require("../../../src/features/collect-g2b/api/collect-and-save-notice");
  // 상세 업무코드 검증을 실패시킨 뒤 같은 공고의 정상 응답으로 복구한다.
  let responseCode = "13";
  const { requests, noticeCalls } = mockReserve(t, "12", (page) => reservePayload(responseCode, page, 1));
  try {
    // 이전 배포에서 일반 상세로 저장한 비축 공고를 준비한다.
    const repository = getG2bRepository();
    const previous = { ...key, collectedAt, title: "기존 비축 공고", payload: {
      dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, prcmBsneSeCd: "12", bidPbancNm: "기존 비축 공고" },
    } };
    await repository.save(previous);
    // 기존 일반 상세 저장본은 업무코드가 비축이어도 기존 화면으로 읽을 수 있다.
    assert.ok(!getNoticeDisplay(previous.payload, previous.documents, () => undefined)
      .some(({ title }) => title === "구매 대상물품"));
    // 실제 큐 작업 번호를 사용해 수집 이력과 수동 재수집 경로를 검증한다.
    const input = { ...key, title: previous.title, methodCode: "", lookup: { rawRevision: key.revision, businessCode: "12" } };
    const [id] = await repository.noticeQueue.enqueue([input], true);
    // 평상시에는 저장본을 그대로 재사용하며 전용 상세를 요청하지 않는다.
    assert.equal((await executeNoticeJob({ id, input, force: false, executions: 1 })).kind, "success");
    assert.deepEqual(requests, []);
    // 잘못된 업무의 상세로 재수집하면 실패하고 기존 저장본이 남는다.
    assert.equal((await executeNoticeJob({ id, input, force: true, executions: 1 })).kind, "failure");
    assert.equal((await repository.find(key)).title, previous.title);
    // 입력과 일치하는 응답으로 재시도하면 같은 공고 키에 전용 저장본이 생성된다.
    responseCode = "12";
    assert.equal((await executeNoticeJob({ id, input, force: true, executions: 2 })).kind, "success");
    const refreshed = await repository.find(key);
    assert.equal(refreshed.documents.reserve, true);
    assert.equal(refreshed.title, "비축 공고");
    // PostgreSQL 재수집 저장본에는 실제 첨부 응답만 들어가고 안내문 요청도 발생하지 않는다.
    assert.deepEqual(refreshed.documents.attachments.dlUntyAtchFileL, attachmentRows);
    assert.equal(Object.hasOwn(refreshed.documents, "reserveAttachmentNotice"), false);
    assert.deepEqual(noticeCalls, []);
    assert.deepEqual(requests, [1, 1]);
    // 실제 목록의 업무구분 선택지와 필터가 전용 원본으로 갱신된 공고를 찾아야 한다.
    const { parseNoticeListQuery } = require("../../../src/entities/notice/model/notice-list-query");
    const list = repository.collectionAttempts.noticeList;
    const businesses = await list.businesses();
    assert.ok(businesses.some(({ value }) => value === "12"));
    const page = await list.page(parseNoticeListQuery({ business: "12" }, await list.regions(), businesses));
    assert.ok(page.rows.some(({ number, revision }) => number === key.number && revision === key.revision));
  } finally {
    // 테스트 풀을 닫고 이전 환경 설정을 복원해 임시 DB를 정리할 수 있게 한다.
    await closeG2bDatabase();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

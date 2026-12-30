// 기존 공고 수집 경로와 공용 상세 렌더러를 모의 나라장터 응답으로 검증한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { collectNotice } = require("../../../src/features/collect-g2b/api/notices");
const { fetchItemNoticePages } = require("../../../src/features/collect-g2b/api/item-notice-pages");
const { executeNoticeJob } = require("../../../src/features/collect-g2b/api/collect-and-save-notice");
const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
const { getNoticeDisplay } = require("../../../src/entities/notice/model/notice-display");
const { closeG2bDatabase, getG2bRepository, useTestG2bDatabase } = require("../../../src/server/g2b/repository");
const { G2bDatabase } = require("../../../src/server/g2b/repository/database");
const { PostgresDatabase } = require("../../../src/server/g2b/repository/postgres-database");

// 페이지별로 같은 공고를 반환하는 모의 식별자와 원본 상세다.
const key = { number: "R26BK01915068", revision: "001" };
const detail = { bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "시험공고", prcmBsneSeCd: "01" };

/**
 * 각 페이지의 원본 순서를 구분할 수 있는 품목 행을 만든다.
 * @param start 첫 원본 순번.
 * @param count 해당 페이지의 물품 수.
 * @returns 연속 순번을 가진 모의 물품 배열.
 */
function makeRows(start, count) {
  // 각 품목의 이름에 페이지를 가로질러 비교할 수 있는 원본 순번을 포함한다.
  return Array.from({ length: count }, (_, index) => ({
    bidPbancItemSqno: start + index, dtlsPrnmNm: `검증물품-${String(start + index).padStart(2, "0")}`,
  }));
}

/**
 * 일반·경쟁적대화·우수제품의 기존 수집 진입점과 구매대상물품 표를 확인한다.
 * @param t 외부 요청을 테스트 중에만 대체하는 컨텍스트.
 */
test("일반·경쟁적대화·우수제품 수집은 후속 물품을 기존 표에 원본 순서대로 표시한다", async function verifyNoticeCollection(t) {
  // 일반과 경쟁적대화, 우수제품으로 분류되는 낙찰방법·기준번호를 준비한다.
  const scenarios = [
    ["낙030005", "00100"],
    ["낙030008", "00100"],
    ["낙030009", "00448"],
  ];
  // 첫 장에서 건수를 받으면 후속 두 장을 같은 공고로 조회해야 한다.
  const requests = [];
  t.mock.method(globalThis, "fetch",
    /**
     * 공고 상세 페이지와 물품이 없는 부가 자료 조회를 모의 응답한다.
     * @param url 나라장터 API 주소.
     * @param init 상세 식별자와 페이지 번호를 담은 요청.
     * @returns 공고 상세 또는 부가 조회 응답.
     */
    async (url, init) => {
      // 실제 공통 품목 상세 호출에서만 페이지 요청 및 제출 조건을 검증한다.
      if (!new URL(url).pathname.endsWith("/selectItemAnncMngV.do")) {
        return Response.json({ ErrorCode: 0, dlWorkPrgsL: [], dlPstL: [] });
      }
      const { dmItemMap: request } = JSON.parse(init.body);
      requests.push(request.currentPage);
      assert.deepEqual([request.bidPbancNo, request.bidPbancOrd, request.recordCountPerPage], [key.number, key.revision, ""]);
      // 세 장의 원본에서 첫 페이지 제목과 비품목 데이터만 보존할 수 있게 페이지별 값을 다르게 반환한다.
      const rows = makeRows((request.currentPage - 1) * 10 + 1, request.currentPage === 3 ? 1 : 10);
      rows[0].totCnt = "21";
      rows.at(-1).currentPage = String(request.currentPage);
      return Response.json({
        ErrorCode: 0, dmItemItemList: rows,
        dmItemMap: { ...detail, bidPbancNm: `시험공고 ${request.currentPage}`, scsbdMthdCd: request.scsbdMthdCd },
        dmItemGuidMap: { bulkPbancGuidCn: `안내-${request.currentPage}` },
      });
    });
  // 유형별 기존 분류 진입점에 모의 목록 정보를 전달한다.
  for (const [methodCode, criteria] of scenarios) {
    const { notice } = await collectNotice(key, methodCode, undefined, {
      rawRevision: key.revision, businessCode: "01", methodCode, scsbdMthdDtlsCrtrNo: criteria,
    });
    // 첫 공고 정보와 모든 품목이 기존 저장 배열에 원본 순서대로 들어가는지 확인한다.
    assert.equal(notice.title, "시험공고 1");
    assert.equal(notice.payload.dmItemGuidMap.bulkPbancGuidCn, "안내-1");
    assert.deepEqual(notice.payload.dmItemItemList.map((row) => row.bidPbancItemSqno), makeRows(1, 21).map((row) => row.bidPbancItemSqno));
    // 관리자·사용자가 공유하는 상세에서 마지막 페이지까지 순서대로 렌더링한다.
    const markup = await renderMarkup(await NoticeDetail({ notice, links: {} }));
    assert.deepEqual(markup.match(/검증물품-\d{2}/g), makeRows(1, 21).map((row) => row.dtlsPrnmNm));
  }
  // 각 공고가 첫 페이지를 중복 요청하지 않고 정확히 마지막 장에서 끝나는지 확인한다.
  assert.deepEqual(requests, [1, 2, 3, 1, 2, 3, 1, 2, 3]);
});

/**
 * 메타데이터가 없는 10행 확인 요청과 내부 물품 배열 별칭을 검증한다.
 * @param t 외부 요청을 대체하는 컨텍스트.
 */
test("가득 찬 페이지를 확인하고 일반공고의 내부 물품 별칭을 기존 표에 연결한다", async function verifyPageProbe(t) {
  // 정확히 10행인 첫 페이지 뒤 빈 목록으로 종료하는 모의 응답을 준비한다.
  let followingRows = [];
  const calls = t.mock.method(globalThis, "fetch",
    /**
     * 메타데이터 없이 현재 페이지의 물품을 반환한다.
     * @param _url 공고 상세 API 주소.
     * @param init 현재 페이지 번호를 담은 요청.
     * @returns 첫 페이지의 10행 또는 현재 사례가 준비한 후속 물품 배열.
     */
    async (_url, init) => {
      const { currentPage } = JSON.parse(init.body).dmItemMap;
      return Response.json({
        ErrorCode: 0, dmItemMap: { ...detail, iritemClsfNoUseYn: "Y" },
        dmItemItemList: currentPage === 1 ? makeRows(1, 10) : followingRows,
      });
    });
  // 공통 상세가 사용하는 기존 내부 물품 배열에 원본 별칭이 채워지는지 확인한다.
  const payload = await fetchItemNoticePages(key, "", "selectItemAnncMngV");
  assert.equal(calls.mock.callCount(), 2);
  assert.deepEqual(payload.dmItrlItemItemList, payload.dmItemItemList);
  const table = getNoticeDisplay(payload).find(({ title }) => title === "구매대상물품");
  assert.equal(table.rows.length, 10);
  // 다음 조회에서 물품이 실제로 돌아오면 해당 행도 원본 배열과 내부 물품표에 추가한다.
  followingRows = makeRows(11, 2);
  const multiple = await fetchItemNoticePages(key, "", "selectItemAnncMngV");
  assert.equal(calls.mock.callCount(), 4);
  assert.deepEqual(multiple.dmItemItemList, makeRows(1, 12));
  assert.deepEqual(multiple.dmItrlItemItemList, multiple.dmItemItemList);
});

/**
 * 예고된 페이지가 비거나 재전송된 경우 부분 목록을 반환하지 않는지 검증한다.
 * @param t 외부 요청을 대체하는 컨텍스트.
 */
test("예고된 빈 페이지와 반복된 물품을 거부하고 정상 재수집은 완료한다", async function verifyFailures(t) {
  // 동일한 첫 페이지에 대해 후속 응답만 바꾸어 오류와 정상 재수집을 비교한다.
  let second = [];
  t.mock.method(globalThis, "fetch",
    /**
     * 총 2건을 예고하는 첫 응답과 현재 사례의 두 번째 응답을 제공한다.
     * @param _url 공고 상세 API 주소.
     * @param init 현재 페이지 번호를 담은 요청.
     * @returns 현재 페이지의 모의 공고 상세.
     */
    async (_url, init) => {
      const { currentPage } = JSON.parse(init.body).dmItemMap;
      return Response.json({
        ErrorCode: 0, dmItemMap: detail,
        dmItemItemList: currentPage === 1 ? [{ ...makeRows(1, 1)[0], totCnt: "2" }] : second,
      });
    });
  // 예고된 페이지에서 확인된 오류는 부분 응답을 반환하는 대신 호출자에게 전달된다.
  await assert.rejects(fetchItemNoticePages(key, "", "selectItemAnncMngV"), /페이지 번호 또는 건수/);
  second = makeRows(1, 1);
  await assert.rejects(fetchItemNoticePages(key, "", "selectItemAnncMngV"), /순번이 누락되거나 반복/);
  // 재수집은 이전 실패와 독립적으로 두 품목을 모두 병합할 수 있다.
  second = makeRows(2, 1);
  const retry = await fetchItemNoticePages(key, "", "selectItemAnncMngV");
  assert.equal(retry.dmItemItemList.length, 2);
});

/**
 * 두 번째 실물품 페이지가 확인될 때만 첫 페이지 순번을 엄격하게 검증하는지 확인한다.
 * @param t 나라장터 요청을 대체하는 컨텍스트.
 */
test("복수 페이지는 최초 순번 누락과 중복을 거부하고 단일 페이지에는 기존 행을 허용한다", async function verifyFirstPageSequences(t) {
  // 순번 누락과 같은 순번의 숫자·문자열 표현이 한 페이지에 있는 기존 공고를 준비한다.
  const malformed = [{ dtlsPrnmNm: "순번 없음" }, { bidPbancItemSqno: 1 }, { bidPbancItemSqno: "001" }];
  let first = malformed;
  let second = [];
  const fetch = t.mock.method(globalThis, "fetch",
    /**
     * 현재 시나리오가 준비한 최초 또는 후속 물품 목록을 반환한다.
     * @param _url 공고 상세 API 주소.
     * @param init 현재 페이지를 담은 요청 설정.
     * @returns 모의 공고 상세 응답.
     */
    async (_url, init) => {
      const { currentPage } = JSON.parse(init.body).dmItemMap;
      return Response.json({ ErrorCode: 0, dmItemMap: detail, dmItemItemList: currentPage === 1 ? first : second });
    });
  // 짧은 단일 페이지와 확인용 후속 응답이 비어 있는 10행 공고 모두 기존 물품을 보존한다.
  assert.deepEqual((await fetchItemNoticePages(key, "", "selectItemAnncMngV")).dmItemItemList, malformed);
  assert.equal(fetch.mock.callCount(), 1);
  first = [...malformed, ...makeRows(2, 7)];
  assert.deepEqual((await fetchItemNoticePages(key, "", "selectItemAnncMngV")).dmItemItemList, first);
  assert.equal(fetch.mock.callCount(), 3);
  // 같은 10행 뒤 실제 후속 물품이 있으면 최초 페이지의 누락을 오류로 처리한다.
  second = makeRows(11, 1);
  await assert.rejects(fetchItemNoticePages(key, "", "selectItemAnncMngV"), /순번이 누락되거나 반복/);
  // 최초 페이지의 순번이 모두 있더라도 숫자와 문자열이 동일 순번이면 거부한다.
  first = [...makeRows(1, 9), { bidPbancItemSqno: "001" }];
  await assert.rejects(fetchItemNoticePages(key, "", "selectItemAnncMngV"), /순번이 누락되거나 반복/);
});

/**
 * 일반공고에 별도 내부 물품 배열이 있으면 그 배열의 페이징과 표시 순서를 우선하는지 확인한다.
 * @param t 나라장터 요청을 대체하는 컨텍스트.
 */
test("별도 내부 물품 배열을 일반 배열과 독립적으로 병합하고 상세에는 내부 물품을 표시한다", async function verifySeparateItemLists(t) {
  // 일반 배열의 행 수와 내부 배열의 전체 건수를 다르게 하여 페이징 기준의 우선순위를 확인한다.
  const regular = [makeRows(101, 1), makeRows(102, 1)];
  const internal = [[{ ...makeRows(1, 1)[0], totCnt: "2", iritemClsfNm: "자체품목 첫째" }],
    [{ ...makeRows(2, 1)[0], iritemClsfNm: "자체품목 둘째" }]];
  const requests = [];
  t.mock.method(globalThis, "fetch",
    /**
     * 각 페이지의 일반 및 내부 물품 배열을 원본 형식으로 돌려준다.
     * @param _url 공고 상세 API 주소.
     * @param init 현재 페이지를 포함하는 요청.
     * @returns 서로 다른 일반·내부 배열이 있는 공고 상세.
     */
    async (_url, init) => {
      const { currentPage } = JSON.parse(init.body).dmItemMap;
      requests.push(currentPage);
      return Response.json({
        ErrorCode: 0, dmItemMap: { ...detail, iritemClsfNoUseYn: "Y" },
        dmItemItemList: regular[currentPage - 1], dmItrlItemItemList: internal[currentPage - 1],
      });
    });
  // 일반 배열은 보존하고 내부 배열은 별도 키에 페이지 순서대로 병합한다.
  const payload = await fetchItemNoticePages(key, "", "selectItemAnncMngV");
  assert.deepEqual(requests, [1, 2]);
  assert.deepEqual(payload.dmItemItemList, regular.flat());
  assert.deepEqual(payload.dmItrlItemItemList, internal.flat());
  // 실제 표에는 내부 물품과 해당 열이 원본 순서대로 렌더링된다.
  const notice = { ...key, title: detail.bidPbancNm, payload };
  const markup = await renderMarkup(await NoticeDetail({ notice, links: {} }));
  assert.match(markup, /자체물품명/);
  assert.deepEqual(markup.match(/자체품목 (?:첫째|둘째)/g), ["자체품목 첫째", "자체품목 둘째"]);
  assert.doesNotMatch(markup, /검증물품-10[12]/);
});

test("일반용역 자체조달 일반공고는 자체물품 사용 시에만 구매대상물품을 표시한다", () => {
  const regular = makeRows(101, 1);
  const internal = [
    {
      ...makeRows(1, 1)[0],
      iritemClsfNm: "자체품목",
    },
  ];

  const scenarios = [
    ["Y", "낙030005", internal, 1],
    ["N", "낙030005", internal, 0],
    [undefined, "낙030005", internal, 0],
    ["Y", "낙030005", [], 0],
    ["Y", "낙030008", internal, 0],
  ];

  for (const [useYn, methodCode, items, expectedCount] of scenarios) {
    const payload = {
      dmItemMap: {
        ...detail,
        prcmBsneSeCd: "03",
        prcmMthoSeCd: "조020002",
        scsbdMthdCd: methodCode,
        iritemClsfNoUseYn: useYn,
      },
      dmItemItemList: regular,
      dmItrlItemItemList: items,
    };

    const table = getNoticeDisplay(payload).find(
      ({ title }) => title === "구매대상물품",
    );

    assert.equal(table?.rows.length ?? 0, expectedCount);

    if (expectedCount > 0) {
      assert.match(JSON.stringify(table.rows), /자체품목/);
      assert.doesNotMatch(JSON.stringify(table.rows), /검증물품-101/);
    }
  }
});

/**
 * 후속 응답의 각 식별자 오류가 실제 워커의 저장 호출 이전에 실패하는지 확인한다.
 * @param t 나라장터와 저장소 경계를 대체하는 컨텍스트.
 */
test("후속 공고번호·차수·페이지 불일치는 워커 실패로 처리하고 기존 저장본을 보존한다", async function verifyMismatchedPages(t) {
  // 외부 DB 없이 PostgreSQL 저장소 인터페이스를 열고 작업에서 사용하는 메서드만 모의 구현한다.
  useTestG2bDatabase(new G2bDatabase(new PostgresDatabase({})));
  t.after(closeG2bDatabase);
  const repository = getG2bRepository();
  // 이전 정상 수집본과 수집 시도 이력을 저장 경계에서 제공한다.
  const saved = { ...key, title: "기존 정상 공고", payload: { dmItemItemList: makeRows(51, 2) } };
  const before = structuredClone(saved);
  /** @returns 실패 이후에도 조회 가능한 이전 정상 공고. */
  t.mock.method(repository, "find", async () => saved);
  /** @returns 모의 수집 시도의 식별자. */
  t.mock.method(repository.collectionAttempts, "start", async () => 1);
  /** 외부 DB에 쓰지 않고 수집 이력 종료만 처리한다. */
  const finish = t.mock.method(repository.collectionAttempts, "finish", async () => {});
  /** 부분 원본을 쓰는 경로가 호출됐는지만 기록한다. */
  const save = t.mock.method(repository, "save", async () => true);

  // 첫 페이지는 정상으로 두고 후속 응답의 식별자를 한 번에 하나씩 바꾼다.
  let secondDetail;
  let secondRows;
  const pages = [];
  t.mock.method(globalThis, "fetch",
    /**
     * 검증 실패를 유발하는 후속 공고 상세 및 공통 부가 자료를 응답한다.
     * @param url 나라장터 API 주소.
     * @param init 현재 페이지 번호가 담긴 요청.
     * @returns 테스트 사례에 따른 공고 상세.
     */
    async (url, init) => {
      if (!new URL(url).pathname.endsWith("/selectItemAnncMngV.do")) {
        return Response.json({ ErrorCode: 0, dlWorkPrgsL: [] });
      }
      const { currentPage } = JSON.parse(init.body).dmItemMap;
      pages.push(currentPage);
      return Response.json(currentPage === 1
        ? { ErrorCode: 0, dmItemMap: detail, dmItemItemList: [{ ...makeRows(1, 1)[0], totCnt: "2" }] }
        : { ErrorCode: 0, dmItemMap: secondDetail, dmItemItemList: secondRows });
    });
  // 공고번호, 차수, 물품 행의 페이지 번호, 상세 맵의 페이지 번호를 독립적으로 검증한다.
  const cases = [
    [{ ...detail, bidPbancNo: "다른공고" }, "2", /상세 응답/],
    [{ ...detail, bidPbancOrd: "002" }, "2", /상세 응답/],
    [detail, "1", /페이지 번호 또는 건수/],
    [{ ...detail, currentPage: "1" }, "2", /페이지 번호 또는 건수/],
  ];
  for (const [responseDetail, currentPage, message] of cases) {
    // 순번은 정상으로 두어 식별자 자체가 실패 원인임을 확인한다.
    secondDetail = responseDetail;
    secondRows = [{ ...makeRows(2, 1)[0], currentPage }];
    const outcome = await executeNoticeJob({
      id: 1, force: true, executions: 1,
      input: { ...key, methodCode: "낙030005", lookup: { rawRevision: key.revision, businessCode: "01", methodCode: "낙030005", scsbdMthdDtlsCrtrNo: "00100" } },
    });
    assert.equal(outcome.kind, "failure");
    assert.match(outcome.error, message);
  }
  // 각 경우 두 번째 페이지에서 중단하며 수집 이력은 실패, 원본 저장은 미호출 상태다.
  assert.deepEqual(pages, [1, 2, 1, 2, 1, 2, 1, 2]);
  for (const call of finish.mock.calls) assert.equal(call.arguments[1], "failed");
  assert.equal(finish.mock.callCount(), cases.length);
  assert.equal(save.mock.callCount(), 0);
  assert.deepEqual(await repository.find(key), before);
});

test("제조 여부는 일반용역 일반공고에 표시하고 경쟁적대화의 기존 조건을 유지한다", () => {
  const scenarios = [
    ["01", "낙030005", "제한없음", true],
    ["03", "낙030005", "제한없음", true],
    ["01", "낙030008", "제한없음", false],
    ["03", "낙030008", "제한없음", false],
    ["03", "낙030005", undefined, false],
    ["03", "낙030005", "", false],
  ];

  for (const [businessCode, methodCode, value, expected] of scenarios) {
    const payload = {
      dmItemMap: {
        ...detail,
        prcmBsneSeCd: businessCode,
        scsbdMthdCd: methodCode,
        mnftrItemLmtYnNm: value,
      },
    };

    const section = getNoticeDisplay(payload).find(
      ({ title }) => title === "입찰자격",
    );

    const field = section?.fields.find(({ label }) => label === "제조 여부");

    assert.equal(Boolean(field), expected);

    if (expected) {
      assert.equal(field.value, value);
    }
  }
});

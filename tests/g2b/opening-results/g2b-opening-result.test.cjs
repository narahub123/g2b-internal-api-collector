const assert = require("node:assert/strict");
const { test } = require("node:test");
const { initializeRepository } = require("../../helpers/g2b-test-setup.cjs");
const { findMaintenance } = require("../../../src/shared/api/g2b/g2b-maintenance");
const { POST: postNotice } = require("../../../app/api/notices/route");
const {
  POST: postOpeningResults,
} = require("../../../app/api/opening-results/[number]/[revision]/route");
const { maintenancePage, success, session, collectedAt, key, mockFetch } = require("../../helpers/g2b-test-fixtures.cjs");
const { repository, queue, executeNoticeJob } = initializeRepository();
const { drainNoticeJobs, acceptedJob } =
  require("../../helpers/g2b-notice-jobs.cjs").createNoticeJobs({
    queue,
    executeNoticeJob,
    postNotice,
  });

test("유찰·입찰취소·재입찰과 구형 유찰의 일반·강제 수집은 예정가격을 조회하지 않는다", async (t) => {
  const {
    collectOpeningResult,
  } = require("../../../src/features/collect-g2b/api/opening-results");
  let detailVersion = "최초 수집";
  const priceCalls = [];
  mockFetch(t, (path, options) => {
    if (path === "/") return session();
    const input = JSON.parse(options.body);
    if (path.endsWith("/selectRsvePrceInfo.do")) {
      priceCalls.push(input.dlSrchPbancInfoInM.bidPrgrsOrd);
      return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    if (path.endsWith("/selectOnbsRsltRbid.do")) {
      return success({
        result: {
          bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: detailVersion },
          reBidInfo: [],
        },
      });
    }
    if (path.endsWith("/selectOnbsRsltFbid.do")) {
      return success({
        result: {
          bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: detailVersion },
        },
      });
    }
    assert.ok(path.endsWith("/selectNtcPstList.do"), path);
    return success({ dlPstL: [] });
  });
  const cases = [
    ["001", "유찰"],
    ["002", "입찰취소"],
    ["003", "재입찰"],
    ["004", undefined],
  ];
  for (const force of [false, true]) {
    for (const [openingRevision, status] of cases) {
      const openingKey = {
        number: "R26BK90000125",
        revision: "000",
        openingRevision,
      };
      const query = {
        ...openingKey,
        classification: "1",
        businessCode: "01",
        ...(status ? { status } : {}),
      };
      await collectOpeningResult(openingKey, [query], force);
      const saved = await repository.findOpeningResult(openingKey);
      const { detail } = saved.results[0];
      assert.equal(
        (status === "재입찰" ? detail.bidPrgrs : detail).prcsRsn,
        detailVersion,
      );
      assert.equal(saved.notice, null);
    }
    detailVersion = "강제 재수집";
  }
  assert.deepEqual(priceCalls, []);
});

test("개찰완료 분류만 예정가격을 요청하며 강제 재수집 오류는 기존 가격을 보존하고 실패로 기록한다", async (t) => {
  const {
    collectOpeningResult,
  } = require("../../../src/features/collect-g2b/api/opening-results");
  const openingKey = {
    number: "R26BK90000124",
    revision: "000",
    openingRevision: "001",
  };
  const queries = [
    { ...openingKey, classification: "1", businessCode: "01", status: "유찰" },
    {
      ...openingKey,
      classification: "2",
      businessCode: "01",
      status: "개찰완료",
    },
    {
      ...openingKey,
      classification: "3",
      businessCode: "01",
      status: "개찰완료",
    },
  ];
  const priceCalls = [];
  let failPrice = false;
  mockFetch(t, (path, options) => {
    if (path === "/") return session();
    const input = JSON.parse(options.body);
    if (path.endsWith("/selectRsvePrceInfo.do")) {
      const pbancInfo = input.dlSrchPbancInfoInM;
      priceCalls.push(pbancInfo.bidClsfNo);
      return failPrice
        ? new Response(null, { status: 500 })
        : success({ pbancInfo, rsvePrceList: [] });
    }
    if (path.endsWith("/selectOnbsRsltFbid.do")) {
      return success({ result: { bidPrgrs: input.dlSrchOnbsRsltBidInM } });
    }
    if (path.endsWith("/selectOnbsRsltSbidGods.do")) {
      return success({
        result: {
          bidInfo: input.dlSrchOnbsRsltBidInM,
          etcData: {},
          successBidInfo: [],
        },
      });
    }
    assert.ok(path.endsWith("/selectNtcPstList.do"), path);
    return success({ dlPstL: [] });
  });

  await collectOpeningResult(openingKey, queries);
  await collectOpeningResult(openingKey, queries);
  assert.deepEqual(priceCalls, ["2"]);
  const price = (await repository.findOpeningResult(openingKey)).price;
  assert.equal(price.pbancInfo.bidClsfNo, "2");

  failPrice = true;
  await assert.rejects(
    collectOpeningResult(openingKey, queries, true),
    AggregateError,
  );
  assert.deepEqual(priceCalls, ["2", "2"]);
  assert.deepEqual(
    (await repository.findOpeningResult(openingKey)).price,
    price,
  );
  const failure = (
    await repository.collectionAttempts.overview("opening-results")
  ).failures.find(
    ({ number, revision, openingRevision }) =>
      number === openingKey.number &&
      revision === openingKey.revision &&
      openingRevision === openingKey.openingRevision,
  );
  const [diagnostic] = JSON.parse(failure.diagnostics).errors;
  assert.equal(failure.status, "failed");
  assert.match(diagnostic.message, /예정가격/);
  assert.equal(diagnostic.cause.response.status, 500);
  assert.match(diagnostic.cause.stack, /request\.ts:\d+:\d+/);
});

test("개찰차수의 점검은 부분 저장을 보류하고 일반 오류는 성공 자료를 저장한다", async (t) => {
  await repository.save({
    ...key,
    collectedAt,
    title: "기존 공고",
    payload: {},
  });

  const openingKey = { ...key, openingRevision: "001" };
  const previous = {
    ...openingKey,
    collectedAt,
    results: ["1", "2"].map((classification) => ({
      query: { ...openingKey, classification, businessCode: "업130020" },
      detail: { prcsRsn: "기존 결과" },
    })),
  };
  await repository.saveOpeningResult(previous);
  let useMaintenance = true;
  mockFetch(t, (path, options) => {
    if (path === "/") return session();
    if (path.endsWith("/selectOnbsRsltFbid.do")) {
      const input = JSON.parse(options.body).dlSrchOnbsRsltBidInM;
      if (input.bidClsfNo === "2")
        return useMaintenance
          ? maintenancePage()
          : new Response(null, { status: 500 });
      return success({
        result: { bidPrgrs: { ...input, prcsRsn: "새 결과" } },
      });
    }
    return success({ dlPstL: [] });
  });
  const request = new Request("http://localhost", { method: "POST" });
  const context = { params: Promise.resolve(key) };
  const deferred = await postOpeningResults(request, context);
  assert.equal(deferred.status, 503);
  assert.deepEqual((await deferred.json()).failedRevisions, ["001"]);
  assert.deepEqual(await repository.findOpeningResult(openingKey), previous);

  useMaintenance = false;
  t.mock.method(console, "error", () => {});
  assert.equal((await postOpeningResults(request, context)).status, 502);
  const updated = await repository.findOpeningResult(openingKey);
  assert.notEqual(updated.collectedAt, collectedAt);
  assert.equal(
    updated.results.find(({ query }) => query.classification === "1").detail
      .prcsRsn,
    "새 결과",
  );
  assert.equal(
    updated.results.find(({ query }) => query.classification === "2").detail
      .prcsRsn,
    "기존 결과",
  );
  const failure = (
    await repository.collectionAttempts.overview("opening-results")
  ).failures.find(
    ({ number, revision, openingRevision }) =>
      number === openingKey.number &&
      revision === openingKey.revision &&
      openingRevision === openingKey.openingRevision,
  );
  assert.equal(failure.status, "failed");
  assert.equal(failure.hasData, true);
  const diagnostics = JSON.parse(failure.diagnostics);
  assert.equal(diagnostics.errors.length, 1);
  assert.equal(diagnostics.errors[0].details["개찰 분류"], "2");
  assert.equal(diagnostics.errors[0].cause.response.status, 500);
  assert.match(diagnostics.errors[0].cause.stack, /request\.ts:\d+:\d+/);
});

test("적격심사는 차수·분류별로 보충하고 재수집 오류 또는 점검에서 기존 자료를 보존한다", async (t) => {
  const {
    collectOpeningResult,
  } = require("../../../src/features/collect-g2b/api/opening-results");
  const number = "R26BK90000123";
  const openingKey = { number, revision: "000", openingRevision: "001" };
  const nextKey = { ...openingKey, openingRevision: "002" };
  const makeQueries = (key) =>
    ["1", "2", "3"].map((classification) => ({
      ...key,
      classification,
      businessCode: "01",
      status: "개찰완료",
      endpoint: "selectOnbsRsltSbidGods",
    }));
  const detail = (classification, title) => ({
    bidInfo: {
      bidPbancNo: number,
      bidPbancOrd: "000",
      bidPbancNm: title,
      scsbdMthdCd: classification === "3" ? "낙030002" : "낙030001",
    },
    etcData: {},
    successBidInfo: [],
  });
  const queries = makeQueries(openingKey);
  for (const key of [openingKey, nextKey])
    await repository.saveOpeningResult({
      ...key,
      collectedAt,
      notice: null,
      price: null,
      results: makeQueries(key).map((query) => ({
        query,
        detail: detail(query.classification, "기존 공고"),
      })),
    });
  let failure = "";
  const reviews = [];
  mockFetch(t, (path, options) => {
    if (path === "/") return session();
    const input = JSON.parse(options.body);
    if (path.endsWith("/selectOnbsRsltSbidGods.do")) {
      return success({
        result: detail(input.dlSrchOnbsRsltBidInM.bidClsfNo, "새 공고"),
      });
    }
    if (path.endsWith("/selectBidInfo.do"))
      return success({ bidPbanc: input.dlParamM });
    if (path.endsWith("/selectQlemRsltJdgmntList.do")) {
      const id = input.dlParamM;
      reviews.push([id.bidPrgrsOrd, id.bidClsfNo]);
      if (id.bidClsfNo === "1" && failure === "maintenance")
        return maintenancePage();
      if (id.bidClsfNo === "1" && failure === "error")
        return new Response(null, { status: 500 });
      return success({
        dlSelectYnM: { selectYn: "Y" },
        qlemRsltJdgmntList:
          id.bidClsfNo === "2"
            ? []
            : [{ ...id, grpNm: `업체-${id.bidPrgrsOrd}-${id.bidClsfNo}` }],
      });
    }
    if (path.endsWith("/selectRsvePrceInfo.do"))
      return success({
        pbancInfo: {
          bidPbancNo: number,
          bidPbancOrd: "000",
          bidClsfNo: "1",
          bidPrgrsOrd: "001",
        },
        rsvePrceList: [],
      });
    return success({ dlPstL: [] });
  });
  await collectOpeningResult(openingKey, queries);
  await collectOpeningResult(openingKey, queries);
  await collectOpeningResult(nextKey, makeQueries(nextKey));
  assert.deepEqual(reviews.sort(), [
    ["001", "1"],
    ["001", "2"],
    ["002", "1"],
    ["002", "2"],
  ]);
  const entries = async (key) =>
    (await repository.findOpeningResult(key)).results;
  const first = (await entries(openingKey))[0].qualificationReview;
  assert.equal(
    first.judgmentResponse.qlemRsltJdgmntList[0].grpNm,
    "업체-001-1",
  );
  assert.equal(
    (await entries(nextKey))[0].qualificationReview.judgmentResponse
      .qlemRsltJdgmntList[0].grpNm,
    "업체-002-1",
  );
  assert.equal((await entries(openingKey))[1].qualificationReview, null);
  assert.equal((await entries(openingKey))[2].qualificationReview, undefined);

  failure = "error";
  await assert.rejects(
    collectOpeningResult(openingKey, queries, true),
    (error) =>
      error.errors.length === 1 &&
      error.errors[0].message === "적격심사결과 조회 실패",
  );
  assert.deepEqual((await entries(openingKey))[0].qualificationReview, first);
  assert.equal(
    (await entries(openingKey))[0].detail.bidInfo.bidPbancNm,
    "새 공고",
  );
  assert.equal(
    reviews.filter(([ord, clsf]) => ord === "001" && clsf === "2").length,
    2,
  );

  const beforeMaintenance = await repository.findOpeningResult(openingKey);
  failure = "maintenance";
  await assert.rejects(
    collectOpeningResult(openingKey, queries, true),
    (error) => Boolean(findMaintenance(error)),
  );
  assert.deepEqual(
    await repository.findOpeningResult(openingKey),
    beforeMaintenance,
  );
});

test("연기공고의 HTTP 200 점검 HTML은 다른 공지 오류보다 우선하며 개찰차수를 보존한다", async (t) => {
  const noticeKey = { number: "R26BK00000002", revision: "000" };
  await repository.save({
    ...noticeKey,
    title: "저장된 공고",
    collectedAt,
    payload: {},
  });
  const openingKey = { ...noticeKey, openingRevision: "001" };
  const query = {
    ...openingKey,
    classification: "1",
    businessCode: "업130020",
  };
  const previous = {
    ...openingKey,
    collectedAt,
    results: [{ query, detail: { prcsRsn: "기존 결과" } }],
  };
  await repository.saveOpeningResult(previous);
  let postponementCalls = 0;
  mockFetch(t, async (path, options) => {
    if (path === "/") return session();
    const input = JSON.parse(options.body);
    if (path.endsWith("/selectOnbsRsltFbid.do")) {
      return success({
        result: {
          bidPrgrs: { ...input.dlSrchOnbsRsltBidInM, prcsRsn: "새 결과" },
        },
      });
    }
    if (path.endsWith("/selectRsvePrceInfo.do")) {
      return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    assert.ok(path.endsWith("/selectNtcPstList.do"), path);
    // 같은 API 경로에서 1182는 연기공고, 1727은 분류별 개찰 공지에 해당한다.
    if (input.dlPstM.clsfPritmSqno === "1182") {
      postponementCalls++;
      // 일반 오류가 먼저 완료돼도 나중에 확인한 점검이 우선해야 한다.
      await new Promise(setImmediate);
      return maintenancePage();
    }
    assert.equal(input.dlPstM.clsfPritmSqno, "1727");
    return new Response(null, { status: 500 });
  });

  const response = await postOpeningResults(
    new Request("http://localhost", { method: "POST" }),
    {
      params: Promise.resolve(noticeKey),
    },
  );
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.equal(result.code, "g2b_maintenance");
  assert.deepEqual(result.failedRevisions, ["001"]);
  assert.equal(postponementCalls, 1);
  assert.deepEqual(await repository.findOpeningResult(openingKey), previous);
});

test("미저장 공고의 전체 수집 결과를 개찰 요청에 공유하고 차수별 성공과 실패를 반환한다", async (t) => {
  const fetchedNotices = [];
  const fetchedOpenings = [];
  // 제외 분류 판정 뒤 실제 목록 요청을 보낸 공고번호를 추적한다.
  const listedNotices = new Set();
  let failSecond = true;
  t.mock.method(console, "error", () => {});
  mockFetch(t, async (path, options) => {
    if (path === "/") return session();
    const input = JSON.parse(options.body);
    // 22번 공고는 진행현황 없이 개찰 목록에서만 유찰 분류를 제공한다.
    if (path.endsWith("/selectOnbsRsltClsfList.do")) {
      // 익명 세션이 없는 요청은 접근권한 오류로 거부한다.
      if (!new Headers(options.headers).get("Cookie")) return Response.json({ ErrorCode: -801 }, { status: 403 });
      // 첫 페이지의 목록 전용 분류 다음에는 정상 빈 페이지를 반환한다.
      const { bidPbancNo, bidPbancOrd, firstIndex } = input.dlSrchOnbsRsltClsfListInM;
      listedNotices.add(bidPbancNo);
      const onbsRsltClsfList = bidPbancNo === "R26BK00000022" && firstIndex === 1
        ? [{ bidPbancNo, bidPbancOrd, bidPrgrsOrd: "003", bidClsfNo: "9", bidPgstCd: "유찰", prcmBsneSeCd: "03" }]
        : [];
      return success({ result: { onbsRsltClsfList } });
    }
    if (path.endsWith("/selectItemAnncMngV.do")) {
      const { bidPbancNo, bidPbancOrd, scsbdMthdCd } = input.dmItemMap;
      if (bidPbancNo === "R26BK00000699") {
        return success({
          dmItemMap: { bidPbancNo, bidPbancOrd, bidPbancNm: "관련 공고" },
        });
      }
      fetchedNotices.push({ bidPbancNo, scsbdMthdCd });
      await new Promise(setImmediate);
      return success({
        dmItemMap: {
          bidPbancNo,
          bidPbancOrd,
          bidPbancNm: "새 공고",
          prcmBsneSeCd: "03",
          relaPbancNo: "R26BK00000699-000",
        },
        dlBidBasePgstL:
          ["R26BK00000022", "R26BK00000023"].includes(bidPbancNo)
            // 제외 분류로 목록 조회를 시작하되 그 행 자체는 목록의 상세 후보에 존재하지 않는다.
            ? [{ bidPbancNo, bidPbancOrd, bidPrgrsOrd: "000", bidClsfNo: "1", bidClsfYn: "Y" }]
            : ["001", "002"].map((bidPrgrsOrd) => ({
                bidPbancNo,
                bidPbancOrd,
                bidPrgrsOrd,
                bidClsfNo: "1",
                bidPgstCd: "입160005",
              })),
      });
    }
    if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    if (path.endsWith("/selectRsvePrceInfo.do")) {
      return success({ pbancInfo: input.dlSrchPbancInfoInM, rsvePrceList: [] });
    }
    assert.ok(path.endsWith("/selectOnbsRsltFbid.do"), path);
    const detail = input.dlSrchOnbsRsltBidInM;
    fetchedOpenings.push(detail.bidPrgrsOrd);
    if (detail.bidPbancNo === "R26BK00000024" && detail.bidPrgrsOrd === "002")
      return maintenancePage();
    if (failSecond && detail.bidPrgrsOrd === "002")
      return new Response(null, { status: 500 });
    return success({ result: { bidPrgrs: detail } });
  }, undefined, true);
  const requestOpening = (number, body) =>
    postOpeningResults(
      new Request("http://localhost", { method: "POST", body }),
      { params: Promise.resolve({ number, revision: "000" }) },
    );
  const body = JSON.stringify({ methodCode: "METHOD" });
  const responses = await Promise.all([
    requestOpening("R26BK00000021", body),
    requestOpening("R26BK00000021", body),
  ]);
  const ids = await Promise.all(
    responses.map(async (response) => {
      assert.equal(response.status, 202);
      return (await response.json()).jobId;
    }),
  );
  assert.equal(ids[0], ids[1]);
  await drainNoticeJobs();
  for (const id of ids) {
    const job = await queue.get(id);
    assert.equal(job.status, "retry_wait");
    const result = job.result;
    assert.equal(result.noticeSaved, true);
    assert.deepEqual(result.targetRevisions, ["001", "002"]);
    assert.deepEqual(result.succeededRevisions, ["001"]);
    assert.deepEqual(result.failedRevisions, ["002"]);
  }
  assert.deepEqual(fetchedNotices, [
    { bidPbancNo: "R26BK00000021", scsbdMthdCd: "METHOD" },
  ]);
  assert.deepEqual(fetchedOpenings.sort(), ["001", "002"]);
  assert.ok(
    await repository.find({ number: "R26BK00000021", revision: "000" }),
  );

  failSecond = false;
  // 관리자 목록 갱신 요청이 들어와도 저장 공고에 Y가 없으면 기존 직접 상세 경로를 유지한다.
  assert.equal((await requestOpening("R26BK00000021", JSON.stringify({ includeList: true }))).status, 200);
  assert.equal(fetchedNotices.length, 1);
  assert.deepEqual(fetchedOpenings.slice(2).sort(), ["001", "002"]);
  // 진행현황 없이 목록으로 확인한 유찰 상세가 실제 저장되었는지 확인한다.
  const fromList = await acceptedJob(await requestOpening("R26BK00000022"));
  assert.equal(fromList.status, "succeeded");
  assert.deepEqual(fromList.result.targetRevisions, ["003"]);
  const savedFromList = await repository.findOpeningResult({ number: "R26BK00000022", revision: "000", openingRevision: "003" });
  assert.equal(savedFromList?.results[0].query.classification, "9");

  // 정상 빈 목록으로 수집을 마친 공고는 재시도 없이 빈 배열을 저장한다.
  const absent = await acceptedJob(await requestOpening("R26BK00000023"));
  assert.equal(absent.status, "succeeded");
  assert.equal(absent.result.noticeSaved, true);
  assert.deepEqual(absent.result.targetRevisions, []);
  assert.deepEqual((await repository.find({ number: "R26BK00000023", revision: "000" }))?.documents?.openingList, []);
  // Y가 없던 21번 공고에서는 상세만 조회하고 목록 요청은 생성하지 않는다.
  assert.deepEqual([...listedNotices].sort(), ["R26BK00000022", "R26BK00000023"]);
  const deferred = await acceptedJob(await requestOpening("R26BK00000024"));
  assert.equal(deferred.status, "pending");
  const result = deferred.result;
  assert.equal(result.noticeSaved, false);
  assert.deepEqual(result.succeededRevisions, ["001"]);
  assert.deepEqual(result.failedRevisions, ["002"]);
  assert.equal(
    await repository.find({ number: "R26BK00000024", revision: "000" }),
    null,
  );
  assert.equal(
    (await requestOpening("OPEN-BAD", '{"methodCode":2}')).status,
    400,
  );
  assert.ok(
    !fetchedNotices.some(({ bidPbancNo }) => bidPbancNo === "OPEN-BAD"),
  );
});

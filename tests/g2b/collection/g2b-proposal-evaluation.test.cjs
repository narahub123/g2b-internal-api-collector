const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { session, success, group, mockFetch, maintenancePage } = require("../../helpers/g2b-test-fixtures.cjs");

/** 공고 워커에서 배정요청만 실패시켜도 정상 자료 저장과 완료 결과가 보존되는지 확인한다. */
test("평가위원 배정요청 조회 실패는 경고로 기록하고 이미 수집한 결과를 보존한다", async (t) => {
  // 저장 호출 경계에서 재조회용 원본과 수집 이력 인수를 캡처한다.
  let saved = null;
  const completions = [];
  const repository = {
    find: async () => saved,
    findUsableNotice: async () => saved,
    save: async (notice) => {
      saved = JSON.parse(JSON.stringify(notice));
      return true;
    },
    collectionAttempts: {
      start: async () => 1,
      finish: async (...args) => { completions.push(args); },
    },
  };
  const repoPath = require.resolve("../../../src/server/g2b/repository");
  const original = require.cache[repoPath];
  require.cache[repoPath] = { id: repoPath, filename: repoPath, loaded: true, exports: {
    getG2bRepository: () => repository,
    prepareNoticeLookupConnection: () => {},
  } };
  t.after(() => {
    if (original) require.cache[repoPath] = original;
    else delete require.cache[repoPath];
  });

  // 제안요청 상세에서만 실제 제안요청 식별값을 돌려준다.
  const input = { number: "R26BK01783006", revision: "000", methodCode: "",
    lookup: { businessCode: "03", rawRevision: "000", registrationType: "통050002" } };
  let step = "첫 수집";
  let rfpNo = "R26DH00063189";
  let releaseAssignment = "Y";
  let assignmentCalls = 0;
  let evaluationCalls = 0;
  let releaseEvaluation = "Y";
  let qualitativeCount = 1;
  let quantitativeCount = 1;
  let failEvaluation = false;

  // 정성·정량평가표의 공통 상세 응답을 구성한다.
  const evaluationRows = [
    {
      evstNo: "1",
      maxLvel: 2,
      evlPritmNoDepth1: "1",
      evlPritmNmDepth1: "수행능력",
      evlPritmNoDepth2: "1",
      evlPritmNmDepth2: "사업이해도",
      bulkEvlcrtCn: "사업 이해 수준 평가",
      alptScr: 20,
    },
  ];
  // 제안요청 원본 API의 접근 거부와 배정요청 경고를 구분해 검증한다.
  let denyProposal = false;
  const assignmentRows = [
    { lclsfNm: "정보통신", mclsfNm: "정보기술관리", sclsfNm: "정보기술운영·유지", elmbAlotDmndNbpsCnt: 4 },
    { lclsfNm: "정보통신", mclsfNm: "정보보호", sclsfNm: "정보보안", elmbAlotDmndNbpsCnt: 2 },
    { lclsfNm: "정보통신", mclsfNm: "정보보호", sclsfNm: "개인정보보호", elmbAlotDmndNbpsCnt: 2 },
  ];
  // 공개 첨부와 별도로 평가위원 응답의 HTTP, 검증, 점검, 성공 상태를 바꾼다.
  mockFetch(t, (path, options) => {
    if (path === "/") return session();
    if (path.endsWith("/srchWorkPrgs.do")) return success({ dlWorkPrgsL: [] });
    if (path.endsWith("/selectBidPbacNoCnt.do")) return success({ result: { scsbdMthdCd: "낙030005", scsbdMthdDtlsCrtrNo: "" } });
    if (path.endsWith("/selectNtcPstList.do")) return success({ dlPstL: [] });
    if (path.endsWith("/selectItemAnncMngV.do")) return success({ dmItemMap: {
      bidPbancNo: input.number, bidPbancOrd: input.revision, bidPbancNm: step, prcmBsneSeCd: "03",
      rfpNo: "R26REQUEST", rfpOrd: "001", scsbdMthdCd: "낙030005", itemPbancUntyAtchFileNo: group,
    } });
    if (path.endsWith("/selectUntyAtchFileList.do")) return success({ dlUntyAtchFileL: [{
      untyAtchFileNo: group, atchFileSqno: "1", scrnIndtYn: "Y", dwnldPrmsYn: "Y", orgnlAtchFileNm: step + ".pdf",
    }] });
    // 실제 제안요청의 접근 거부는 조기 등록이 활성화된 경우에도 수집 실패로 기록한다.
    if (path.endsWith("/selectRfpDtl.do") && denyProposal) return new Response(null, { status: 403 });
    if (path.endsWith("/selectRfpDtl.do")) return success({
      dlRfpM: { rfpNo, rfpOrd: "000", ctrtImplPicYn: "",
        elmbAlotDmndWrtYn: "Y", elmbAlotRlsYn: releaseAssignment, evstRlsYn: releaseEvaluation },
      qlteEvstCnt: qualitativeCount,
      qnfcEvstCnt: quantitativeCount,
      dlUntyAtchFileL: ["첨020196", "첨020066", "첨020109", "첨020195", "첨020197"].map((code, index) => ({
        rfpAtchFileKndCd: code, rfpAtchDocRlsYn: "Y", rfpUntyAtchFileNo: group,
        rfpAtchFileSqno: String(index + 1), orgnlAtchFileNm: code + ".pdf",
      })),
    });
    // 제안요청정보 평가표의 요청 식별자와 상세 조회 조건을 검증한다.
    if (path.endsWith("/selectPbancWrtEvstInfo.do")) {
      evaluationCalls++;

      assert.equal(options.method, "POST");
      assert.equal(options.headers.get("submissionid"),
        "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_EvstPV_wframe_popupCnts_sbmSrch");

      const body = JSON.parse(options.body);
      const code = body.dlEvlCommM.evlTyCd;

      assert.ok(["평010002", "평010001"].includes(code));
      assert.deepEqual(body, {
        dlEvlCommM: {
          bidPbancNo: input.number,
          bidPbancOrd: input.revision,
          evlTyCd: code,
          evlStepVal: "1",
        },
      });

      if (failEvaluation) {
        return new Response(null, { status: 503 });
      }

      return success({ dlEvstInfoL: evaluationRows });
    }

    assert.match(path, /selectPrpsEvlAlotHopeSpflListTab\.do$/);
    assert.equal(options.method, "POST");
    // 성공한 원본 요청과 동일한 팝업 화면 식별자가 두 헤더에 모두 전달되어야 한다.
    assert.equal(options.headers.get("submissionid"),
      "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_ElmbAlotPV_wframe_popupCnts_sbmPrpsEvlAlotHopeSpfl");
    assert.deepEqual(JSON.parse(options.headers.get("menu-info")),
      { menuNo: "01051", menuCangVal: "PRPC006_01", bsneClsfCd: "%EC%97%85130025", scrnNo: "06146" });
    assert.deepEqual(JSON.parse(options.body), { dlPrpsEvlAlotHopeSpflM: {
      rfpNo, rfpOrd: "000", elmbSpflCd: "", elmbSpflNm: "", elmbSpflClsfCd: "",
      upElmbSpflCd: "", elmbAlotDmndScrnIndtOdr: "", elmbAlotDmndNbpsCnt: "", searchType: "",
    } });
    assignmentCalls++;
    if (step === "첫 수집") return new Response(null, { status: 503 });
    if (step === "형식 오류") return success();
    if (step === "점검") return maintenancePage();
    return success({ result: step === "빈 결과" ? [] : assignmentRows });
  });
  const { executeNoticeJob } = require("../../../src/features/collect-g2b/api/collect-and-save-notice");
  const { assignmentResultKey } = require("../../../src/entities/notice/model/proposal-evaluation");
  const { getNoticeProposalFiles, getPublicProposalRows } = require("../../../src/entities/notice/model/notice-display");
  const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");

  /** 워커 결과와 실제 저장 호출에 전달된 본문 및 첨부를 확인한다. */
  async function collect() {
    const result = await executeNoticeJob({ id: 1, input, force: true, executions: 1 });
    assert.equal(result.kind, "success", result.error);
    assert.equal(completions.at(-1)[1], "succeeded");
    assert.equal(saved.title, step);
    assert.equal(saved.documents.attachments.dlUntyAtchFileL[0].orgnlAtchFileNm, step + ".pdf");
    assert.equal(saved.documents.proposal.dlUntyAtchFileL.length, 5);
    return saved.documents.proposal[assignmentResultKey];
  }

  assert.equal(await collect(), undefined);
  assert.match(JSON.stringify(completions.at(-1)[3]), /평가위원 배정요청 조회/);
  step = "정상";
  assert.deepEqual(await collect(), assignmentRows);
  for (const failedStep of ["형식 오류", "점검"]) {
    step = failedStep;
    assert.deepEqual(await collect(), assignmentRows);
    assert.match(JSON.stringify(completions.at(-1)[3]), /평가위원 배정요청 조회/);
  }

  // 접두사에 해당하는 문서는 화면에서만 빠지며 다운로드 해석은 유지된다.
  assert.equal(getPublicProposalRows(saved.payload, saved.documents).length, 5);
  const screenFiles = getNoticeProposalFiles(saved.payload, saved.documents);
  assert.equal(screenFiles.length, 3);
  assert.ok(screenFiles.every(({ href }) => href?.includes("/proposal-download?")));
  const markup = await renderMarkup(await NoticeDetail({ notice: saved, links: {} }));
  assert.match(markup, /aria-expanded="true"[^>]*>3건 · 총 8명/);
  // 기존 비활성화 버튼 대신 수집된 평가표의 제목과 건수를 표시한다.
  assert.match(markup, /평가표 \(필수제안 포함\)/);
  assert.match(markup, /정성평가표\(1\)/);
  assert.match(markup, /정량평가표 및 BMT 결과\(1\)/);
  // CSS 클래스가 아닌 실제 disabled 속성의 존재 여부를 검증한다.
  assert.doesNotMatch(
    markup,
    /<button\b[^>]*\sdisabled(?:=""|(?=[\s>]))[^>]*>정성평가표/,
  );

  // 정성평가표와 정량평가표가 원본 순서대로 저장되었는지 확인한다.
  assert.deepEqual(
    saved.documents.proposal.evaluationSheets.map(({ code, count }) => ({
      code,
      count,
    })),
    [
      { code: "평010002", count: 1 },
      { code: "평010001", count: 1 },
    ],
  );

  for (const sheet of saved.documents.proposal.evaluationSheets) {
    assert.deepEqual(sheet.detail.dlEvstInfoL, evaluationRows);
  }
  assert.match(markup, /예산산출내역서[\s\S]+제안요청서[\s\S]+정성평가표[\s\S]+3건 · 총 8명[\s\S]+기타문서/);
  assert.doesNotMatch(markup, /긴급발주사유서|대기업참여제한예외사유서/);

  // 정상 빈 배열이 이전 결과를 지우며 비공개 상태에서는 API를 생략한다.
  step = "빈 결과";
  assert.deepEqual(await collect(), []);
  releaseAssignment = "N";
  rfpNo = "A26DH00063189";
  assert.equal(await collect(), undefined);
  assert.equal(assignmentCalls, 5);
  assert.equal(getNoticeProposalFiles(saved.payload, saved.documents).length, 5);

  // 평가표 조회 실패 시 동일한 제안요청의 이전 상세를 보존한다.
  step = "평가표 정상 수집";
  await collect();

  failEvaluation = true;
  step = "평가표 조회 실패";
  await collect();

  for (const sheet of saved.documents.proposal.evaluationSheets) {
    assert.equal(sheet.failed, true);
    assert.deepEqual(sheet.detail.dlEvstInfoL, evaluationRows);
  }

  // 제안요청번호가 변경되면 이전 평가표를 재사용하지 않는다.
  rfpNo = "B26DH00063189";
  step = "제안요청 변경";
  await collect();

  for (const sheet of saved.documents.proposal.evaluationSheets) {
    assert.equal(sheet.failed, true);
    assert.equal(sheet.detail, undefined);
  }

  // 등록 건수가 0이면 상세 API를 호출하지 않는다.
  failEvaluation = false;
  qualitativeCount = 0;
  quantitativeCount = 0;
  const callsBeforeZero = evaluationCalls;

  step = "평가표 등록 건수 0";
  await collect();

  assert.equal(evaluationCalls, callsBeforeZero);
  assert.deepEqual(saved.documents.proposal.evaluationSheets, [
    { code: "평010002", count: 0 },
    { code: "평010001", count: 0 },
  ]);

  // 평가표가 비공개이면 등록 건수가 있어도 상세를 조회하지 않는다.
  releaseEvaluation = "N";
  qualitativeCount = 1;
  quantitativeCount = 1;

  step = "평가표 비공개";
  await collect();

  assert.equal(evaluationCalls, callsBeforeZero);
  assert.equal(saved.documents.proposal.evaluationSheets, undefined);  


  // 조기 등록을 활성화하고 제안요청 API만 실제 실패시키는 경우를 검증한다.
  denyProposal = true;
  // 접근 거부가 한 번 진단에 전달되는지 검사할 모의 기록 함수다.
  const recordFailure = t.mock.fn();
  // 실제 파일을 등록하지 않고 조기 등록 경로만 활성화한다.
  const publish = t.mock.fn();
  // 워커가 사용하는 수집 진입점에서 제안요청 및 조기 등록 결과를 확인한다.
  const { collectNotice } = require("../../../src/features/collect-g2b/api/notices");
  const { notice } = await collectNotice(input, input.methodCode, recordFailure, input.lookup, publish);
  // 대상 공고의 접근 거부는 여전히 오류 진단과 문서 상태로 남으며 배정요청은 시작하지 않는다.
  assert.equal(recordFailure.mock.callCount(), 1);
  assert.match(recordFailure.mock.calls[0].arguments[0].message, /접근이 거부/);
  assert.ok(notice.documents.unavailable.includes("proposal"));
  assert.equal(notice.documents.proposalAccessDenied, true);
  assert.equal(notice.documents.proposal, undefined);
  assert.equal(assignmentCalls, 5);
});


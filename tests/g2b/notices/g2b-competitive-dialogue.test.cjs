// 공고 표시와 저장용 날짜를 실제 프로젝트 변환기로 검사한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");
const {
  getNoticeDisplay,
  getNoticeAttachmentFiles,
} = require("../../../src/entities/notice/model/notice-display");
const { noticeQueryData } = require("../../../src/server/g2b/repository/query-data");

/** 실제 공용 상세에서 평가표 두 단계가 각 원본 위치의 독립 섹션으로 표시되는지 검증한다. */
test("경쟁적대화 상세는 공개된 평가표만 단계별 독립 섹션으로 표시한다", async function verifyCompetitiveEvaluationSections() {
  // 실제 상세 렌더러와 서버 마크업 검증 도구를 불러온다.
  const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
  const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
  // 교부 첨부의 독립 섹션도 표시해 평가표와의 상대 순서를 확인한다.
  const payload = {
    dmItemMap: detail,
    dmEvlStepMap: { evlSysUtztnYn: "Y" },
    dmLastRfpDtbn: { evlSysUtztnYn: "Y", rfpDtbnDt: "2027/01/10 10:00", untyAtchFileNo: "599375d8-4026-4d3a-afda-1c1854bc166e" },
  };
  // 단계별 평가유형과 등록 건수를 다르게 만들어 연결 대상의 뒤바뀜을 검사한다.
  const firstStage = { step: "1", sheets: [{ code: "평010001", count: 1, detail: { dlEvstInfoL: [{ evlPritmNmDepth1: "기본 평가항목" }] } }] };
  const secondStage = { step: "2", sheets: [{ code: "평010002", count: 2, detail: { dlEvstInfoL: [{ evlPritmNmDepth1: "최종 평가항목" }] } }] };
  const notice = {
    number: detail.bidPbancNo, revision: "000", title: "경쟁적대화 공고", payload,
    documents: { evaluation: { category: "평070011", stages: [firstStage, secondStage] }, finalRfpAttachments: { dlUntyAtchFileL: [] } },
  };
  // 두 평가표는 각 본문 바로 뒤에 독립 제목과 아코디언 버튼으로 나타난다.
  const html = await renderMarkup(await NoticeDetail({ notice, links: {} }));
  const triggers = [...html.matchAll(/<h2\b[^>]*>\s*<button\b[^>]*>((?:경쟁적대화에 의한 계약|최종제안요청서 교부내용)(?:-평가표)?|최종제안요청서교부-(?:평가표|첨부파일))</g)];
  assert.deepEqual(triggers.map((match) => match[1]), [
    "경쟁적대화에 의한 계약", "경쟁적대화에 의한 계약-평가표",
    "최종제안요청서 교부내용", "최종제안요청서교부-평가표", "최종제안요청서교부-첨부파일",
  ]);
  assert.match(html, /경쟁적대화에 의한 계약-평가표[\s\S]*정량적평가\(1\)[\s\S]*최종제안요청서교부-평가표[\s\S]*정성적평가\(2\)/);
  // 저장된 최종표가 있어도 교부가 철회되면 해당 섹션을 노출하지 않는다.
  const unissued = await renderMarkup(await NoticeDetail({
    notice: { ...notice, payload: { ...payload, dmLastRfpDtbn: { evlSysUtztnYn: "Y" } } }, links: {},
  }));
  assert.match(unissued, /경쟁적대화에 의한 계약-평가표/);
  assert.doesNotMatch(unissued, /최종제안요청서교부-평가표/);
  // 활성 단계라도 표시할 행이 없으면 평가 제목을 생성하지 않는다.
  const empty = await renderMarkup(await NoticeDetail({
    notice: { ...notice, documents: { evaluation: { category: "평070011", stages: [{ ...firstStage, sheets: [] }] } } }, links: {},
  }));
  assert.doesNotMatch(empty, /경쟁적대화에 의한 계약-평가표|최종제안요청서교부-평가표/);
});

// 첨부 응답의 일정 식별 코드와 제출 일시를 재현한다.
const proposal = {
  subject: "기본제안서 제출",
  startDtNm: "EVLSTEPFLFMTSTNG_EVLDOCSBMSNBGNGDT",
  endDtNm: "EVLSTEPFLFMTSTNG_EVLDOCSBMSNDDLNDT",
  startDt: "2026/12/18 18:00:00",
  endDt: "2027/01/06 15:00:00",
};

// 전자 제출과 활성화하지 않은 평가시스템을 포함한 일반용역 경쟁적대화 공고다.
const detail = { bidPbancNo: "R26BK01915068", prcmBsneSeCd: "03", scsbdMthdCd: "낙030008" };

/** 저장용 파생값에서 원래 입찰서 일시를 우선하고 경쟁적대화의 누락값만 보완하는지 검증한다. */
test("경쟁적대화의 기본제안서 일정은 비어 있는 입찰서 일정만 보완한다", function verifySubmissionDates() {
  // 일반 입찰서 제출 행으로 인식되는 원본 코드와 일시를 준비한다.
  const bid = { endDtNm: "BIDPBANC_SLPRRCPTDDLNDT", startDt: "2027/02/01 10:00", endDt: "2027/02/05 11:00" };
  // 원본 날짜, 부분 누락, 코드 우선, 명칭 대체, 일반 공고와 빈 일정을 같은 저장용 진입점에서 검증한다.
  const cases = [
    [detail, [proposal], ["2026-12-18 18:00:00", "2027-01-06 15:00:00"]],
    [detail, [proposal, bid], ["2027-02-01 10:00:00", "2027-02-05 11:00:00"]],
    [detail, [proposal, { ...bid, endDt: null }], ["2027-02-01 10:00:00", "2027-01-06 15:00:00"]],
    [detail, [proposal, { ...bid, startDt: " " }], ["2026-12-18 18:00:00", "2027-02-05 11:00:00"]],
    [detail, [{ subject: proposal.subject, endDt: bid.endDt }, { ...proposal, subject: "" }], ["2026-12-18 18:00:00", "2027-01-06 15:00:00"]],
    [detail, [{ subject: "기본제안서  제출", endDt: proposal.endDt }], [null, "2027-01-06 15:00:00"]],
    [detail, [{ subject: "공고게시", startDt: proposal.startDt }], [null, null]],
    [{ ...detail, scsbdMthdCd: "낙030005" }, [proposal], [null, null]],
  ];
  // 각 응답으로 재수집 시 저장할 목록 파생값을 만든다.
  for (const [dmItemMap, dmItemList1, expected] of cases) {
    // 실제 저장 경로가 기록할 두 필드가 같은 응답의 기대값과 일치해야 한다.
    const { fields } = JSON.parse(noticeQueryData({ payload: { dmItemMap, dmItemList1 } }, true));
    assert.deepEqual([fields.submission, fields.deadline], expected);
  }
});

/** 교부 여부에 따른 안내와 상세 필드, 원본 섹션 순서 및 일반 공고의 분리 여부를 검증한다. */
test("경쟁적대화 상세는 교부일시로 최종제안요청서 공개를 제어한다", function verifyDisclosure() {
  // 표준공고가 아닌 경우의 안내 제한과 교부일시 없는 응답을 재현한다.
  const payload = {
    dmItemMap: { ...detail, stdPbancDocAplcnYn: "N", rgnLmtYn: "N", rgnLmtCn: "숨길 지역" },
    dmItemGuidMap: { bulkPbancGuidCn: "숨길 공고안내", bulkSbmsnDocCn: "숨길 제출서류 안내" },
    dmItemList1: [proposal],
    dmEvlStepMap: { evlMaagSeNm: "수요기관", evlDocSbmsnElctHdwrSeNm: "없음" },
    dmLastRfpDtbn: { rfpDtbnDt: null, risuRsn: "숨길 사유" },
  };
  // 공용 상세가 소비하는 섹션 모델에서 경쟁적대화의 순서와 미교부 분기를 확인한다.
  const before = getNoticeDisplay(payload);
  const titles = before.map(({ title }) => title);
  assert.ok(titles.indexOf("공고일반") < titles.indexOf("안내사항"));
  assert.ok(titles.indexOf("입찰진행정보") < titles.indexOf("경쟁적대화에 의한 계약"));
  assert.ok(titles.indexOf("경쟁적대화에 의한 계약") < titles.indexOf("최종제안요청서 교부내용"));
  assert.deepEqual(before.find(({ title }) => title === "최종제안요청서 교부내용").fields.map(({ value }) => value),
    ["※ 최종제안요청서가 교부되면 교부내용이 표기됩니다."]);
  // 미교부 안내만 표시할 때는 다운로드 버튼을 노출하지 않는다.
  assert.doesNotMatch(JSON.stringify(before), /bidInvalidityGuide/);
  assert.doesNotMatch(JSON.stringify(before), /숨길/);

  // 교부일시와 변경 차수를 제공하여 교부 상태, 변경 안내와 원본 차수 순서를 확인한다.
  const issued = {
    rfpDtbnDt: "2027/01/10 10:00",
    bfRfpDtbnOrd: "001,000",
    bfRfpDtbnYn: "Y,N",
    risuRsn: "일정 변경",
    evlSysUtztnNm: "이용안함",
    onbsPlacNm: "나라장터",
  };
  // 전용 표시 패스가 교부 응답 자체를 변형하지 않는지 함께 검사한다.
  const expectedRaw = { ...issued };
  const after = getNoticeDisplay({ ...payload, dmLastRfpDtbn: issued });
  const fields = after.find(({ title }) => title === "최종제안요청서 교부내용").fields;
  // 교부 후에는 기타 안내에만 입찰무효 자료 버튼을 표시한다.
  assert.deepEqual(fields.filter(({ bidInvalidityGuide }) => bidInvalidityGuide).map(({ label }) => label),
    ["최종제안요청서교부내용 기타"]);
  assert.deepEqual(fields.slice(0, 3).map(({ value }) => value), ["교부(교부일시 : 2027/01/10 10:00 )", "001-Y / 000-N", "일정 변경"]);
  assert.match(after.find(({ title }) => title === "안내사항").fields[0].guidanceLines.flat().map(({ text }) => text).join(""), /교부내용이 변경/);
  assert.deepEqual(issued, expectedRaw);

  // 같은 응답을 일반 공고로 처리하면 경쟁적대화 전용 섹션을 반환하지 않는다.
  const ordinary = getNoticeDisplay({ ...payload, dmItemMap: { ...detail, scsbdMthdCd: "낙030005" } });
  assert.ok(ordinary.every(({ title }) => title !== "최종제안요청서 교부내용" && title !== "경쟁적대화에 의한 계약"));
  // 같은 교부 데이터가 있어도 일반 공고에 다운로드 버튼을 표시하지 않는다.
  assert.doesNotMatch(JSON.stringify(ordinary), /bidInvalidityGuide/);
});

/** 경쟁적대화의 참가가능지역 안내 문구가 공동수급방식에 따라 변경되는지 검증한다. */
test("경쟁적대화의 참가가능지역 안내는 공동수급방식에 따라 문구를 변경한다", function verifyRegionGuidance() {
  // 참가가능지역과 원본 안내 문구를 구성한다.
  const guidance = "본 공고에 단독으로 입찰 참여하는 경우";
  const regionDetail = {
    ...detail,
    rgnLmtYn: "Y",
    rgnLmtCn: "서울특별시",
    rgnLmtGuidCn: guidance,
  };
  // 공동수급방식이 없으면 단독입찰 문구만 변경하고 값이 있으면 원본을 유지한다.
  for (const [method, expected] of [
    [undefined, "본 공고에 입찰 참여하는 경우"],
    ["", "본 공고에 입찰 참여하는 경우"],
    ["공동수급방식", guidance],
  ]) {
    const dmItemMap = { ...regionDetail, jintSyddCmnMthoCd: method };
    const sections = getNoticeDisplay({ dmItemMap });
    const fields = sections.find(({ title }) => title === "입찰자격").fields;
    assert.equal(fields.find(({ label }) => label === "참가가능지역").value, `서울특별시\n${expected}`);
    assert.equal(dmItemMap.rgnLmtGuidCn, guidance);
  }
  // 지역제한이 적용되지 않으면 참가가능지역 안내를 표시하지 않는다.
  const unrestricted = getNoticeDisplay({
    dmItemMap: { ...regionDetail, rgnLmtYn: "N" },
  });
  assert.doesNotMatch(JSON.stringify(unrestricted), /본 공고에/);
});

/** 경쟁적대화 안내사항의 표시 조건과 교부 상태별 문구 및 서식을 검증한다. */
test("경쟁적대화 안내사항은 최종공고 여부와 교부 상태에 따라 표시한다", function verifyNoticeGuidance() {
  // 교부일시와 최초·변경 차수에 따른 안내 문구를 검증한다.
  for (const [number, issuedAt, round, expected] of [
    ["R26BK01915068", undefined, undefined, "※ 기본제안요청서가 교부"],
    ["R26BK01915068", "2027/01/10 10:00", "000", "※ 최종제안요청서가 교부"],
    ["R26BK01915068", "2027/01/10 10:00", "001", "※ 최종제안요청서가 교부내용이 변경"],
    ["T26BK01915068", "2027/01/10 10:00", "000", "※ 최종제안요청서가 교부"],
    ["T26BK01915068", "2027/01/10 10:00", "001", "※ 최종제안요청서가 교부내용이 변경"],
    ["20261234567", "2027/01/10 10:00", "001", "※ 최종제안요청서가 교부"],
    ["20261234567", "2027/01/10 10:00", "002", "※ 최종제안요청서가 교부내용이 변경"],
  ]) {
    const payload = {
      dmItemMap: { ...detail, bidPbancNo: number, lastPbancYn: "Y" },
      dmLastRfpDtbn: { rfpDtbnDt: issuedAt, bfRfpDtbnOrd: round },
    };
    const sections = getNoticeDisplay(payload);
    const lines = sections.find(({ title }) => title === "안내사항").fields[0].guidanceLines;
    // 교부 상태 안내는 원본 문구와 빨간색·굵게 서식을 유지한다.
    assert.deepEqual(lines[0][0], { text: expected, color: "red", bold: true });
    // 교부 전후에 대응하는 안내 문구와 파란색·굵게·밑줄 서식을 검증한다.
    if (issuedAt) {
      assert.deepEqual(lines[1][1], {
        text: "최종제안요청서 교부안내서 등을 반드시 확인하여 입찰서 및 최종제안서 제출 등",
        color: "blue",
        bold: true,
        underline: true,
      });
      assert.deepEqual(lines[2][0], {
        text: "     (최종제안서와 가격입찰서의 제출이 완료된 건에 대해서만 본 입찰이 유효합니다.)",
        color: "red",
        bold: true,
      });
    } else {
      assert.deepEqual(lines[2][2], {
        text: "최종제안요청서 교부이후에 공개",
        color: "blue",
        bold: true,
        underline: true,
      });
    }
    // 최종공고가 아니면 교부 상태와 관계없이 안내사항 전체를 숨긴다.
    const hidden = getNoticeDisplay({
      ...payload,
      dmItemMap: { ...payload.dmItemMap, lastPbancYn: "N" },
    });
    assert.ok(hidden.every(({ title }) => title !== "안내사항"));
    // 최종공고 여부가 누락된 기존 응답에서는 안내사항을 유지한다.
    const unspecified = getNoticeDisplay({
      ...payload,
      dmItemMap: { ...payload.dmItemMap, lastPbancYn: undefined },
    });
    assert.ok(unspecified.some(({ title }) => title === "안내사항"));
  }
});

/** 최종제안요청서 교부내용 기타의 표시 조건과 고정 문구 및 서식을 검증한다. */
test("경쟁적대화 최종제안요청서 교부내용 기타는 교부 후 원본 문구와 서식을 표시한다", function verifyFinalRequestGuidance() {
  // 교부일시가 없는 응답에서는 기타 안내 문구를 표시하지 않는다.
  const payload = {
    dmItemMap: detail,
    dmLastRfpDtbn: { rfpDtbnDt: null },
  };
  const before = getNoticeDisplay(payload);
  const beforeFields = before.find(({ title }) => title === "최종제안요청서 교부내용").fields;
  assert.ok(beforeFields.every(({ label }) => label !== "최종제안요청서교부내용 기타"));

  // 교부일시가 있는 응답에서는 기타 안내 문구를 표시한다.
  const after = getNoticeDisplay({
    ...payload,
    dmLastRfpDtbn: { rfpDtbnDt: "2027/01/10 10:00" },
  });
  const afterFields = after.find(({ title }) => title === "최종제안요청서 교부내용").fields;
  const guidance = afterFields.find(({ label }) => label === "최종제안요청서교부내용 기타");

  // 원본 안내 문구의 문단 순서, 색상 및 들여쓰기를 검증한다.
  assert.deepEqual(guidance.guidanceLines, [
    [
      { text: "조달청 입찰참가등록 가능시간은 평일 09:00~18:00 이며, 토요일, 일요일 및 공휴일은 업무처리가 불가합니다." },
    ],
    [
      { text: "※ 본 입찰에 참여하는 업체는 입찰참가자격등록마감일시까지 나라장터에 경쟁입찰참가자격등록(특히 물품, 업종 등 자격제한 사항 필히 확인)을 해야 합니다.", color: "red" },
    ],
    [
      { text: "※ 입찰참가자는 첨부된 주요 입찰무효 사유 안내자료를 반드시 숙지하여 주시기 바랍니다.(공동수급체로 입찰에 참여하는 경우 공동수급체 구성원 모두 해당)", color: "red" },
    ],
    [
      { text: "※ 보증서 접수마감일시를 입력하지 않은 경우에는, 입찰서 접수마감일 전일 18시까지 제출이 가능합니다.", color: "blue" },
    ],
    [
      { text: "    (단, 입찰보증금지급각서로 대체하는 경우 보증금이 면제됩니다.)", color: "blue" },
    ],
  ]);
});

/** 경쟁적대화 첨부파일의 섹션 제목과 공개 조건 및 공통 첨부 목록을 검증한다. */
test("경쟁적대화 첨부파일은 화면표시여부가 null인 파일도 표시한다", function verifyCompetitiveAttachments() {
  // 화면표시여부와 파일명에 따른 첨부파일 표시 조건을 재현한다.
  const attachmentList = [
    { atchFileSqno: 1, orgnlAtchFileNm: "공고서.hwp", scrnIndtYn: "Y", atchFileKndCd: "첨020297" },
    { atchFileSqno: 2, orgnlAtchFileNm: "기본제안요청서.pdf", scrnIndtYn: null, atchFileKndCd: "첨020066" },
    { atchFileSqno: 3, orgnlAtchFileNm: "비공개.pdf", scrnIndtYn: "N" },
    { atchFileSqno: 4, orgnlAtchFileNm: "표시여부누락.pdf" },
    { atchFileSqno: 5, orgnlAtchFileNm: "", scrnIndtYn: null },
    { atchFileSqno: 6, orgnlAtchFileNm: "", scrnIndtYn: "Y" },
  ];
  const documents = {
    attachments: { dlUntyAtchFileL: attachmentList },
  };

  // 경쟁적대화와 일반공고의 섹션 제목 및 첨부파일 표시 조건과 문서구분 명칭을 비교한다.
  for (const [method, title, excludedTitle, expected, expectedTypes] of [
    ["낙030008", "경쟁적대화-첨부파일", "파일첨부", ["공고서.hwp", "기본제안요청서.pdf"], ["공고서(원본)", "제안요청서"]],
    ["낙030005", "파일첨부", "경쟁적대화-첨부파일", ["공고서.hwp"], ["공고서(원본)"]],
  ]) {
    const payload = {
      dmItemMap: { ...detail, scsbdMthdCd: method },
    };
    const sections = getNoticeDisplay(payload, documents);
    const section = sections.find((section) => section.title === title);

    // 상세 표시 모델과 공통 첨부파일 목록이 같은 파일을 반환해야 한다.
    assert.ok(section);
    assert.ok(sections.every((section) => section.title !== excludedTitle));
    assert.deepEqual(section.rows.map((row) => row[section.columns.indexOf("파일명")].value), expected);
    assert.deepEqual(getNoticeAttachmentFiles(payload, documents).map(({ filename }) => filename), expected);

    // 경쟁적대화와 일반공고에 동일한 공통 문서구분 명칭을 적용하는지 확인한다.
    assert.deepEqual(getNoticeAttachmentFiles(payload, documents).map(({ documentType }) => documentType), expectedTypes);

    // 표시 가능한 첨부파일이 없으면 첨부파일 섹션 전체를 숨긴다.
    const hiddenDocuments = {
      attachments: { dlUntyAtchFileL: attachmentList.slice(2) },
    };
    const hidden = getNoticeDisplay(payload, hiddenDocuments);
    assert.ok(hidden.every((section) => section.title !== title));
    assert.deepEqual(getNoticeAttachmentFiles(payload, hiddenDocuments), []);
  }
});

/** 일반용역 경쟁적대화의 공동면허 항목 값 변환 및 표시 조건을 검증한다. */
test("경쟁적대화 공동면허 항목은 원본 코드에 따라 표시 문구를 변환한다", function verifyJointLicenseFields() {
  const cases = [
    ["N", "Y", "면허보유여부 체크함", "사전확인"],
    ["Y", "N", "면허보유여부 체크안함", "확인안함"],
    ["X", "X", "면허보유여부 체크안함", "확인안함"],
    ["", "", undefined, undefined],
    [null, null, undefined, undefined],
    [undefined, undefined, undefined, undefined],
    ["N", "", "면허보유여부 체크함", undefined],
    ["", "Y", undefined, "사전확인"],
  ];

  const licenseLabel = "공동수급협정서공동면허보유체크여부";
  const confirmationLabel = "공동수급협정서면허사전확인여부";

  // 일반용역 경쟁적대화의 값 변환과 빈 값 숨김을 확인한다.
  for (const [license, confirmation, expectedLicense, expectedConfirmation] of cases) {
    const dmItemMap = {
      ...detail,
      agrtLcnsLmtExcpYn: license,
      agrtLcnsIdntTrgtYn: confirmation,
    };

    const original = { ...dmItemMap };
    const sections = getNoticeDisplay({ dmItemMap });
    const fields = sections.find(({ title }) => title === "공고일반").fields;

    assert.equal(
      fields.find(({ label }) => label === licenseLabel)?.value,
      expectedLicense,
    );
    assert.equal(
      fields.find(({ label }) => label === confirmationLabel)?.value,
      expectedConfirmation,
    );

    // 표시 값 변환이 원본 응답을 변경하지 않는지 확인한다.
    assert.deepEqual(dmItemMap, original);
  }

  // 물품 경쟁적대화 및 일반공고에서는 두 항목을 표시하지 않는다.
  for (const dmItemMap of [
    { ...detail, prcmBsneSeCd: "01" },
    { ...detail, scsbdMthdCd: "낙030005" },
  ]) {
    const sections = getNoticeDisplay({
      dmItemMap: {
        ...dmItemMap,
        agrtLcnsLmtExcpYn: "N",
        agrtLcnsIdntTrgtYn: "Y",
      },
    });

    const fields = sections.find(({ title }) => title === "공고일반").fields;

    assert.ok(fields.every(({ label }) =>
      label !== licenseLabel && label !== confirmationLabel,
    ));
  }
});

// 공고 표시와 저장용 날짜를 실제 프로젝트 변환기로 검사한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../scripts/register-project-typescript.cjs");
const { getNoticeDisplay } = require("../../../src/entities/notice/model/notice-display");
const { noticeQueryData } = require("../../../src/server/g2b/repository/query-data");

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
  assert.deepEqual(fields.slice(0, 3).map(({ value }) => value), ["교부(교부일시 : 2027/01/10 10:00 )", "001-Y / 000-N", "일정 변경"]);
  assert.match(after.find(({ title }) => title === "안내사항").fields[0].guidanceLines.flat().map(({ text }) => text).join(""), /교부내용이 변경/);
  assert.deepEqual(issued, expectedRaw);

  // 같은 응답을 일반 공고로 처리하면 경쟁적대화 전용 섹션을 반환하지 않는다.
  const ordinary = getNoticeDisplay({ ...payload, dmItemMap: { ...detail, scsbdMthdCd: "낙030005" } });
  assert.ok(ordinary.every(({ title }) => title !== "최종제안요청서 교부내용" && title !== "경쟁적대화에 의한 계약"));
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

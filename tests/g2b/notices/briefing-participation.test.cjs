const assert = require("node:assert/strict");
const { test } = require("node:test");
const React = require("react");
// 기존 테스트의 TypeScript·JSX 설정을 사용하고 저장소 초기화는 생략한다.
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");

const { canLookUpBriefingParticipation } = require("../../../src/entities/notice/model/briefing-participation");
const { toBriefingResult } = require("../../../src/features/notice-briefing/model");

// 조회에 사용하는 공고 키와 사업자등록번호다.
const key = { number: "R26BK01619004", revision: "000" };
const businessNumber = "6168122531";
// 제공된 두 업체 조회 사례의 번호와 응답 공통 문구다.
const registeredNumber = "6078178313";
const registeredGroup = "CN0100000228663";
const unregisteredGroup = "CN0100000000005";
const sharedMessage = "아래와 같이 설명회 참가업체 명단에 등록되었습니다. 이 공고 건은 설명회 참가여부로 투찰제한을 하지 않습니다.";
const unregisteredDetail = { msg: sharedMessage, docExcStatCd: "공670003", presentStaffId: "C7007785G0002", bidPrcpLmtYn: "Y", table: 3 };
// 실제 등록 응답의 식별자와 신청정보를 보존해 빈 응답과 비교한다.
const registeredDetail = {
  ...unregisteredDetail, bidPbancNo: key.number, bidPbancOrd: key.revision, etpsUntyGrpNo: registeredGroup,
  jbttlNm: "이사", prntNm: "전재민", techQlfcCn: "실내건축공사업", etpsNm: "&#40;주&#41;항도건설", rprsvNm: "전응선",
};
const unrestrictedNotice = "이 공고 건은 설명회 참가여부로 투찰제한을 하지 않습니다.";
const checkNotice = "현장설명회 참가 여부에 따른 투찰제한은 공고문을 확인해 주세요.";

/**
 * 유형과 날짜를 바꿔 조회 조건을 검사할 저장 공고를 만든다.
 * @param code 상세 원본 업무 코드.
 * @param date 원본 현장설명일시.
 * @returns 공고 상세 업무 코드와 자체조달 조건을 담은 저장본.
 */
function savedNotice(code, date = "202612151000") {
  return { ...key, payload: { dmItemMap: { prcmBsneSeCd: code, pbancBfssDt: date, prcmMthoSeCd: "조020002" } } };
}

test("현장설명 참가조회는 세 유형의 날짜 조건과 저장 출처를 확인한다", () => {
  // 과거 저장본도 업무 코드와 날짜가 있으면 해당 분류를 사용한다.
  for (const code of ["07", "03", "05"]) {
    assert.equal(canLookUpBriefingParticipation(savedNotice(code)), true);
    assert.equal(canLookUpBriefingParticipation(savedNotice(code, "")), false);
  }
  // 일반용역은 공백을 제거한 날짜와 원본 자체조달 코드를 모두 검사한다.
  assert.equal(canLookUpBriefingParticipation(savedNotice("03", " ")), false);
  const general = savedNotice("03");
  general.payload.dmItemMap.prcmMthoSeCd = "조020001";
  assert.equal(canLookUpBriefingParticipation(general), false);

  // 상세 원본 코드가 없는 경우 저장 코드나 전용 출처가 일치하면 허용한다.
  assert.equal(canLookUpBriefingParticipation({ ...savedNotice(undefined), businessCode: "07" }), true);
  assert.equal(canLookUpBriefingParticipation({ ...savedNotice(undefined), documents: { technicalService: true } }), true);
  assert.equal(canLookUpBriefingParticipation(savedNotice(undefined)), false);
  assert.equal(canLookUpBriefingParticipation({ ...savedNotice("07"), businessCode: "05" }), false);

  // 제외 유형은 대상 유형 코드나 일시가 섞여 있어도 우선 제외한다.
  for (const exclusion of [
    { payload: { ...savedNotice("07").payload, dlUntyBidPbancM: {} } },
    { payload: { ...savedNotice("07").payload, result: { bidPbancMap: {} } } },
    { documents: { foreignGoods: true } },
    { documents: { linkedInstitution: true } },
  ]) {
    assert.equal(canLookUpBriefingParticipation({ ...savedNotice("07"), ...exclusion }), false);
  }
});

test("거짓 수집 표식은 유효한 공고 업무 코드와 충돌하지 않는다", () => {
  // 거짓 표식이 저장된 공사·일반·기술용역은 실제 업무 코드로 판단한다.
  for (const code of ["07", "03", "05"]) {
    assert.equal(canLookUpBriefingParticipation({
      ...savedNotice(code),
      documents: { construction: false, technicalService: false },
    }), true);
  }
  // 거짓 표식만으로는 유형을 정할 수 없으며 유효한 코드 사이의 충돌은 유지한다.
  assert.equal(canLookUpBriefingParticipation({
    ...savedNotice(undefined), documents: { construction: false, technicalService: false },
  }), false);
  assert.equal(canLookUpBriefingParticipation({
    ...savedNotice("07"), documents: { construction: false, technicalService: true },
  }), false);
});

test("사용자·관리자 상세에서 참가조회 버튼을 대상 공고의 현장설명일시 옆에 표시한다", async (t) => {
  // 실제 화면의 저장소 조회만 대체하고 공통 상세와 Dialog는 그대로 렌더링한다.
  const repositoryPath = require.resolve("../../../src/server/g2b/repository");
  const original = require.cache[repositoryPath];
  let notice;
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
  t.after(() => {
    if (original) require.cache[repositoryPath] = original;
    else delete require.cache[repositoryPath];
  });
  const { G2bDetailPage } = require("../../../src/_pages/g2b/ui/G2bDetailPage");
  const { NoticeDetailPage } = require("../../../src/_pages/admin/g2b/notices/ui/NoticeDetailPage");
  const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
  const detailProps = { section: "notices", params: Promise.resolve(key), searchParams: Promise.resolve({}) };

  /** @returns 사용자 페이지가 구성한 상세 본문. 라우터가 필요한 목록 복귀 버튼은 제외한다. */
  async function loadDetail() {
    const page = await G2bDetailPage(detailProps);
    return React.Children.toArray(page.props.children).at(-1);
  }

  // 세 유형의 기존 날짜 라벨과 포맷을 유지하며 날짜 다음에만 버튼이 나타난다.
  for (const [code, documents] of [["07", { construction: {} }], ["03", undefined], ["05", { technicalService: true }]]) {
    notice = { ...savedNotice(code), title: "현장설명 공고", documents };
    const detail = await loadDetail();
    const markup = await renderMarkup(detail);
    assert.match(markup, /<dt[^>]*>현장설명회?일시<\/dt><dd><div[^>]*><div[^>]*>2026\/12\/15 10:00<\/div><button[^>]*>현장설명참가조회<\/button>/);
    assert.equal(markup.match(/>현장설명참가조회<\/button>/g)?.length, 1);

    // 관리자도 같은 위치에 표시하며 제목 액션은 기존 재수집 버튼을 유지한다.
    const adminPage = await NoticeDetailPage({ params: detailProps.params });
    const adminDetail = React.Children.toArray(adminPage.props.children).find((child) => child.type === NoticeDetail);
    assert.equal(adminDetail.props.renderActions(key).props.children.type.name, "RecollectButton");
    // 제목 액션의 관리자 컨텍스트를 생략해 공통 상세의 일시 행을 확인한다.
    const adminMarkup = await renderMarkup(React.cloneElement(adminDetail, { renderActions: undefined }));
    assert.match(adminMarkup, /<dt[^>]*>현장설명회?일시<\/dt><dd><div[^>]*><div[^>]*>2026\/12\/15 10:00<\/div><button[^>]*>현장설명참가조회<\/button>/);
    assert.equal(adminMarkup.match(/>현장설명참가조회<\/button>/g)?.length, 1);
  }

  // 전용 수집 표식이 없는 과거 저장 공고에서도 일시 값과 버튼이 한 행에 표시된다.
  for (const [code, businessCode] of [["07", undefined], ["05", undefined], [undefined, "07"], [undefined, "05"]]) {
    notice = { ...savedNotice(code), title: "과거 저장 공고", businessCode };
    assert.equal(canLookUpBriefingParticipation(notice), true);
    const detail = await loadDetail();
    const markup = await renderMarkup(detail);
    assert.match(markup, /<dt[^>]*>현장설명회일시<\/dt><dd><div[^>]*><div[^>]*>2026\/12\/15 10:00<\/div><button[^>]*>현장설명참가조회<\/button>/);
    assert.equal(markup.match(/>현장설명참가조회<\/button>/g)?.length, 1);

    // 슬롯을 제공하지 않는 호출에서는 과거 공고의 기존 표시를 유지한다.
    const commonMarkup = await renderMarkup(React.cloneElement(detail, { briefingParticipationAction: undefined }));
    assert.doesNotMatch(commonMarkup, /현장설명회?일시|>현장설명참가조회<\/button>/);
  }

  // 일시가 숨겨지는 공고와 유형 충돌로 조회가 제외된 공고에는 버튼이 없다.
  notice = { ...savedNotice("03", ""), title: "현장설명 일시 없음" };
  assert.doesNotMatch(await renderMarkup(await loadDetail()), />현장설명참가조회<\/button>/);
  notice = { ...savedNotice("03"), title: "업무 코드 충돌", businessCode: "07" };
  const excludedMarkup = await renderMarkup(await loadDetail());
  assert.match(excludedMarkup, />2026\/12\/15 10:00<\/div>/);
  assert.doesNotMatch(excludedMarkup, />현장설명참가조회<\/button>/);
  // 관리자 상세도 같은 유형 충돌 검사로 조회 버튼을 제외한다.
  const excludedAdmin = await NoticeDetailPage({ params: detailProps.params });
  const excludedAdminDetail = React.Children.toArray(excludedAdmin.props.children).find((child) => child.type === NoticeDetail);
  assert.equal(excludedAdminDetail.props.briefingParticipationAction, undefined);
});

test("등록 상태와 실제 응답에 포함된 신청 항목만 표시한다", () => {
  // 실제 등록 사례와 같은 기대 식별자로 정상·부분·불일치 응답을 변환한다.
  const target = { ...key, groupNumber: registeredGroup };
  // 공개 전에는 신청 정보 값이 들어 있어도 반환하지 않는다.
  assert.deepEqual(toBriefingResult({ table: "1", prntNm: "참가 담당자", bidPrcpLmtYn: "Y" }, target),
    { status: "preparing", fields: [], bidRestrictionNotice: checkNotice });
  // 요청 식별자가 일치하면 일부 신청정보만 있어도 등록 상태와 표시할 필드를 반환한다.
  assert.deepEqual(toBriefingResult({
    table: "3", bidPbancNo: key.number, bidPbancOrd: key.revision, etpsUntyGrpNo: registeredGroup,
    jbttlNm: "&#160;", etpsNm: "&#40;주&#41;항도건설", bidPrcpLmtYn: "Y", msg: sharedMessage,
  }, target), {
    status: "registered", fields: [{ label: "업체명", value: "(주)항도건설" }], bidRestrictionNotice: unrestrictedNotice,
  });
  // 식별자와 값 중 한쪽이 불완전하면 확인 불가로 표시하고 신청정보를 전달하지 않는다.
  for (const detail of [
    { ...registeredDetail, bidPbancOrd: undefined },
    { ...unregisteredDetail, bidPbancNo: key.number, bidPbancOrd: key.revision, etpsUntyGrpNo: registeredGroup },
  ]) {
    assert.deepEqual(toBriefingResult(detail, target), { status: "unconfirmed", fields: [], bidRestrictionNotice: unrestrictedNotice });
  }
  // 공고번호, 차수 또는 업체가 다른 응답은 오류 처리한다.
  for (const field of ["bidPbancNo", "bidPbancOrd", "etpsUntyGrpNo"]) {
    assert.throws(() => toBriefingResult({ ...registeredDetail, [field]: "다른 값" }, target), { status: 502 });
  }
  // 그 외 값은 미참가가 아니라 표시할 결과가 없는 상태로 변환한다.
  for (const result of [undefined, {}, { table: 2 }, { table: 4 }]) {
    assert.deepEqual(toBriefingResult(result, target), { status: "unavailable", fields: [] });
  }
});

test("조회 API가 사용자 범위, 요청 형식 및 업체 응답 실패를 처리한다", async (t) => {
  // DB 연결 없이 사용자 범위와 조회 대상 검증을 실제 라우트에서 검사한다.
  // 관리자 상세 테스트가 먼저 불러온 인증 가드도 동일한 세션 모듈을 참조한다.
  const session = require("../../../src/server/auth/business-session");
  t.mock.method(session, "verifyBusinessUser", async () => ({ status: "authenticated", user: { id: "member" } }));
  const repositoryPath = require.resolve("../../../src/server/g2b/repository");
  const businessStorePath = require.resolve("../../../src/server/g2b/repository/business-information");
  let notice = savedNotice("07");
  let options = [];
  // 현재 사용자가 등록한 업체만 보완할 수 있는 저장소를 재현한다.
  let registeredGroupRecord;
  let writes = 0;
  const localModules = {
    [repositoryPath]: { getG2bRepository: () => ({ find: async () => notice }), getG2bDatabase: () => ({}) },
    [businessStorePath]: { openBusinessInformation: () => ({
      registeredBusinessGroup: async (userId, number) => {
        assert.equal(userId, "member");
        return number === registeredNumber ? registeredGroupRecord : undefined;
      },
      saveBusinessGroup: async (userId, id, number, groupNumber) => {
        assert.deepEqual([userId, id, number], ["member", 1, registeredNumber]);
        writes++;
        registeredGroupRecord = { id, groupNumber };
        return groupNumber;
      },
      listForUser: async (id) => {
        assert.equal(id, "member");
        return options;
      },
    }) },
  };
  // 테스트 동안만 조회 저장소를 대체하고 실제 연결은 열지 않는다.
  for (const [filename, exports] of Object.entries(localModules)) {
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
  }
  const { GET, POST } = require("../../../app/api/notices/[number]/[revision]/briefing-participation/route");
  const url = "http://localhost/api/notices/R26BK01619004/000/briefing-participation";
  const context = { params: Promise.resolve(key) };
  /** @returns 직접 입력 형식으로 작성한 참가조회 요청. */
  function request(value = "607-81-78313") {
    return new Request(url, { method: "POST", body: JSON.stringify({ businessNumber: value }) });
  }
  // 익명 세션 발급과 두 API의 호출 순서 및 유형을 검사한다.
  const paths = [];
  const businessSearchPath = "/fu/fuu/fuua/PrsnMbrOgdp/selectEtpsListTotCnt.do";
  const participationPath = "/pb/pba/pbab/FildBfssPrcpAply/selectFildBfssPtcpEtps.do";
  let outcome = "registered";
  t.mock.method(globalThis, "fetch", async (address, init) => {
    const path = new URL(address).pathname;
    paths.push(path);
    if (path === "/") {
      if (outcome === "session") return new Response("", { status: 500 });
      return new Response("", { headers: { "Set-Cookie": "JSESSIONID=test; Path=/" } });
    }
    // 두 호출 모두 같은 익명 세션과 공통 JSON 헤더를 사용한다.
    assert.equal(init.method, "POST");
    assert.equal(init.headers.get("content-type"), "application/json;charset=UTF-8");
    assert.equal(init.headers.get("accept"), "application/json");
    assert.equal(init.headers.get("submissionid"), "sbmSrch");
    assert.equal(init.headers.get("cookie"), "JSESSIONID=test");
    assert.equal(init.headers.get("origin"), "https://www.g2b.go.kr");
    assert.equal(init.headers.get("referer"), "https://www.g2b.go.kr/");
    assert.equal(init.headers.get("usr-id"), "null");
    // 현재 요청에 맞는 실제 업체 번호와 통합단체번호를 반환한다.
    const queriedNumber = outcome === "unregistered" ? businessNumber : registeredNumber;
    const groupNumber = outcome === "unregistered" ? unregisteredGroup : registeredGroup;
    if (path === businessSearchPath) {
      assert.deepEqual(JSON.parse(init.headers.get("menu-info")), {
        menuNo: "02569", menuCangVal: "FACA109_01", bsneClsfCd: "%EC%97%85130023", scrnNo: "05806",
      });
      assert.deepEqual(JSON.parse(init.body), { dlParamM: {
        bzmnRegNo: queriedNumber, grpNm: "", currentPage: 1, kfsmJoinYn: "", usrNm: "", usrId: "", recordCountPerPage: "10", totCnt: "",
      } });
      const match = { bzmnRegNo: queriedNumber, untyGrpNo: groupNumber };
      const other = { bzmnRegNo: "2208162517", untyGrpNo: "다른 업체" };
      if (outcome === "lookup-business") return Response.json({ ErrorCode: 99 });
      if (outcome === "lookup-absent") return Response.json({ ErrorCode: 0, dlResult: [other] });
      if (outcome === "lookup-duplicate") return Response.json({ ErrorCode: 0, dlResult: [match, match] });
      if (outcome === "lookup-no-id") return Response.json({ ErrorCode: 0, dlResult: [{ ...match, untyGrpNo: " " }] });
      if (outcome === "lookup-malformed") return Response.json({ ErrorCode: 0, dlResult: {} });
      // 첫 행이 요청 업체가 아니어도 다음 행의 정확한 일치 값을 선택한다.
      return Response.json({ ErrorCode: 0, dlResult: [other, match] });
    }
    // 참가조회에는 확인된 통합단체번호와 세 자리 차수를 전달한다.
    assert.equal(path, participationPath);
    assert.deepEqual(JSON.parse(init.body), {
      dlBfssPtcpEtpsInfoM: { bidPbancNo: key.number, bidPbancOrd: key.revision, etpsUntyGrpNo: groupNumber, bzmnRegNo: queriedNumber },
    });
    // 업무, 통신과 형식 오류를 각각 재현한다.
    if (outcome === "network") throw new TypeError("connection lost");
    if (outcome === "malformed") return new Response("<html>오류</html>");
    if (outcome === "business") return Response.json({ ErrorCode: 99, ErrorMsg: "비공개 원문" });
    if (outcome === "maintenance") return new Response("<html><title>시스템 점검 안내</title><p>현재 웹 서비스가 중단되고 있음을 알려드립니다.</p></html>");
    if (outcome === "mismatch") return Response.json({ ErrorCode: 0, dlPtcpEtpsInqRsltM: { ...registeredDetail, etpsUntyGrpNo: unregisteredGroup } });
    return Response.json({ ErrorCode: 0, dlPtcpEtpsInqRsltM: outcome === "unregistered" ? unregisteredDetail : registeredDetail });
  });

  // 저장된 업체가 0건, 1건, 여러 건일 때 현재 사용자에게 필요한 번호와 이름만 반환한다.
  const saved = [{ id: 1, number: businessNumber, name: null }, { id: 2, number: "2208162517", name: "두 번째 업체" }];
  for (const count of [0, 1, 2]) {
    options = saved.slice(0, count);
    const response = await GET(new Request(url), context);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), { businesses: options.map(({ number, name }) => ({ number, name })) });
  }
  // 잘못된 공고·번호·인증으로는 나라장터 요청이 실행되지 않는다.
  assert.equal((await POST(request("123"), context)).status, 400);
  notice = savedNotice("09");
  assert.equal((await POST(request(), context)).status, 404);
  assert.equal((await GET(new Request(url), context)).status, 404);
  notice = savedNotice("07");
  session.verifyBusinessUser.mock.mockImplementationOnce(async () => ({ status: "unauthenticated" }));
  assert.equal((await POST(request(), context)).status, 401);
  assert.deepEqual(paths, []);

  // 실제 등록 응답의 신청 항목과 투찰제한 안내를 정해진 순서로 반환한다.
  const response = await POST(request(), context);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "registered", bidRestrictionNotice: unrestrictedNotice, fields: [
    { label: "참가자 직책", value: "이사" }, { label: "참가자 성명", value: "전재민" }, { label: "참가자 기술자격", value: "실내건축공사업" },
    { label: "대표자명", value: "전응선" }, { label: "업체명", value: "(주)항도건설" },
  ] });
  assert.deepEqual(paths.splice(0), ["/", businessSearchPath, participationPath]);

  // 실제 미등록 응답은 같은 문구와 table 값에도 미등록으로 반환한다.
  outcome = "unregistered";
  const unregistered = await POST(request("616-81-22531"), context);
  assert.equal(unregistered.status, 200);
  assert.deepEqual(await unregistered.json(), { status: "unregistered", fields: [], bidRestrictionNotice: unrestrictedNotice });
  assert.deepEqual(paths.splice(0), ["/", businessSearchPath, participationPath]);
  assert.equal(writes, 0);

  // 과거 등록 업체는 첫 참가조회에서 번호를 보완하고 이후에는 조달업체 API를 생략한다.
  registeredGroupRecord = { id: 1, groupNumber: null };
  outcome = "registered";
  assert.equal((await POST(request(), context)).status, 200);
  assert.equal(writes, 1);
  assert.deepEqual(paths.splice(0), ["/", businessSearchPath, participationPath]);
  assert.equal((await POST(request(), context)).status, 200);
  assert.equal(writes, 1);
  assert.deepEqual(paths.splice(0), ["/", participationPath]);
  registeredGroupRecord = undefined;

  // 업체 조회 단계에서 대상을 특정할 수 없으면 참가조회 요청을 보내지 않는다.
  for (const [failure, status] of [["lookup-business", 502], ["lookup-absent", 404], ["lookup-duplicate", 502], ["lookup-no-id", 502], ["lookup-malformed", 502]]) {
    outcome = failure;
    const rejected = await POST(request(), context);
    assert.equal(rejected.status, status);
    assert.deepEqual(paths.splice(0), ["/", businessSearchPath]);
  }

  // 업무·통신·세션·형식·점검 실패를 정상 빈 결과와 구분한다.
  for (const [failure, status] of [["business", 502], ["network", 503], ["session", 503], ["malformed", 503], ["maintenance", 503], ["mismatch", 502]]) {
    outcome = failure;
    const rejected = await POST(request(), context);
    assert.equal(rejected.status, status);
    const body = await rejected.json();
    assert.doesNotMatch(body.error, /비공개 원문/);
    if (failure === "maintenance") assert.equal(body.code, "g2b_maintenance");
  }
});

test("Dialog는 번호 선택과 직접 입력을 지원하고 지난 응답과 중복 제출을 차단한다", async (t) => {
  const { NoticeBriefingDialog } = require("../../../src/features/notice-briefing/NoticeBriefingDialog");
  const { Dialog } = require("../../../src/shared/ui/dialog");
  const { Input } = require("../../../src/shared/ui/input");
  const { Select } = require("../../../src/shared/ui/select");
  // 실제 컴포넌트 이벤트를 호출하고 다음 렌더까지 상태와 요청 참조를 유지한다.
  const slots = [];
  let cursor = 0;
  t.mock.method(React, "useId", () => "briefing");
  t.mock.method(React, "useEffect", () => {});
  t.mock.method(React, "useState", (initial) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], (value) => { slots[index] = value; }];
  });
  t.mock.method(React, "useRef", (current) => {
    const index = cursor++;
    return slots[index] ??= { current };
  });
  // 조회 요청은 검증 순서에 맞춰 선택한 시점에 응답시킨다.
  let options = [];
  let listFails = false;
  const queries = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    if (init.method !== "POST") return listFails
      ? Response.json({}, { status: 503 })
      : Response.json({ businesses: options });
    return new Promise((resolve) => queries.push({ ...JSON.parse(init.body), resolve }));
  });

  /** @returns 최신 상태로 렌더링한 Dialog 요소. */
  function render() {
    cursor = 0;
    return NoticeBriefingDialog(key);
  }

  /**
   * Dialog의 JSX에서 주어진 컴포넌트 또는 HTML 요소를 찾는다.
   * @param element 탐색할 JSX 조각.
   * @param type 찾을 요소 종류.
   * @returns 처음 발견한 요소 또는 undefined.
   */
  function find(element, type) {
    for (const child of React.Children.toArray(element)) {
      if (child.type === type) return child;
      const nested = child.props && find(child.props.children, type);
      if (nested) return nested;
    }
  }

  /** @param next Dialog의 다음 열림 상태. */
  async function changeOpen(next) {
    find(render(), Dialog).props.onOpenChange(next);
    // 초기 목록의 응답 본문 처리까지 완료시킨다.
    await new Promise(setImmediate);
  }

  /** @returns 조회 폼의 최신 제출 처리 결과. */
  function submit() {
    return find(render(), "form").props.onSubmit({ preventDefault() {} });
  }

  // 목록이 비었거나 실패하면 직접 입력 필드에 접근할 수 있다.
  await changeOpen(true);
  assert.ok(find(render(), Input));
  await changeOpen(false);
  listFails = true;
  await changeOpen(true);
  assert.ok(find(render(), Input));
  await changeOpen(false);

  // 한 업체는 자동 선택되고 여러 업체는 사용자 선택을 기다린다.
  listFails = false;
  options = [{ number: businessNumber, name: null }];
  await changeOpen(true);
  assert.equal(find(render(), Select).props.value, businessNumber);
  await changeOpen(false);
  options.push({ number: "2208162517", name: "다른 업체" });
  await changeOpen(true);
  assert.equal(find(render(), Select).props.value, "");
  find(render(), Select).props.onValueChange(businessNumber);

  // 클릭과 Enter가 같은 제출 핸들러로 들어와도 요청을 한 번만 보낸다.
  const previous = submit();
  await submit();
  assert.equal(queries.length, 1);
  assert.equal(queries[0].businessNumber, businessNumber);
  // 직접 입력의 조회가 시작된 뒤 끝난 이전 응답은 화면에 나타나지 않는다.
  find(render(), Select).props.onValueChange("manual");
  find(render(), Input).props.onChange({ currentTarget: { value: "220-81-62517" } });
  const current = submit();
  queries[0].resolve(Response.json({ status: "registered", fields: [{ label: "업체명", value: "지난 업체" }] }));
  await previous;
  assert.doesNotMatch(JSON.stringify(render()), /지난 업체/);
  assert.equal(queries[1].businessNumber, "220-81-62517");

  // 실패 응답 후에는 다시 조회해 현재 대상의 결과를 표시할 수 있다.
  queries[1].resolve(Response.json({ error: "테스트 조회 실패" }, { status: 503 }));
  await current;
  assert.match(JSON.stringify(render()), /테스트 조회 실패/);
  const retry = submit();
  queries[2].resolve(Response.json({ status: "registered", fields: [{ label: "업체명", value: "현재 업체" }] }));
  await retry;
  assert.match(JSON.stringify(render()), /현재 업체/);
  // 미등록 상태도 투찰제한 안내와 별도로 표시하고 이전 업체 정보는 비운다.
  const unregistered = submit();
  queries[3].resolve(Response.json({ status: "unregistered", fields: [], bidRestrictionNotice: unrestrictedNotice }));
  await unregistered;
  const shown = JSON.stringify(render());
  assert.match(shown, /미등록/);
  assert.ok(shown.includes(unrestrictedNotice));
  assert.doesNotMatch(shown, /등록 확인|현재 업체/);
  // 닫았다 다시 열면 입력과 이전 결과가 정리된다.
  await changeOpen(false);
  await changeOpen(true);
  assert.doesNotMatch(JSON.stringify(render()), /현재 업체|미등록|투찰제한 안내/);
  assert.equal(find(render(), Select).props.value, "");
});

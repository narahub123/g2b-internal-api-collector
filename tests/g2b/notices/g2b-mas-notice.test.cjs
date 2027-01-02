// 프로젝트와 같은 변환기로 실제 수집과 표시 진입점을 실행한다.
require("../../../scripts/register-project-typescript.cjs");
// 공개 HAR 구조를 재현하는 공통 HTTP 픽스처와 단언이다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { key, group, mockFetch, session, success } = require("../../helpers/g2b-test-fixtures.cjs");
const { renderMarkup } = require("../../helpers/g2b-test-setup.cjs");
const { NoticeDetail } = require("../../../src/entities/notice/ui/NoticeDetail");
const { createPostgresTestDatabase } = require("../../helpers/postgres-test-database.cjs");
const { getG2bRepository, closeG2bDatabase } = require("../../../src/server/g2b/repository");
const { collectNotice } = require("../../../src/features/collect-g2b/api/notices");
const { getNoticeDisplay, getRelatedNoticeKeys, record, table } = require("../../../src/entities/notice/model/notice-display");
const { getMasItemTables } = require("../../../src/entities/notice/model/mas-notice-display");

/**
 * 자체 MAS 본문을 먼저 확인하고 두 탭과 첨부 그룹이 서로 독립적으로 처리되는지 검증한다.
 * @param t 사례별 HTTP 모의 응답을 정리하는 테스트 컨텍스트.
 */
test("MAS 상세는 업무구분 01을 요구하지 않고 두 심사 구분의 원본을 보존한다", async function verifyMas(t) {
  // 격리 테스트 연결이 제공되면 프로젝트 마이그레이션을 적용하고 실제 저장도 확인한다.
  const testUrl = process.env.G2B_POSTGRES_TEST_URL;
  // 테스트 풀을 닫은 뒤 원래 연결 변수를 복구한다.
  if (testUrl) {
    // 기존 DB에 쓰지 않도록 이번 테스트 전용 DB를 만든다.
    const databaseUrl = await createPostgresTestDatabase(t, testUrl);
    // 테스트가 끝날 때 돌려놓을 기존 연결 값이다.
    const previousUrl = process.env.DATABASE_URL;
    // 저장소가 이번 테스트의 격리 DB를 사용하도록 설정한다.
    process.env.DATABASE_URL = databaseUrl;
    /** 테스트 풀을 해제하고 원래 DB 설정을 복구한다. */
    t.after(async function restoreDatabase() {
      // 테스트 DB를 삭제하기 전에 풀에서 점유 중인 연결을 닫는다.
      await closeG2bDatabase();
      // 테스트를 시작하기 전의 설정을 복구한다.
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    });
  }
  // 기존 MAS의 동일 품목과 빈 MSC에 더해 카탈로그계약의 전용 표시를 검증한다.
  for (const [label, emptyMsc, method, tabName] of [
    ["같은 품목", false, "낙030004", "MAS"],
    ["빈 MSC", true, "낙030004", "MAS"],
    ["카탈로그계약", false, "낙030031", "카탈로그"],
  ]) {
    /**
     * 구형 차수의 요청 흐름과 탭별 응답 보존을 확인한다.
     * @param scenario HTTP 요청 대체를 사례별로 복구하는 컨텍스트.
     */
    await t.test(label, async function verifyTabs(scenario) {
      // 카탈로그계약은 확인된 공고번호와 차수를 사용하고 기존 MAS는 원래 픽스처를 사용한다.
      const catalog = method === "낙030031";
      // 현재 차수의 앞자리 0을 요청과 응답에 유지한다.
      const requested = catalog ? { number: "20210642419", revision: "003" } : { number: "20160729000", revision: "010" };
      // 다른 차수의 업무진행을 무시하고 관련공고에서는 그 차수를 표시하는지 확인한다.
      const relatedRevision = catalog ? "002" : "009";
      // 기존 사례는 공사 업무진행보다 MAS가 우선하는 조건을 유지한다.
      const progressBusinessCode = catalog ? "03" : "07";
      // 두 탭에서 실제 값이 같아도 독립적으로 표시할 모의 품목이다.
      const item = { dtlsPrnmNm: "모의 세부품명" };
      // 본문·품목 요청 순서와 첨부 두 그룹을 기록한다.
      const calls = [];
      /**
       * 본문, 동일 또는 빈 MSC, 관련공고와 첨부 응답을 제공한다.
       * @param path 검증할 나라장터 요청 경로.
       * @param options 요청 헤더와 본문.
       * @returns 각 요청에 맞춘 성공 응답.
       */
      mockFetch(scenario, function respond(path, options) {
        // 공통 익명 세션 준비를 처리한다.
        if (path === "/") return session();
        // 동일 차수의 낙찰방법을 우선하고, 빈 MSC 사례는 목록 코드로 보완한다.
        if (path.endsWith("/srchWorkPrgs.do")) return success({
          dlWorkPrgsL: [
            { bidPbancNo: requested.number, bidPbancOrd: relatedRevision, prcmBsneSeCd: progressBusinessCode, scsbdMthdCd: "낙030001" },
            ...(emptyMsc ? [] : [{ bidPbancNo: requested.number, bidPbancOrd: requested.revision, prcmBsneSeCd: progressBusinessCode, scsbdMthdCd: method }]),
          ],
        });
        // 각 API가 쓰는 원본 요청 데이터 맵을 검사한다.
        const input = JSON.parse(options.body);
        // 후속 품목 조회에 사용할 게시일시와 업무구분을 본문에 제공한다.
        if (path.endsWith("/selectMasPbancInfoList.do")) {
          // 먼저 조회한 본문과 정규화하지 않은 차수를 기록한다.
          calls.push("본문");
          assert.equal(input.dlParamM.bidPbancOrd, requested.revision);
          // 상세의 낙찰방법을 저장하고 목록의 보완 값과 독립적으로 표시하는지 확인한다.
          return success({ result1: {
            bidPbancNo: requested.number, bidPbancOrd: requested.revision, bidPbancNm: catalog ? "사무용기기임대서비스" : "모의 MAS 공고",
            pbancPstgDt: "2026/12/18 14:15", prcmBsneSeCd: "03", scsbdMthdCd: method,
            ...(catalog ? { scsbdMthdDtlsCrtrNo: "00043" } : {}),
            itemPbancUntyAtchFileNo: group, pbancSpecUntyAtchFileNo: "00000000-0000-0000-0000-000000000002",
          } });
        }
        // 두 탭은 본문에서 구한 공고 정보로만 요청해야 한다.
        if (path.endsWith("/selectMasPbancDtlItemLst.do")) {
          // 각 탭의 심사 구분을 기록하고 해당되는 목록을 반환한다.
          const { masSrngPrcsSeCd, ...identity } = input.dlParamM;
          calls.push(masSrngPrcsSeCd);
          assert.deepEqual(identity, { bidPbancNo: requested.number, bidPbancOrd: requested.revision,
            pbancPstgYn: "Y", prcmBsneSeCd: "03", pbancPstgDt: "2026/12/18 14:15" });
          return success({
            dlPbancItemL: emptyMsc && masSrngPrcsSeCd === "마170002" ? [] : [item],
            dlMasItemNxtmL: [],
          });
        }
        // 관련공고 차수를 원본 순서에 맞게 제공한다.
        if (path.endsWith("/selectRelaPbancList.do")) return success({
          dmParamMap: { relaPbancList: [{ bidPbancNo: requested.number, bidPbancOrd: relatedRevision }] },
        });
        // 첨부는 같은 테이블에서 서로 다른 원본 컬럼으로 요청한다.
        assert.equal(path, "/fs/fsc/fscb/UntyAtchFile/selectUntyAtchFileList.do");
        calls.push(input.dlUntyAtchFileM.colNm);
        assert.equal(input.dlUntyAtchFileM.bsnePath, "pnpn");
        assert.equal(input.dlUntyAtchFileM.bsneClsfCd, "업130020");
        // 두 그룹에 같은 순번을 사용해도 다운로드 출처가 구분되는 파일을 제공한다.
        return success({ dlUntyAtchFileL: [{
          untyAtchFileNo: input.dlUntyAtchFileM.untyAtchFileNo, atchFileSqno: "1",
          orgnlAtchFileNm: `${input.dlUntyAtchFileM.colNm}.pdf`, scrnIndtYn: "Y", dwnldPrmsYn: "Y",
        }] });
      });
      // 실제 수집 진입점에서 목록의 보완 코드보다 일치하는 업무진행 코드를 우선하는지 확인한다.
      const { notice } = await collectNotice(requested, "낙030001", undefined, {
        registrationType: "통050002", businessCode: progressBusinessCode, rawRevision: requested.revision,
        ...(catalog ? { scsbdMthdDtlsCrtrNo: "00043" } : {}),
        // 빈 MSC 사례만 목록에서 MAS 코드를 공급한다.
        methodCode: emptyMsc ? method : "낙030001",
      });
      // 본문 검증이 선행되고 두 품목과 두 첨부 출처를 모두 확인한다.
      assert.deepEqual(calls, ["본문", "마170001", "마170002", "ITEM_PBANC_UNTY_ATCH_FILE_NO", "PBANC_SPEC_UNTY_ATCH_FILE_NO"]);
      assert.equal(notice.documents.mas, true);
      // HAR과 같은 단일 객체가 원본 응답 키에 유지되는지 확인한다.
      assert.equal(Array.isArray(notice.payload.result1), false);
      assert.deepEqual(notice.payload.result1, notice.payload.dmItemMap);
      assert.deepEqual(notice.payload.masItems.dlMasItemNxtmL, []);
      assert.deepEqual(notice.payload.mscItems.dlMasItemNxtmL, []);
      assert.deepEqual(getRelatedNoticeKeys(notice.payload), [{ ...requested, revision: relatedRevision }]);
      // 같은 공고차수에 두 번 저장해 두 번째 응답으로 탭별 원본이 갱신되는지 확인한다.
      if (testUrl) {
        // 실제 목록 및 상세에서 쓰는 저장소로 새 응답을 저장한다.
        const repository = getG2bRepository();
        // 첫 공고와 재수집 공고를 동일한 저장 진입점으로 처리한다.
        await repository.save(notice);
        // 차수로 다시 조회해 각 탭의 응답과 표시 플래그가 유지되는지 확인한다.
        const saved = await repository.findUsableNotice(requested);
        assert.equal(saved.documents.mas, true);
        assert.deepEqual(saved.payload.masItems, notice.payload.masItems);
        assert.deepEqual(saved.payload.mscItems, notice.payload.mscItems);
      }
      // 화면 모델의 두 탭이 각각의 제목과 행 수를 유지하는지 확인한다.
      const tabs = getMasItemTables(notice.payload, { record, table });
      assert.deepEqual(tabs.map(({ tab, data }) => [tab, data.title, data.rows.length]),
        [[tabName, `${tabName} 신청대상물품`, 1], ["MSC", "MSC 신청대상물품", emptyMsc ? 0 : 1]]);
      assert.deepEqual(getNoticeDisplay(notice.payload, notice.documents, () => undefined).map(({ title }) => title),
        ["구매공고", "규격서", "공고서", "신청안내", "신청대상물품", "연관정보"]);
      // 실제 상세 렌더링에서 두 탭의 레이블과 그룹별 다운로드 경로를 확인한다.
      const html = await renderMarkup(await NoticeDetail({ notice, links: { noticePath: () => undefined } }));
      assert.match(html, new RegExp(`role="tab"[^>]*>${tabName}<`));
      // 공용 표가 제목을 접근성 이름으로 전달하는지 확인한다.
      assert.match(html, new RegExp(`<table\\b[^>]*aria-label="${tabName} 신청대상물품"`));
      assert.match(html, /role="tab"[^>]*>MSC</);
      assert.match(html, /\/attachments\/1\?source=mas-specification/);
      assert.match(html, /\/attachments\/1\?source=mas-notice/);
    });
  }
});

/**
 * 요청한 차수와 다른 MAS 본문을 받으면 품목 및 첨부 조회를 시작하지 않는지 확인한다.
 * @param t HTTP 요청 대체를 복구하는 테스트 컨텍스트.
 */
test("MAS 본문 차수가 다르면 후속 품목과 문서를 조회하지 않는다", async function verifyWrongRevision(t) {
  // 전용 본문 이후에 호출된 요청이 없는지 확인할 목록이다.
  const requests = [];
  /**
   * 일치하는 업무진행과 불일치하는 MAS 본문을 반환한다.
   * @param path 현재 나라장터 요청 경로.
   * @returns 테스트에서 정의한 경로별 성공 응답.
   */
  mockFetch(t, function respond(path) {
    // 기존 세션 초기화를 통과시킨다.
    if (path === "/") return session();
    // 수집에 필요한 요청만 기록한다.
    requests.push(path.split("/").at(-1));
    // 업무진행에서는 정확한 차수의 MAS 낙찰방법을 제공한다.
    if (path.endsWith("/srchWorkPrgs.do")) return success({
      dlWorkPrgsL: [{ bidPbancNo: key.number, bidPbancOrd: key.revision, scsbdMthdCd: "낙030004" }],
    });
    // 하나라도 다른 후속 호출이 들어오면 허용하지 않는다.
    assert.ok(path.endsWith("/selectMasPbancInfoList.do"));
    // 같은 공고번호의 다른 차수를 응답해 상세 검증 실패를 유도한다.
    return success({ result1: { bidPbancNo: key.number, bidPbancOrd: "019", bidPbancNm: "다른 차수" } });
  });
  // 일반 상세 요청으로 이어지지 않고 현재 수집을 실패 처리해야 한다.
  await assert.rejects(collectNotice(key, "", undefined, { rawRevision: key.revision }), /MAS 공고의 상세 응답/);
  // 본문 확인 이전의 요청만 발생했는지 확인한다.
  assert.deepEqual(requests, ["srchWorkPrgs.do", "selectMasPbancInfoList.do"]);
});

/**
 * 네 가지 품목 조합을 관리자 상세 렌더링으로 검증하고 본문 표시가 원본과 분리되는지 확인한다.
 */
test("MAS 구매공고 상세는 공통 연관정보와 마감일시, 강조 문구 및 탭 가용성을 표시한다", async function verifyMasDisplay() {
  // HAR의 인코딩 형식과 필드 값을 사용해 강조 및 일시 표시의 회귀를 확인한다.
  const detail = {
    bidPbancNoOrd: "R26BK00000001-000", pbancSttsNm: "등록공고", bidPbancNm: "모의 구매공고",
    pbancPstgDt: "202612181415", elgtEvlDataSbmsnTermDt: "20361017", elgtEvlDataSbmsnTermTime: "1800",
    ngtnVldt: '일반 협상 &lt;font color="red"&gt;카탈로그 안내&lt;/font&gt;',
    ntceMatr: '&lt;p id="masNtceMatr_rmcnAscnYnNO"&gt;일반 알림&lt;/p&gt;\n&lt;p id="masNtceMatr_end"&gt;해당 세부품명에 대하여 거래정지 및 차기계약배제 대상&lt;/p&gt;\n&lt;p id="masNtceMatr_end"&gt;후속 알림&lt;/p&gt;',
    prcpAplyMthd: "&lt;p&gt;서류제출&lt;/p&gt;\n&lt;p&gt;수신인&lt;br/&gt;쇼핑몰지원센터&lt;/p&gt;",
  };
  // 두 탭의 원본 행 유무와 기본 선택을 모든 조합에서 확인한다.
  for (const [mas, msc, selected] of [
    [true, true, "MAS"], [true, false, "MAS"], [false, true, "MSC"], [false, false, undefined],
  ]) {
    // 차기 품목은 모든 경우에 포함해 현재 품목의 가용성과 독립적인지 검사한다.
    const masItems = { dlPbancItemL: mas ? [{ dtlsPrnmNm: "MAS 품목" }] : [], dlMasItemNxtmL: [{}] };
    const mscItems = { dlPbancItemL: msc ? [{ dtlsPrnmNm: "MSC 품목" }] : [], dlMasItemNxtmL: [{}] };
    // 수집이나 저장소 접속 없이 상세 진입점에 저장본 형식의 자료를 제공한다.
    const notice = {
      ...key, title: detail.bidPbancNm, collectedAt: "2026-12-18T00:00:00Z",
      documents: { mas: true },
      payload: { dmItemMap: detail, masItems, mscItems, masRelated: {
        dmParamMap: { relaPbancList: [{ bidPbancNo: key.number, bidPbancOrd: "001" }] },
      } },
    };
    // 관련공고는 기존 공용 링크 렌더링을 사용한다.
    const html = await renderMarkup(await NoticeDetail({ notice, links: { noticePath: () => "/related" } }));
    // 공통 연관정보는 관련공고를 표시하고 다른 섹션 아래에 배치한다.
    assert.doesNotMatch(html, /관련공고정보/);
    assert.match(html, />연관정보<[\s\S]*href="\/related"/);
    assert.ok(html.lastIndexOf(">연관정보<") > html.lastIndexOf(">신청안내<"));
    // 구매공고 안에서 번호와 상태, 일반 마감일시를 표시하고 신청안내에는 접미사를 붙인다.
    assert.match(html, />구매공고<[\s\S]*>공고번호<[\s\S]*>R26BK00000001-000<[\s\S]*>공고정보<[\s\S]*>등록공고</);
    assert.match(html, />2026\/12\/18 14:15</);
    assert.match(html, />2036\/10\/17 18:00<[\s\S]*>신청안내<[\s\S]*>2036\/10\/17 18:00 까지</);
    // 원본 문단과 줄바꿈을 유지하고 협상성립 강조 문구 앞에 줄바꿈을 적용하며 지정된 일부 문구만 강조한다.
    assert.match(html, /일반 협상<br\s*\/?><span style="color:red">카탈로그 안내<\/span>/);
    assert.match(html, /<p>일반 알림<\/p>\s*<p style="color:blue">해당 세부품명[^<]+<\/p>\s*<p>후속 알림<\/p>/);
    assert.match(html, /<p>서류제출<\/p>\s*<p>수신인<br\s*\/?>쇼핑몰지원센터<\/p>/);
    // 두 배열이 모두 비었으면 차기 품목이 있어도 신청대상물품 전체를 숨긴다.
    assert.equal(html.includes(">신청대상물품<"), Boolean(selected));
    // 섹션이 표시될 때는 두 탭의 비활성화 여부와 기본 선택을 모두 확인한다.
    if (selected) {
      // 렌더링된 각 탭의 접근성 속성으로 초기 상태를 확인한다.
      for (const [tab, enabled] of [["MAS", mas], ["MSC", msc]]) {
        const tag = html.match(new RegExp(`<button\\b[^>]*role="tab"[^>]*>${tab}<\\/button>`))?.[0];
        assert.ok(tag);
        assert.equal(tag.includes('aria-selected="true"'), tab === selected);
        assert.equal(/\sdisabled(?:=""|\s|>)/.test(tag), !enabled);
      }
      // 품목 영역이 나타나는 경우에도 연관정보는 그 아래에 배치한다.
      assert.ok(html.lastIndexOf(">연관정보<") > html.lastIndexOf(">신청대상물품<"));
    }
  }
});

/**
 * 원본처럼 제출 마감 날짜와 시간을 독립적으로 표시하고
 * 신청안내의 고정 접미사를 유지하는지 검증한다.
 */
test("MAS 제출서류 마감일시는 날짜와 시간의 누락 여부에 따라 독립적으로 표시한다", async function verifyMasDeadline() {
  for (const [date, time, expected] of [
    ["20361017", "1800", "2036/10/17 18:00"],
    ["20361017", "", "2036/10/17"],
    ["", "1800", "18:00"],
    ["", "", ""],
    [undefined, undefined, ""],
  ]) {
    const detail = {
      bidPbancNoOrd: "R26BK00000001-000",
      bidPbancNm: "모의 MAS 구매공고",
      elgtEvlDataSbmsnTermDt: date,
      elgtEvlDataSbmsnTermTime: time,
    };

    const notice = {
      ...key,
      title: detail.bidPbancNm,
      collectedAt: "2026-12-18T00:00:00Z",
      documents: { mas: true },
      payload: {
        dmItemMap: detail,
        masItems: { dlPbancItemL: [], dlMasItemNxtmL: [] },
        mscItems: { dlPbancItemL: [], dlMasItemNxtmL: [] },
      },
    };

    const html = await renderMarkup(await NoticeDetail({
      notice,
      links: { noticePath: () => undefined },
    }));

    // 구매공고와 신청안내의 표시 결과를 독립적으로 검증한다.
    const guideIndex = html.indexOf(">신청안내<");
    assert.ok(guideIndex >= 0);

    const purchaseHtml = html.slice(0, guideIndex);
    const guideHtml = html.slice(guideIndex);

    // 구매공고는 존재하는 날짜와 시간만 표시한다.
    if (expected) {
      assert.ok(purchaseHtml.includes(">1차 제출서류 마감일시<"));
      assert.ok(purchaseHtml.includes(`>${expected}<`));
    } else {
      assert.ok(!purchaseHtml.includes(">1차 제출서류 마감일시<"));
    }

    // 신청안내는 날짜와 시간이 없어도 고정 접미사를 표시한다.
    const applicationDeadline = [expected, "까지"]
      .filter(Boolean)
      .join(" ");

    assert.ok(guideHtml.includes(">1차 제출서류 마감일시<"));
    assert.ok(guideHtml.includes(`>${applicationDeadline}<`));
  }
});

test("MAS와 MSC 및 카탈로그 구매예상수량은 정수로 표시한다", function verifyMasItemQuantity() {
  for (const method of ["낙030004", "낙030031"]) {
    const items = [
      { prchsDtlItemQty: "1234.25" },
      { prchsDtlItemQty: "1234.75" },
      { prchsDtlItemQty: "1000.00" },
    ];

    const payload = {
      dmItemMap: { scsbdMthdCd: method },
      masItems: { dlPbancItemL: items },
      mscItems: { dlPbancItemL: items },
    };

    const tabs = getMasItemTables(payload, { record, table });

    for (const { data } of tabs) {
      const index = data.columns.indexOf("구매예상수량");
      assert.ok(index >= 0);
      assert.deepEqual(
        data.rows.map((row) => row[index].value),
        ["1,234", "1,235", "1,000"],
      );
    }

    // 표시 형식 변경이 원본 수량에 영향을 주지 않는지 확인한다.
    assert.deepEqual(
      items.map((item) => item.prchsDtlItemQty),
      ["1234.25", "1234.75", "1000.00"],
    );
  }
});

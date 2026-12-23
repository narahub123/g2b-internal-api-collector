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
  // 동일 품목과 빈 MSC를 각각 수집해 두 화면 상태를 검증한다.
  for (const emptyMsc of [false, true]) {
    /**
     * 구형 차수의 요청 흐름과 탭별 응답 보존을 확인한다.
     * @param scenario HTTP 요청 대체를 사례별로 복구하는 컨텍스트.
     */
    await t.test(emptyMsc ? "빈 MSC" : "같은 품목", async function verifyTabs(scenario) {
      // 앞자리 0을 유지해야 하는 구형 차수와 상세가 다른 공고번호를 준비한다.
      const requested = { number: "20160729000", revision: "010" };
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
        // 목록 업무구분 없이 일치하는 업무진행 행의 낙찰방법을 보완한다.
        if (path.endsWith("/srchWorkPrgs.do")) return success({
          dlWorkPrgsL: [{ bidPbancNo: requested.number, bidPbancOrd: "010", scsbdMthdCd: "낙030004" }],
        });
        // 각 API가 쓰는 원본 요청 데이터 맵을 검사한다.
        const input = JSON.parse(options.body);
        // 후속 품목 조회에 사용할 게시일시와 업무구분을 본문에 제공한다.
        if (path.endsWith("/selectMasPbancInfoList.do")) {
          // 먼저 조회한 본문과 정규화하지 않은 차수를 기록한다.
          calls.push("본문");
          assert.equal(input.dlParamM.bidPbancOrd, "010");
          return success({ result1: {
            bidPbancNo: requested.number, bidPbancOrd: "010", bidPbancNm: "모의 MAS 공고",
            pbancPstgDt: "2026/12/18 14:15", prcmBsneSeCd: "03", scsbdMthdCd: "낙030004",
            itemPbancUntyAtchFileNo: group, pbancSpecUntyAtchFileNo: "00000000-0000-0000-0000-000000000002",
          } });
        }
        // 두 탭은 본문에서 구한 공고 정보로만 요청해야 한다.
        if (path.endsWith("/selectMasPbancDtlItemLst.do")) {
          // 각 탭의 심사 구분을 기록하고 해당되는 목록을 반환한다.
          const { masSrngPrcsSeCd, ...identity } = input.dlParamM;
          calls.push(masSrngPrcsSeCd);
          assert.deepEqual(identity, { bidPbancNo: requested.number, bidPbancOrd: "010",
            pbancPstgYn: "Y", prcmBsneSeCd: "03", pbancPstgDt: "2026/12/18 14:15" });
          return success({
            dlPbancItemL: emptyMsc && masSrngPrcsSeCd === "마170002" ? [] : [item],
            dlMasItemNxtmL: [],
          });
        }
        // 관련공고 차수를 원본 순서에 맞게 제공한다.
        if (path.endsWith("/selectRelaPbancList.do")) return success({
          dmParamMap: { relaPbancList: [{ bidPbancNo: requested.number, bidPbancOrd: "009" }] },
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
      // 실제 수집 진입점을 호출한다. 조회 메타데이터에 업무구분을 제공하지 않는다.
      const { notice } = await collectNotice(requested, "", undefined, { rawRevision: "010" });
      // 본문 검증이 선행되고 두 품목과 두 첨부 출처를 모두 확인한다.
      assert.deepEqual(calls, ["본문", "마170001", "마170002", "ITEM_PBANC_UNTY_ATCH_FILE_NO", "PBANC_SPEC_UNTY_ATCH_FILE_NO"]);
      assert.equal(notice.documents.mas, true);
      // HAR과 같은 단일 객체가 원본 응답 키에 유지되는지 확인한다.
      assert.equal(Array.isArray(notice.payload.result1), false);
      assert.deepEqual(notice.payload.result1, notice.payload.dmItemMap);
      assert.deepEqual(notice.payload.masItems.dlMasItemNxtmL, []);
      assert.deepEqual(notice.payload.mscItems.dlMasItemNxtmL, []);
      assert.deepEqual(getRelatedNoticeKeys(notice.payload), [{ ...requested, revision: "009" }]);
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
      // 실제 화면 모델에도 응답별 행을 독립적으로 유지한다.
      const tabs = getMasItemTables(notice.payload, { record, table });
      assert.deepEqual(tabs.map(({ tab, data }) => [tab, data.rows.length]), [["MAS", 1], ["MSC", emptyMsc ? 0 : 1]]);
      assert.deepEqual(getNoticeDisplay(notice.payload, notice.documents, () => undefined).map(({ title }) => title),
        ["관련공고정보", "공고정보", "규격서", "공고서", "신청안내", "신청대상물품"]);
      // 실제 상세 렌더링에서 두 탭의 레이블과 그룹별 다운로드 경로를 확인한다.
      const html = await renderMarkup(await NoticeDetail({ notice, links: { noticePath: () => undefined } }));
      assert.match(html, /role="tab"[^>]*>MAS</);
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

// 실제 교부 첨부 수집, 표시 변환 및 다운로드 검증 함수를 불러온다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { renderMarkup } = require("../helpers/g2b-test-setup.cjs");
const { collectAttachments } = require("../../src/features/collect-g2b/api/attachments");
const { collectNotice } = require("../../src/features/collect-g2b/api/notices");
const { finalRfpAttachmentGroup } = require("../../src/entities/notice/model/notice-detail");
const { publicAttachmentFiles } = require("../../src/shared/model/g2b/g2b-attachments");
const { resolvePublicAttachmentDownload } = require("../../src/features/download-g2b-attachment/server/public-attachment-download");
const { NoticeDetail } = require("../../src/entities/notice/ui/NoticeDetail");

// 교부 첨부와 이전 교부본의 그룹을 식별할 모의 번호다.
const group = "1b6a6a14-e8e9-4bbd-8709-6c8191c4b199";
const previousGroup = "2b6a6a14-e8e9-4bbd-8709-6c8191c4b199";
// HAR와 같은 공개 교부 상세 및 파일 속성을 준비한다.
const payload = {
  dmItemMap: { scsbdMthdCd: "낙030008" },
  dmLastRfpDtbn: { rfpDtbnDt: "2026/12/24 10:00", untyAtchFileNo: group },
};
// 실제 목록과 같이 공개 및 다운로드 플래그가 null인 파일이다.
const file = {
  untyAtchFileNo: group, atchFileSqno: 1, bsneClsfCd: "업130026", atchFileKndCd: "첨020330",
  orgnlAtchFileNm: "최종제안요청서.hwp", fileSz: 1024, scrnIndtYn: null, dwnldPrmsYn: null,
};

/**
 * 목록 수집이 교부본의 조회 규약을 사용하며 반환된 원본과 화면 표시 정책이 맞는지 검증한다.
 * @param t 외부 요청을 모의 응답으로 대체하는 테스트 컨텍스트.
 */
test("경쟁적대화 교부 첨부는 현재 교부 그룹을 조회하고 원본 파일의 표시 순서를 유지한다", async function verifyCollection(t) {
  // 공개 두 행, 숨겨진 행과 다른 그룹의 행을 한 목록에 넣어 표시 경계를 확인한다.
  const source = { ErrorCode: 0, dlUntyAtchFileL: [
    file,
    { ...file, atchFileSqno: 2, orgnlAtchFileNm: "최종공고.hwp", dwnldPrmsYn: "N" },
    { ...file, atchFileSqno: 3, scrnIndtYn: "N" },
    { ...file, untyAtchFileNo: previousGroup, atchFileSqno: 4 },
  ] };
  // 원본 교부 목록 API의 주소와 본문, 익명 헤더를 대조한다.
  t.mock.method(globalThis, "fetch",
    /**
     * 나라장터 교부 첨부 목록 요청을 확인하고 파일 목록 원본을 응답한다.
     * @param url 첨부 목록 API 주소.
     * @param init 출처 정보와 익명 헤더가 포함된 요청.
     * @returns 모의 교부 첨부 목록 응답.
     */
    async (url, init) => {
      // 실제 교부 HAR와 같은 API 및 첨부 출처를 사용해야 한다.
      assert.equal(url.pathname, "/fs/fsc/fscb/UntyAtchFile/selectUntyAtchFileList.do");
      const request = JSON.parse(init.body).dlUntyAtchFileM;
      assert.deepEqual([request.untyAtchFileNo, request.bsnePath, request.bsneClsfCd, request.tblNm, request.colNm, request.viewMode],
        [group, "pnpe", "업130026", "PBANC_CPCS_PRPS_DMND", "UNTY_ATCH_FILE_NO", "view"]);
      assert.equal(init.headers.get("Usr-Id"), "null");
      assert.equal(init.headers.get("Referer"), "https://www.g2b.go.kr/");
      assert.equal(init.headers.get("submissionid"), "sbmInsertAtflGrp");
      assert.equal(JSON.parse(init.headers.get("Menu-Info")).menuNo, "01196");
      assert.equal(init.headers.has("Cookie"), false);
      // 파일 행을 응답에서 걸러내지 않고 수집 단계에 전달한다.
      return Response.json(source);
    });
  // 현재 교부 그룹에서 수집한 결과와 표시 데이터의 분리를 확인한다.
  const current = finalRfpAttachmentGroup(payload);
  const stored = await collectAttachments(current, "final-rfp");
  assert.deepEqual(stored, source);
  const files = publicAttachmentFiles(current, stored, "final-rfp");
  assert.deepEqual(files.map(({ seq, documentType, downloadable }) => [seq, documentType, downloadable]),
    [["1", "최종제안요청서", true], ["2", "최종제안요청서", false]]);
  // 철회·미교부·다른 공고에는 그룹이 없고 그룹이 바뀌면 기존 파일과 연결되지 않는다.
  assert.equal(finalRfpAttachmentGroup({ ...payload, dmLastRfpDtbn: { untyAtchFileNo: group } }), undefined);
  assert.equal(finalRfpAttachmentGroup({ ...payload, dmItemMap: { scsbdMthdCd: "낙030005" } }), undefined);
  assert.deepEqual(publicAttachmentFiles(previousGroup, { dlUntyAtchFileL: [file] }, "final-rfp"), []);
  // 첨부 자료가 없는 과거 저장본도 빈 표시 목록으로 처리한다.
  assert.deepEqual(publicAttachmentFiles(current, undefined, "final-rfp"), []);
});

/**
 * 교부 HWP의 기존 다운로드 주소 생성과 원본의 공개 상태 변경 검증을 확인한다.
 * @param t 파일 전송 전 메타데이터 요청을 모의 응답으로 대체하는 테스트 컨텍스트.
 */
test("교부 파일 다운로드는 저장된 그룹과 원본 공개 메타데이터를 다시 확인한다", async function verifyDownload(t) {
  // 처음에는 원본이 허용한 파일 경로를 반환한다.
  let metadata = { ...file, atchFilePathNm: "/data/Attachfiles/pnpe/2026/12/final.hwp" };
  // 원본 메타데이터를 현재 응답으로 바꿔 허용과 거부 흐름을 한 진입점에서 검증한다.
  const upstream = t.mock.method(globalThis, "fetch",
    /**
     * 현재 교부 그룹의 다운로드 전 검증용 원본 응답을 제공한다.
     * @param _url 공개 파일 목록 API 주소.
     * @param init 첨부 그룹과 교부 출처가 포함된 요청.
     * @returns 현재 파일 메타데이터 응답.
     */
    async (_url, init) => {
      // 공고 일반 첨부 대신 현재 교부 출처의 목록으로 재검증하는지 확인한다.
      assert.equal(JSON.parse(init.body).dlUntyAtchFileM.tblNm, "PBANC_CPCS_PRPS_DMND");
      return Response.json({ ErrorCode: 0, dlUntyAtchFileL: [metadata] });
    });
  // 현재 그룹과 일치하는 저장 목록만 다운로드 대상으로 사용할 수 있다.
  const saved = { dlUntyAtchFileL: [file] };
  assert.equal(await resolvePublicAttachmentDownload(previousGroup, saved, "1", "final-rfp"), null);
  assert.equal(upstream.mock.callCount(), 0);
  // 성공 시 기존 RAON 파일 전송 주소를 반환한다.
  const url = await resolvePublicAttachmentDownload(group, saved, "1", "final-rfp");
  assert.equal(url.pathname, "/fs/fsc/fsca/fileUpload.do");
  assert.ok(url.searchParams.has("k00"));
  // 원본이 다운로드를 금지하면 이전에 공개로 저장된 파일도 내려받지 않는다.
  metadata = { ...metadata, dwnldPrmsYn: "N" };
  assert.equal(await resolvePublicAttachmentDownload(group, saved, "1", "final-rfp"), null);
});

/** 저장된 교부 첨부가 실제 상세 화면에서 보호 링크로 표시되는지 검증한다. */
test("교부 상세는 현재 교부 파일만 표시하고 재수집 전의 기존 공고도 렌더링한다", async function verifyDetailMarkup() {
  // 실제 상세 컴포넌트에 저장 공고와 현재 교부 파일을 전달한다.
  const notice = { number: "R26BK01915068", revision: "001", title: "경쟁적대화", payload };
  const documents = { finalRfpAttachments: { dlUntyAtchFileL: [file] } };
  const markup = await renderMarkup(await NoticeDetail({ notice: { ...notice, documents }, links: {} }));
  // 교부내용과 교부 첨부가 같은 제목 수준에서 각각 아코디언 버튼을 제공하는지 확인한다.
  const sectionTriggers = [...markup.matchAll(/<h2\b[^>]*>\s*<button\b[^>]*>(최종제안요청서 교부내용|최종제안요청서교부-첨부파일)</g)];
  assert.deepEqual(sectionTriggers.map((match) => match[1]), ["최종제안요청서 교부내용", "최종제안요청서교부-첨부파일"]);
  // 파일명 및 교부 그룹을 포함한 기존 보호 링크를 확인한다.
  assert.match(markup, /최종제안요청서\.hwp/);
  assert.ok(markup.includes(`/api/notices/R26BK01915068/001/attachments/1?source=final-rfp&amp;group=${group}`));
  // 재수집 전에는 교부 정보는 유지하되 첨부 표를 표시하지 않는다.
  const legacy = await renderMarkup(await NoticeDetail({ notice, links: {} }));
  assert.match(legacy, /최종제안요청서 교부내용/);
  assert.doesNotMatch(legacy, /최종제안요청서교부-첨부파일/);
  // 교부가 철회된 상세에서 이전 저장 파일 링크가 노출되지 않는지 확인한다.
  const withdrawn = await renderMarkup(await NoticeDetail({
    notice: { ...notice, documents, payload: { ...payload, dmLastRfpDtbn: {} } }, links: {},
  }));
  assert.doesNotMatch(withdrawn, /최종제안요청서\.hwp|source=final-rfp/);
});

/**
 * 공고 재수집 진입점에서 교부 목록의 성공·빈 목록·실패·미교부 상태를 검증한다.
 * @param t 나라장터 응답을 대체하는 테스트 컨텍스트.
 */
test("공고 재수집은 교부 목록의 원본과 실패를 구분하고 미교부에는 조회하지 않는다", async function verifyRecollection(t) {
  // 동일 공고를 여러 번 수집하면서 교부 상태와 첨부 응답을 바꾼다.
  const key = { number: "R26BK01915068", revision: "001" };
  const lookup = { businessCode: "03", rawRevision: key.revision, methodCode: "낙030008", scsbdMthdDtlsCrtrNo: "00100" };
  const detail = { ...payload.dmItemMap, bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "경쟁적대화" };
  let issuance = payload.dmLastRfpDtbn;
  let rows = [file];
  let fail = false;
  let attachmentRequests = 0;
  // 실제 공고 수집 진입점에 상세와 부가 조회 응답을 제공한다.
  t.mock.method(globalThis, "fetch",
    /**
     * 공고 상세 및 교부 첨부 API를 모의 처리한다.
     * @param url 나라장터 조회 주소.
     * @returns 요청별 상세 또는 부가 조회 응답.
     */
    async (url) => {
      // 공고 상세에는 현재 시나리오의 교부 정보와 검증할 공고 식별자를 전달한다.
      const path = new URL(url).pathname;
      if (path.endsWith("/selectItemAnncMngV.do")) {
        return Response.json({ ErrorCode: 0, dmItemMap: detail, dmLastRfpDtbn: issuance });
      }
      // 첨부 요청의 실행 횟수와 성공·실패를 확인할 수 있게 한다.
      if (path.endsWith("/selectUntyAtchFileList.do")) {
        attachmentRequests += 1;
        return fail ? Response.json({ ErrorCode: -1 }, { status: 502 }) : Response.json({ ErrorCode: 0, dlUntyAtchFileL: rows });
      }
      // 다른 부가 조회에서는 현재 공고에 추가할 자료가 없는 상태를 응답한다.
      return Response.json({ ErrorCode: 0, dlWorkPrgsL: [], dlPstL: [] });
    });
  // 교부 파일이 있으면 수집 결과의 전용 문서 키에 원본을 담는다.
  const issued = await collectNotice(key, lookup.methodCode, undefined, lookup);
  assert.deepEqual(issued.notice.documents.finalRfpAttachments.dlUntyAtchFileL, [file]);
  // 성공 빈 목록은 저장 항목으로 남고 실패로 기록되지 않는다.
  rows = [];
  const empty = await collectNotice(key, lookup.methodCode, undefined, lookup);
  assert.deepEqual(empty.notice.documents.finalRfpAttachments.dlUntyAtchFileL, []);
  assert.ok(!empty.notice.documents.unavailable.includes("finalRfpAttachments"));
  // 교부 목록에만 오류가 생기면 기존 부분 실패 처리로 전달한다.
  fail = true;
  const failed = await collectNotice(key, lookup.methodCode, undefined, lookup);
  assert.equal(failed.notice.documents.finalRfpAttachments, undefined);
  assert.ok(failed.notice.documents.unavailable.includes("finalRfpAttachments"));
  // 그룹 번호만 남고 교부일시가 없는 상태는 첨부 API를 다시 호출하지 않는다.
  issuance = { ...issuance, rfpDtbnDt: null };
  const withdrawn = await collectNotice(key, lookup.methodCode, undefined, lookup);
  assert.equal(withdrawn.notice.documents.finalRfpAttachments, undefined);
  assert.equal(attachmentRequests, 3);
});

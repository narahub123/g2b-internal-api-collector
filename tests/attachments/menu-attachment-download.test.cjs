// 메뉴 안내자료를 조회할 때 쓰는 앱 변환기와 검증 도구를 준비한다.
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../scripts/register-project-typescript.cjs");

// 실제 파일 주소 생성기와 메뉴 안내자료 다운로드 응답 함수를 불러온다.
const { g2bDownloadUrl } = require("../../src/shared/api/g2b/g2b-download");
const { downloadMenuAttachment } = require("../../src/features/download-g2b-attachment/server/menu-attachment-download");

// 입찰무효 안내자료가 아닌 메뉴와 파일 순번으로 공용 처리 경로를 검증한다.
const material = { menuNo: "04567", materialSeq: 9, fileSeq: 2, menuInfo: '{"menuNo":"04567"}' };
// 원본 목록 응답에 포함되는 두 번째 파일의 메타데이터다.
const file = {
  untyAtchFileNo: "1b6a6a14-e8e9-4bbd-8709-6c8191c4b199",
  atchFileSqno: 2,
  atchFilePathNm: "/data/Attachfiles/a/2026/12/guide.pdf",
  orgnlAtchFileNm: "메뉴 안내자료.pdf",
};

/**
 * 여러 파일이 반환됐을 때 지정한 순번으로만 기존 RAON 목적지를 구성하는지 검증한다.
 * @param t 외부 요청을 테스트 중에만 모의 응답으로 바꾸는 테스트 컨텍스트.
 */
test("공용 메뉴 첨부 조회는 지정한 메뉴 자료의 파일을 기존 다운로드 주소로 연결한다", async function verifyMenuDownload(t) {
  // 실제 목록 요청의 헤더와 본문을 검증한 뒤 원본과 같은 목록을 응답한다.
  t.mock.method(globalThis, "fetch",
    /**
     * 공개 메뉴 첨부 API의 요청 계약과 파일 선택에 필요한 메타데이터를 재현한다.
     * @param url 조회를 요청한 나라장터 주소.
     * @param init 메뉴 헤더와 조회 조건을 포함한 요청 설정.
     * @returns 서로 다른 두 파일이 포함된 성공 응답.
     */
    async (url, init) => {
      // 요청이 지정한 메뉴 조회 API와 브라우저 원본 헤더를 사용하는지 확인한다.
      assert.equal(url.href, "https://www.g2b.go.kr/fs/fsc/fscb/UntyAtchFile/selectUntyAtchFileList.do");
      assert.equal(init.method, "POST");
      assert.equal(init.headers.get("Menu-Info"), material.menuInfo);
      assert.equal(init.headers.get("submissionid"), "untyAtchFileListId");
      assert.equal(init.headers.get("Usr-Id"), "null");
      assert.deepEqual(JSON.parse(init.body), { dlUntyAtchFileM: { menuNo: "04567", atetMatrSqno: 9 } });
      // 첫 번째 파일도 포함해 지정한 순번만 선택하는지 확인할 수 있게 한다.
      return Response.json({ ErrorCode: 0, dlUntyAtchFileL: [{ ...file, atchFileSqno: 1 }, file] });
    });
  // 다운로드 진입점이 반환한 목적지를 기존 공개 다운로드 함수의 결과와 비교한다.
  const response = await downloadMenuAttachment(new Request("https://example.test"), material);
  const expected = g2bDownloadUrl({
    kc: "c11", k01: "1", k05: "0", k26: file.atchFilePathNm, k31: file.orgnlAtchFileNm,
    k21: `${file.untyAtchFileNo},2`,
  });
  // 브라우저가 캐시 없이 검증된 나라장터 주소로 이동하는지 확인한다.
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), expected.href);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

/**
 * 빈 목록, 금지·중복·변조 파일, 잘못된 응답 및 점검 화면의 HTTP 처리를 검증한다.
 * @param t 외부 요청을 테스트 중에만 모의 응답으로 바꾸는 테스트 컨텍스트.
 */
test("메뉴 첨부 다운로드는 유효하지 않은 자료를 거부하고 실패 후 다시 조회할 수 있다", async function verifyFailures(t) {
  // 하나의 서버 진입점에서 실패 조건과 다음 요청에서의 복구 응답을 순서대로 재현한다.
  const cases = [
    [Response.json({ ErrorCode: 0, dlUntyAtchFileL: [] }), 404],
    [Response.json({ ErrorCode: 0, dlUntyAtchFileL: [{ ...file, dwnldPrmsYn: "N" }] }), 404],
    [Response.json({ ErrorCode: 0, dlUntyAtchFileL: [file, file] }), 404],
    [Response.json({ ErrorCode: 0, dlUntyAtchFileL: [{ ...file, atchFilePathNm: "/data/Attachfiles/a/../guide.pdf" }] }), 404],
    [Response.json({ ErrorCode: 0 }), 502],
    [new Response("<h1>시스템 점검 안내</h1><p>현재 웹 서비스가 중단되고 있음을 알려드립니다.</p>"), 503],
    [Response.json({ ErrorCode: 0, dlUntyAtchFileL: [file] }), 302],
  ];
  // 각 요청마다 바꿔 줄 원본 응답을 보관한다.
  let upstream;
  t.mock.method(globalThis, "fetch",
    /** 현재 사례에 해당하는 원본 응답을 반환한다.
     * @returns 현재 요청의 나라장터 응답.
     */
    async () => upstream);
  // 실패마다 새로 조회하고 적절한 응답을 반환하며 마지막 재시도가 성공하는지 확인한다.
  for (const [body, status] of cases) {
    // 현재 조건의 나라장터 응답을 준비한다.
    upstream = body;
    // 같은 자료에 대한 새 다운로드 요청을 보낸다.
    const response = await downloadMenuAttachment(new Request("https://example.test"), material);
    // 각 실패와 재시도 결과가 대응하는 HTTP 상태인지 확인한다.
    assert.equal(response.status, status);
  }
});

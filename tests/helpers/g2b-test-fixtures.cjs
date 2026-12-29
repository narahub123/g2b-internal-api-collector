const assert = require('node:assert/strict');
// 실제 점검 응답의 제목과 중단 문구를 재현해 HTTP 200에서도 판별하는지 확인한다.
const interruption = '현재 웹서비스가 중단되고 있음을 알려드립니다.';
const maintenanceHtml = `<html><title>시스템 점검 안내</title><h2>시스템점검안내</h2><p>${interruption}</p></html>`;
const maintenancePage = () => new Response(maintenanceHtml);
const success = (data = {}) => Response.json({ ErrorCode: 0, ...data });
const session = () => new Response('<html>정상</html>', { headers: { 'Set-Cookie': 'SESSION=test; Path=/' } });
const group = '00000000-0000-0000-0000-000000000001';
const collectedAt = '2026-11-01T00:00:00.000Z';
const key = { number: 'R26BK00000001', revision: '000' };

/**
 * 나라장터 공통 응답과 시나리오별 요청을 외부 연결 없이 처리한다.
 * @param t 모의 요청의 수명을 관리할 테스트 컨텍스트.
 * @param respond 테스트별 상세 응답 함수.
 * @param noticeList 공고 검색 결과를 반환하는 함수.
 * @param openingList 분류 목록 응답을 시나리오 본문에서 검사할지 여부.
 * @returns 테스트에서 설치한 fetch 모의 함수.
 */
function mockFetch(t, respond, noticeList = () => [], openingList = false) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'https://www.g2b.go.kr');
    const path = new URL(url).pathname;
    if (path.endsWith('/selectBidPbacScrollTypeList.do')) return success({ result: noticeList(JSON.parse(options.body).dlBidPbancLstM) });

    // 기존 상세 시나리오에는 익명 세션이 필요한 정상 빈 개찰 목록을 제공한다.
    if (!openingList && path.endsWith("/selectOnbsRsltClsfList.do")) {
      // 세션 전달 없이 목록을 조회하는 회귀는 기존 테스트에서도 거부한다.
      if (!new Headers(options.headers).get("Cookie"))
        return Response.json({ ErrorCode: -801 }, { status: 403 });
      // 사용자 정의 목록이 없는 테스트에서는 조회 성공과 0건을 반환한다.
      return success({ result: { onbsRsltClsfList: [] } });
    }
    return respond(path, options);
  });
}

function noticeRequest() {
  return new Request('http://localhost/api/notices', {
    method: 'POST',
    body: JSON.stringify({ ...key, methodCode: '' }),
  });
}

function noticeDetail(extra = {}) {
  return success({ dmItemMap: {
    bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: '새 공고',
    ...extra,
  } });
}
module.exports = { interruption, maintenanceHtml, maintenancePage, success, session, group, collectedAt, key, mockFetch, noticeRequest, noticeDetail };

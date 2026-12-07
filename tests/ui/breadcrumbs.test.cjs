const assert = require("node:assert/strict");
const test = require("node:test");

// 앱과 동일한 TypeScript 및 경로 별칭 해석을 사용한다.
require("../../scripts/register-project-typescript.cjs");

// 실제 상세 링크 생성기와 영역별 계층 생성기를 테스트에 연결한다.
const { collectionDetailPaths } = require("../../src/_pages/admin/config/routes");
const { getAdminBreadcrumbs } = require("../../src/_pages/admin/config/breadcrumbs");
const { getMyPageBreadcrumbs } = require("../../src/_pages/mypage/config/breadcrumbs");

// 서버 렌더링 결과에서 공통 본문의 위치와 보조 기술에 전달되는 탐색 구조를 검증한다.
const { renderMarkup } = require("../helpers/g2b-test-setup.cjs");
const { createElement } = require("react");
const { ServiceBreadcrumb } = require("../../src/shared/ui/ServiceBreadcrumb");
const { ServiceMain } = require("../../src/shared/ui/ServiceMain");

/**
 * 실제 계층의 표시 순서, 상위 이동 대상, 현재 항목의 비링크 상태를 검사한다.
 * @param {Array<{label: string, href?: string}>} items 경로에서 생성한 탐색 항목이다.
 * @param {string[]} labels 기대하는 표시 이름 순서다.
 * @param {string[]} links 기대하는 이동 가능 경로 순서다.
 * @throws 이름 또는 링크가 다르거나 계층에 중복 링크가 있으면 검증을 실패시킨다.
 */
function assertTrail(items, labels, links) {
  // 항목 이름과 이동 경로를 각각 추출해 계층 순서와 현재 위치를 검사한다.
  assert.deepEqual(items.map(({ label }) => label), labels);
  assert.deepEqual(items.flatMap(({ href }) => href ? [href] : []), links);
  assert.equal(items.at(-1).href, undefined);
  assert.equal(new Set(links).size, links.length);
}

test("관리자 정적 메뉴는 실제 조상 경로를 링크로 사용한다", () => {
  // 관리 화면의 각 메뉴 주소와 기대하는 표시 계층이다.
  const cases = [
    ["/admin", ["대시보드"]],
    ["/admin/g2b", ["관리자", "나라장터"]],
    ["/admin/manage", ["관리자", "관리"]],
    ["/admin/manage/notice-queue", ["관리자", "관리", "공고 수집 큐"]],
    ["/admin/manage/attachment-extraction", ["관리자", "관리", "첨부파일 추출 설정"]],
    ["/admin/manage/dictionaries", ["관리자", "관리", "사전 목록"]],
    ["/admin/manage/dictionaries/industry-law", ["관리자", "관리", "사전 목록", "업종 코드"]],
    ["/admin/manage/dictionaries/legal-districts", ["관리자", "관리", "사전 목록", "법정동 코드"]],
  ];
  // 루트의 링크가 중복되지 않고 중첩 메뉴의 조상을 순서대로 연결하는지 확인한다.
  for (const [path, labels] of cases) {
    // 이 정적 메뉴의 실제 상위 주소를 루트부터 순서대로 수집한다.
    const links = cases.flatMap(([parent]) => path.startsWith(parent + "/") ? [parent] : []);
    // 목록에서 선택한 하나의 끝 항목은 링크가 없어야 한다.
    assertTrail(getAdminBreadcrumbs(path), labels, links);
  }
});

test("나라장터 목록과 상세는 업무명과 단일 상세 항목을 표시한다", () => {
  // 실제 업무별 목록 이름과 상세 이름으로 번호 또는 번호·차수 경로를 검증한다.
  const cases = [
    ["order-plans", "발주계획", "발주계획 상세"],
    ["contract-requests", "계약요청", "계약요청 상세"],
    ["prior-specs", "사전규격", "사전규격 상세"],
    ["notices", "입찰공고", "공고 상세"],
    ["opening-results", "개찰결과", "개찰결과 상세"],
    ["contracts", "계약현황", "계약현황 상세"],
  ];
  // 기존 상세 링크 생성기로 업무별 경로를 만든 뒤 표시 계층을 검사한다.
  for (const [section, label, detail] of cases) {
    // 각 업무가 제공하는 목록과 상세 주소다.
    const listPath = "/admin/g2b/" + section;
    const detailPath = collectionDetailPaths[section]({ number: "TEST-123", revision: "01" });
    // 기본 업무 계층에서 상세로 이동하면 목록 링크와 상세 항목만 추가된다.
    assertTrail(getAdminBreadcrumbs(listPath), ["관리자", "나라장터", label], ["/admin", "/admin/g2b"]);
    assertTrail(getAdminBreadcrumbs(detailPath), ["관리자", "나라장터", label, detail], ["/admin", "/admin/g2b", listPath]);
  }
});

test("마이페이지 메뉴와 상세는 실제 상위 화면에 연결한다", () => {
  // 마이페이지의 기본 화면에서는 현재 화면으로 돌아오는 진입 링크가 없다.
  assertTrail(getMyPageBreadcrumbs("/mypage/user"), ["홈", "마이페이지", "사용자 정보"], ["/"]);
  // 기본 화면 외의 메뉴에서는 기존 진입 경로를 상위 링크로 제공한다.
  assertTrail(getMyPageBreadcrumbs("/mypage/business"), ["홈", "마이페이지", "사업자 정보"], ["/", "/mypage"]);
  assertTrail(getMyPageBreadcrumbs("/mypage/recommendation"), ["홈", "마이페이지", "추천"], ["/", "/mypage"]);
  assertTrail(getMyPageBreadcrumbs("/mypage/interests"), ["홈", "마이페이지", "관심"], ["/", "/mypage"]);
  // 사업자 상세의 바로 위 항목은 사업자 정보 목록에 연결된다.
  assertTrail(getMyPageBreadcrumbs("/mypage/business/123"), ["홈", "마이페이지", "사업자 정보", "사업자 상세"], ["/", "/mypage", "/mypage/business"]);
  // Next.js가 숫자로 디코딩하는 직접 접근 주소에서도 같은 계층을 표시한다.
  assertTrail(getMyPageBreadcrumbs("/mypage/business/%31"), ["홈", "마이페이지", "사업자 정보", "사업자 상세"], ["/", "/mypage", "/mypage/business"]);
});

test("제외 경로와 미등록 경로에는 임의의 계층을 만들지 않는다", () => {
  // 기존 리디렉션 주소, 미등록 메뉴 및 상세 경로 깊이가 틀린 주소를 검사한다.
  for (const path of ["/", "/admin-other", "/admin/g2b/notice-queue", "/admin/g2b/notices/123", "/admin/g2b/notices/123/01/extra", "/admin/g2b/order-plans/123/01", "/admin/manage/dictionaries/unknown"]) {
    // 관리자 탐색에서 알려진 화면만 반환해야 한다.
    assert.deepEqual(getAdminBreadcrumbs(path), []);
  }
  // 마이페이지 외부, 적용 제외 화면 및 유효하지 않은 사업자 상세를 확인한다.
  for (const path of ["/", "/admin", "/mypage", "/mypage/account-complete", "/mypage/user/extra", "/mypage/business/0", "/mypage/business/01", "/mypage/business/1/extra", "/mypage/business/%2F", "/mypage/business/%"]) {
    // 제외 주소는 공통 본문에 탐색을 만들지 않아야 한다.
    assert.deepEqual(getMyPageBreadcrumbs(path), []);
  }
});

test("공통 본문은 제목 앞에 링크와 현재 위치를 구분해 표시한다", async () => {
  // 기본 마이페이지 계층은 홈 링크, 링크 없는 상위 위치, 현재 위치를 모두 포함한다.
  const items = getMyPageBreadcrumbs("/mypage/user");
  // 실제 본문과 탐색 요소를 렌더링해 문서 순서와 접근성 속성을 검사한다.
  const heading = createElement("h1", null, "마이페이지 제목");
  const breadcrumb = createElement(ServiceBreadcrumb, { items });
  const markup = await renderMarkup(createElement(ServiceMain, { breadcrumb }, heading));
  // 상위 주소가 있는 홈만 링크이며 현재 위치에만 현재 페이지 상태를 제공한다.
  assert.match(markup, /<nav[^>]+aria-label="현재 위치"/);
  assert.match(markup, /<a[^>]+href="\/"[^>]*>홈<\/a>/);
  assert.match(markup, /<span[^>]+data-slot="breadcrumb-text"[^>]*>마이페이지<\/span>/);
  assert.match(markup, /<span[^>]+aria-current="page"[^>]*>사용자 정보<\/span>/);
  assert.match(markup, /<svg[^>]+data-slot="breadcrumb-separator"[^>]+aria-hidden="true"/);
  assert.match(markup, /<\/nav><h1>마이페이지 제목<\/h1>/);

  // 슬롯이 없거나 경로가 매핑되지 않는 화면은 기존 본문 결과가 그대로 유지된다.
  const withoutBreadcrumb = await renderMarkup(createElement(ServiceMain, null, heading));
  const withEmptyBreadcrumb = await renderMarkup(createElement(ServiceMain, {
    breadcrumb: createElement(ServiceBreadcrumb, { items: [] }),
  }, heading));
  // 빈 탐색 영역이나 여백용 래퍼가 추가되지 않는지 확인한다.
  assert.doesNotMatch(withoutBreadcrumb, /<nav/);
  assert.equal(withEmptyBreadcrumb, withoutBreadcrumb);
});

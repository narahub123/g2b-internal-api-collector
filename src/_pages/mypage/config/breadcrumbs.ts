import { AUTH_SUCCESS_PATH } from "@/shared/config/auth";
import {
  DEFAULT_MENU_ID,
  MYPAGE_MENUS,
  myPageBusinessPath,
  myPageMenuPath,
  parseMyPageBusinessId,
} from "@/shared/config/mypage";
import type { BreadcrumbItemData } from "@/shared/ui/ServiceBreadcrumb";

/**
 * Next.js의 상세 경로 매개변수 해석에 맞춰 사업자 ID의 주소 표기를 복원한다.
 * @param segment 사업자 정보 목록에 이어지는 원본 경로 부분이다.
 * @returns 디코딩한 식별자이며 인코딩이 잘못되면 undefined를 반환한다.
 */
function decodeBusinessSegment(segment: string): string | undefined {
  try {
    // 상세 페이지의 params와 동일하게 퍼센트 인코딩을 한 번 해제한다.
    return decodeURIComponent(segment);
  } catch {
    // 잘못된 주소가 탐색 영역 렌더링을 중단시키지 않도록 일치 대상에서 제외한다.
    return undefined;
  }
}

/**
 * 마이페이지의 메뉴 및 사업자 상세 주소를 공통 탐색 항목으로 변환한다.
 * @param pathname 검색 파라미터 없이 현재 브라우저에서 읽은 경로다.
 * @returns 대상 화면의 계층 또는 대상 범위에 속하지 않는 경로의 빈 배열이다.
 */
export function getMyPageBreadcrumbs(pathname: string): BreadcrumbItemData[] {
  // 메뉴에 정확히 일치하는 주소가 있는지 확인한다.
  const menu = MYPAGE_MENUS.find(({ id }) => myPageMenuPath(id) === pathname);
  // 사업자 정보의 라벨과 목록 주소를 기존 메뉴 정의에서 가져온다.
  const business = MYPAGE_MENUS.find(({ id }) => id === "business");
  const businessPath = myPageMenuPath(business.id);
  const businessPrefix = businessPath + "/";

  // 목록 바로 아래의 식별자만 기존 상세 페이지와 동일한 규칙으로 검증한다.
  const businessSegment = pathname.startsWith(businessPrefix)
    ? decodeBusinessSegment(pathname.slice(businessPrefix.length))
    : undefined;
  // 디코딩된 값이 실제 상세 주소의 단일 양의 정수 세그먼트와 일치하는지 확인한다.
  const businessId = parseMyPageBusinessId(businessSegment);
  const isBusinessDetail = businessId !== undefined
    && myPageBusinessPath(businessId) === businessPrefix + businessSegment;

  // 리디렉션 전 주소, 계정 연결 완료 및 미등록 주소는 표시 대상에서 제외한다.
  if (!menu && !isBusinessDetail) return [];

  // 기본 메뉴에서는 진입 경로가 현재 화면으로 돌아오므로 마이페이지를 텍스트로 제공한다.
  const rootItems: BreadcrumbItemData[] = [
    { label: "홈", href: "/" },
    menu?.id === DEFAULT_MENU_ID ? { label: "마이페이지" } : { label: "마이페이지", href: AUTH_SUCCESS_PATH },
  ];

  // 일반 메뉴에서는 해당 메뉴 이름만 마지막 위치로 표시한다.
  if (menu) return [...rootItems, { label: menu.label }];

  // 사업자 상세는 목록에 돌아가는 링크와 식별자를 포함하지 않는 현재 위치를 표시한다.
  return [...rootItems, { label: business.label, href: businessPath }, { label: "사업자 상세" }];
}

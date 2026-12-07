import type { BreadcrumbItemData } from "@/shared/ui/ServiceBreadcrumb";
import { ADMIN_G2B_SECTIONS, ADMIN_NAVIGATION, type NavigationItem } from "./navigation";
import { ADMIN_HOME_PATH, type collectionDetailPaths } from "./routes";

/** 목록에 등록되지 않은 상세 화면의 이름과 목록 아래 경로 형태를 업무별로 정의한다. */
const details = {
  "order-plans": { label: "발주계획 상세", suffix: /^[^/]+$/ },
  "contract-requests": { label: "계약요청 상세", suffix: /^[^/]+\/[^/]+$/ },
  "prior-specs": { label: "사전규격 상세", suffix: /^[^/]+$/ },
  notices: { label: "공고 상세", suffix: /^[^/]+\/[^/]+$/ },
  "opening-results": { label: "개찰결과 상세", suffix: /^[^/]+\/[^/]+$/ },
  contracts: { label: "계약현황 상세", suffix: /^[^/]+\/[^/]+$/ },
} satisfies Record<keyof typeof collectionDetailPaths, {
  /** 업무 식별자 대신 표시할 상세 화면 이름이다. */
  label: string;
  /** 해당 상세 라우트가 요구하는 하위 경로의 깊이를 확인한다. */
  suffix: RegExp;
}>;

/**
 * 메뉴 트리에서 지정 경로에 해당하는 항목과 상위 계층을 찾는다.
 * @param items 현재 깊이에서 확인할 관리자 메뉴다.
 * @param href 메뉴에 정확히 등록된 주소다.
 * @returns 상위부터 현재 메뉴까지의 경로를 반환하며 일치하지 않으면 undefined를 반환한다.
 */
function findMenuTrail(items: readonly NavigationItem[], href: string): NavigationItem[] | undefined {
  // 현재 단계의 메뉴마다 현재 주소와 자식 트리를 확인한다.
  for (const item of items) {
    // 메뉴 주소와 정확히 일치하면 해당 메뉴를 마지막 항목으로 반환한다.
    if (item.href === href) return [item];

    // 하위 메뉴가 있을 때만 탐색하고 일치한 자식 계층 앞에 현재 조상을 추가한다.
    const childTrail = item.children && findMenuTrail(item.children, href);
    if (childTrail) return [item, ...childTrail];
  }

  // 등록되지 않은 주소에 임의의 상위 계층을 만들지 않는다.
  return undefined;
}

/**
 * 관리자 URL을 실제 메뉴 계층과 상세 화면 이름으로 변환한다.
 * @param pathname 검색 파라미터 없이 현재 브라우저에서 읽은 경로다.
 * @returns 현재 위치까지의 표시 항목 또는 관리 화면으로 인식할 수 없는 경우 빈 배열이다.
 */
export function getAdminBreadcrumbs(pathname: string): BreadcrumbItemData[] {
  // 알려진 업무 목록을 기준으로 정확한 상세 경로 형태에 맞는지 확인한다.
  const section = ADMIN_G2B_SECTIONS.find(({ section, href }) => {
    // 업무 목록 주소 바로 아래에 있는 전체 하위 경로의 깊이를 검사한다.
    const prefix = href + "/";
    return pathname.startsWith(prefix) && details[section].suffix.test(pathname.slice(prefix.length));
  });
  // 상세의 부모 목록 또는 현재 메뉴의 실제 조상을 메뉴 설정에서 찾는다.
  const trail = findMenuTrail(ADMIN_NAVIGATION, section?.href ?? pathname);
  // 리디렉션 전 주소나 등록되지 않은 경로에는 탐색을 표시하지 않는다.
  if (!trail) return [];

  // 대시보드는 루트 자체이므로 현재 메뉴 이름 하나만 표시한다.
  if (pathname === ADMIN_HOME_PATH) return [{ label: trail[0].label }];

  // 메뉴의 기존 이름과 링크를 사용하며 현재 메뉴 항목의 링크는 생략한다.
  const menuItems = trail.map(({ label, href }) => href === pathname ? { label } : { label, href });
  // 상세 화면은 번호나 차수를 나누지 않고 하나의 현재 위치로 끝낸다.
  if (section) menuItems.push({ label: details[section.section].label });

  // 하위 화면에서는 대시보드로 연결되는 관리자 루트를 맨 앞에 표시한다.
  return [{ label: "관리자", href: ADMIN_HOME_PATH }, ...menuItems];
}

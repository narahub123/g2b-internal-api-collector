"use client";

import { usePathname } from "next/navigation";
import { ServiceBreadcrumb } from "@/shared/ui/ServiceBreadcrumb";
import { getMyPageBreadcrumbs } from "../config/breadcrumbs";

/**
 * 주소가 바뀔 때 마이페이지 계층을 다시 계산하고 공통 탐색 UI에 전달한다.
 * @returns 현재 마이페이지 화면의 계층을 표시하는 Breadcrumb이다.
 */
export function MyPageBreadcrumb() {
  // 직접 접근과 브라우저 이력 탐색에서도 현재 주소의 경로 부분을 읽는다.
  const pathname = usePathname();
  // 주소에 해당하는 항목만 렌더링할 수 있도록 공통 탐색에 전달한다.
  return <ServiceBreadcrumb items={getMyPageBreadcrumbs(pathname)} />;
}

import type { ComponentProps } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/shared/lib/utils";

/**
 * 현재 위치 안내를 본문 상단의 독립 탐색 영역으로 표시한다.
 * @param props 탐색 영역의 접근성 이름과 항목 목록을 포함하는 속성이다.
 * @returns 공통 본문과 간격이 적용된 탐색 영역이다.
 */
export function Breadcrumb(props: ComponentProps<"nav">) {
  // 실제 탐색이 표시될 때만 다음 본문과의 간격을 확보한다.
  return <nav data-slot="breadcrumb" className="mb-4 min-w-0" {...props} />;
}

/**
 * 계층 순서를 보조 기술에 제공하고 좁은 화면에서는 항목을 줄바꿈한다.
 * @param props 목록의 자식 항목과 문서 속성이다.
 * @returns 공통 색상과 간격을 사용하는 순서 있는 목록이다.
 */
export function BreadcrumbList(props: ComponentProps<"ol">) {
  // 목록 순서의 의미를 유지하면서 너비가 부족하면 다음 줄에 이어 표시한다.
  return (
    <ol
      data-slot="breadcrumb-list"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
      {...props}
    />
  );
}

/**
 * 구분자와 위치 이름이 같은 줄에서 시작하도록 하나의 목록 항목으로 묶는다.
 * @param props 위치 이름과 선택 구분자를 포함하는 목록 항목 속성이다.
 * @returns 이름이 길어도 컨테이너 너비 안에서 줄바꿈되는 항목이다.
 */
export function BreadcrumbItem(props: ComponentProps<"li">) {
  // 구분자는 항목의 시작에 두고 긴 이름만 필요한 경우 나누어 표시한다.
  return (
    <li
      data-slot="breadcrumb-item"
      className="flex min-w-0 max-w-full items-baseline gap-2 [overflow-wrap:anywhere]"
      {...props}
    />
  );
}

/**
 * 상위 위치로 이동하는 클라이언트 링크를 표시한다.
 * @param props.href 실제 상위 화면이나 등록된 진입 경로다.
 * @param props.children 링크에 표시하는 상위 위치 이름이다.
 * @returns 포커스 표시를 제공하고 미리 조회하지 않는 링크다.
 */
export function BreadcrumbLink({ href, children }: Pick<ComponentProps<typeof Link>, "href" | "children">) {
  // 기존 탐색 이력을 사용하며 링크가 보이거나 가리켜져도 대상 화면을 미리 조회하지 않는다.
  return (
    <Link
      data-slot="breadcrumb-link"
      href={href}
      prefetch={false}
      className="min-w-0 rounded-sm hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {children}
    </Link>
  );
}

/**
 * 이동할 링크가 없는 위치 이름을 일반 텍스트로 표시한다.
 * @param props.children 화면에 표시하는 위치 이름이다.
 * @param props.current 현재 위치 여부로, 마지막 항목에만 설정한다.
 * @returns 현재 위치인 경우 접근성 상태와 강조 색상이 적용된 텍스트다.
 */
export function BreadcrumbText({ children, current }: ComponentProps<"span"> & { current: boolean }) {
  // 현재 위치에만 접근성 상태를 제공해 링크 없는 상위 위치와 구분한다.
  return (
    <span
      data-slot={current ? "breadcrumb-page" : "breadcrumb-text"}
      aria-current={current ? "page" : undefined}
      className={cn("min-w-0", current && "text-foreground")}
    >
      {children}
    </span>
  );
}

/**
 * 위치 사이의 시각적 계층을 표시한다.
 * @returns 보조 기술에서 제외하고 줄바꿈 시 크기를 유지하는 장식 아이콘이다.
 */
export function BreadcrumbSeparator() {
  // 탐색 순서는 목록이 전달하므로 화살표는 장식으로만 제공한다.
  return <ChevronRight data-slot="breadcrumb-separator" aria-hidden="true" className="size-3.5 shrink-0 self-center" />;
}

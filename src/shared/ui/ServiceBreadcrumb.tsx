import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
  BreadcrumbText,
} from "./breadcrumb";

/** 상위 위치부터 현재 위치까지 표시할 계층의 개별 항목이다. */
export type BreadcrumbItemData = {
  /** 화면에 표시하는 위치 이름이다. */
  label: string;
  /** 이동할 수 있는 상위 위치의 주소다. 현재 위치와 링크 없는 상위 항목은 생략한다. */
  href?: string;
};

/**
 * 영역에서 결정한 계층을 공통 Breadcrumb으로 표시한다.
 * @param props.items 상위 위치부터 현재 위치 순서로 정렬한 항목이다.
 * @returns 항목이 있으면 현재 위치 안내를, 비어 있으면 null을 반환한다.
 */
export function ServiceBreadcrumb({ items }: { items: readonly BreadcrumbItemData[] }) {
  // 표시할 경로가 없으면 빈 탐색 영역이나 본문 여백이 생기지 않도록 종료한다.
  if (!items.length) return null;

  // 순서 있는 목록에 상위 위치와 현재 위치를 표시한다.
  return (
    <Breadcrumb aria-label="현재 위치">
      <BreadcrumbList>
        {items.map(({ label, href }, index) => {
          // 마지막 항목은 주소가 전달되더라도 현재 위치 텍스트로 표시한다.
          const current = index === items.length - 1;

          // 상위 주소가 있는 항목에만 링크를 배치하고 구분자는 첫 항목 이후부터 표시한다.
          return (
            <BreadcrumbItem key={index}>
              {index > 0 && <BreadcrumbSeparator />}
              {!current && href ? (
                <BreadcrumbLink href={href}>{label}</BreadcrumbLink>
              ) : (
                <BreadcrumbText current={current}>{label}</BreadcrumbText>
              )}
            </BreadcrumbItem>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

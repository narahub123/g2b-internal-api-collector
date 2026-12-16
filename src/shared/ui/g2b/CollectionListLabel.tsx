import type { ReactNode } from "react";
import { resolveG2bBusinessBadge } from "@/shared/lib/g2b/g2b-business";
import { BusinessBadge } from "@/shared/ui/g2b/BusinessBadge";
import { UncollectedBadge } from "@/shared/ui/g2b/UncollectedBadge";
import { decodeHTMLStrict } from "entities";

/**
 * 모든 업무의 목록 행에서 제목, 식별자, 업무 배지 순서로 표시한다.
 * 제목이 비어 있으면 식별자를 바로 표시하고, 업무구분이 없으면 배지를 생략한다.
 * @param props 제목·식별자·업무구분과 선택적 추가 배지를 전달한다.
 * @param props.additionalBadges 업무구분 다음에 표시할 업무별 배지.
 * @param props.uncollected 저장 자료가 없을 때만 업무 배지 옆에 미수집을 표시한다.
 * @returns 목록 행의 제목과 표시할 배지를 포함한 요소.
 */
export function CollectionListLabel({ identifier, title, businessCode, businessLabel, additionalBadges, uncollected }: {
  identifier: string;
  title?: string | null;
  businessCode?: string | null;
  businessLabel?: string | null;
  // 목록 업무에서 정한 추가 배지를 기존 업무구분 배지 뒤에 배치한다.
  additionalBadges?: ReactNode;
  uncollected?: boolean;
}) {
  const displayTitle = typeof title === "string" ? decodeHTMLStrict(title).trim() : "";
  return (
    <span className="wrap-anywhere">
      {displayTitle ? `${displayTitle} (${identifier})` : identifier}{" "}
      {/* 저장 코드와 명칭으로 목록의 업무구분 배지를 표시한다. */}
      <BusinessBadge business={resolveG2bBusinessBadge(businessCode, businessLabel)} />
      {/* 추가 배지가 있는 업무는 기존 배지 뒤에 간격을 두고 표시한다. */}
      {additionalBadges && <>{" "}{additionalBadges}</>}
      {uncollected && <>{" "}<UncollectedBadge /></>}
    </span>
  );
}

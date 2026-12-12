import { Badge } from "@/shared/ui/badge";

/**
 * 연계기관으로 확인된 입찰공고의 출처를 목록과 상세에서 같은 모양으로 표시한다.
 * @returns 연계기관 문구를 표시하는 보조 배지.
 */
export function LinkedInstitutionBadge() {
  // 공고의 업무구분 옆에서 기관 연계 여부를 텍스트로 표시한다.
  return <Badge variant="secondary">연계기관</Badge>;
}

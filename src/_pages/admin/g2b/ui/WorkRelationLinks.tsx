import { WorkRelationLinks as SharedWorkRelationLinks } from "@/shared/ui/g2b/WorkRelationLinks";
import { collectionDetailPaths } from "@/_pages/admin/config/routes";

export { loadWorkRelations } from "@/server/g2b/repository/load-work-relations";

/**
 * 공용 연관 업무 목록에 관리자 상세 주소를 연결한다.
 * @param props 관계 목록, 기존 표시 경로 및 배치 위치.
 * @returns 표시할 관리자 연관 업무 목록 또는 표시 대상이 없을 때 null.
 */
export function WorkRelationLinks(props: Omit<Parameters<typeof SharedWorkRelationLinks>[0], "detailPath">) {
  // 업무마다 기존 관리자 라우트 생성기를 사용해 표시할 링크를 구성한다.
  return SharedWorkRelationLinks({
    ...props,
    /**
     * 연관 업무 키를 관리자 상세 주소로 변환한다.
     * @param section 연결할 나라장터 업무.
     * @param key 연결할 업무의 번호와 차수.
     * @returns 해당 업무의 관리자 상세 주소.
     */
    detailPath: (section, key) => collectionDetailPaths[section](key),
  });
}

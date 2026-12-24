import { getG2bDatabase } from "@/server/g2b/repository";
import { openWorkRelations, workRelationFailure, type WorkKey, type WorkRelationListOptions } from "./work-relations";

/**
 * 관리자와 사용자 상세에서 쓸 관계를 기존 업무 연결에서 일괄 조회한다.
 * @param work 상세 원본의 업무 키.
 * @param options 사용자 상세에서 모의공고를 연결 대상에서 제외할지 지정한다.
 * @returns 저장된 관계 목록. 조회에 실패하면 빈 목록을 반환한다.
 * @throws 공용 DB 연결을 구성할 수 없는 경우.
 */
export async function loadWorkRelations(work: WorkKey, options?: WorkRelationListOptions) {
  // 앱과 워커가 사용하는 PostgreSQL 풀에서 관계를 조회한다.
  const db = getG2bDatabase();
  // 레거시 SQLite 화면 테스트는 기존 원본 링크만 표시한다.
  if (db.dialect !== "postgres") return [];
  try {
    // 관계 링크에 필요한 데이터만 읽고 원본 상세 조회는 기존 페이지에 맡긴다.
    return await openWorkRelations(db).list(work, options);
  } catch (error) {
    // 관계 조회 오류가 기존 원본의 상세 렌더링으로 전파되지 않도록 한다.
    console.error("[나라장터 관계 조회]", workRelationFailure(work, error));
    return [];
  }
}

import type { BusinessApi } from "@/entities/business/model/business-apis";
import type { G2bDatabase } from "./database";

/** 추천 원본을 제공하며 최초 버전 발급에 정상 수집이 필요한 업무 유형이다. */
export const BUSINESS_RECOMMENDATION_KINDS: readonly BusinessApi[] = ["basic", "industry", "product", "sanction"];

/** 최초 발급 시 확인할 각 유형을 안전한 SQL 매개변수로 전달한다. */
const recommendationKindParameters = Array(BUSINESS_RECOMMENDATION_KINDS.length).fill("?").join(", ");

/**
 * 후보 검색 시작 시 사업자 한 곳의 버전과 추천 원본을 같은 SQL 문에 준비하는 PostgreSQL CTE 정의다.
 * 서버에서 작성한 검색 SQL의 WITH 뒤에 붙이고 첫 번째 바인딩 값으로 내부 사업자 ID를 전달한다.
 * recommendation_search_business에는 존재하는 대상만 남으므로 버전 미발급(NULL)과 미등록(행 없음)을 구분할 수 있다.
 * recommendation_search_items는 유형, 전체 원본, 비교값을 행 단위로 제공하며 비어 있는 유형은 행이 없다.
 * 후속 CTE와 최종 조회는 같은 문에서 준비된 행을 여러 번 참조하고 필요한 결과만 반환한다.
 */
export const businessRecommendationSearchCtes = `
  recommendation_search_business AS MATERIALIZED (
    -- 기존 기본키로 대상을 확인하고 원본과 같은 SQL 스냅샷의 버전을 확보한다.
    SELECT id, recommendation_data_version
    FROM businesses
    WHERE id = ?
  ),
  recommendation_search_items AS MATERIALIZED (
    -- 존재하는 사업자에 대해서만 네 유형의 전체 원본과 공통 비교값을 한 번 읽는다.
    SELECT item.kind, item.payload, item.comparison
    FROM recommendation_search_business b
    CROSS JOIN LATERAL public.g2b_business_recommendation_items(b.id) item
  )`;

/**
 * 현재 트랜잭션에 반영된 추천 원본을 기준으로 버전을 갱신한다.
 * 사업자 잠금을 보유한 수집 저장 호출자가 유형별 원본을 교체한 직후 실행한다.
 * 최초에는 네 유형이 모두 정상 완료됐는지 확인하고, 이후에는 다른 유형의 수집 상태와 관계없이 저장된 정상 원본을 사용한다.
 * @param db 사업자 행 잠금과 원본 교체를 진행 중인 PostgreSQL 연결.
 * @param id 현재 실행권으로 원본을 교체한 공유 사업자의 내부 ID.
 * @throws 비교값 생성 또는 버전 저장에 실패하면 원본 교체도 롤백되도록 DB 오류를 전달한다.
 */
export async function updateBusinessRecommendationVersion(db: G2bDatabase, id: number): Promise<void> {
  // 최초 발급 조건을 충족한 사업자만 골라 해시를 한 번 계산하고, 값이 바뀐 경우에만 기록한다.
  await db.execute({
    sql: `WITH candidate AS MATERIALIZED (
            SELECT b.id, public.g2b_business_recommendation_digest(b.id) AS digest
            FROM businesses b
            WHERE b.id = ? AND (
              -- 이미 발급한 업체는 다른 유형의 이전 정상 원본을 그대로 사용한다.
              b.recommendation_data_version IS NOT NULL OR (
                -- 수집 상태 기본키가 업체와 유형별로 유일하므로 성공 건수로 최초 발급 가능 여부를 확인한다.
                SELECT COUNT(*) FROM business_collection c
                WHERE c.business_id = b.id AND c.status = 'succeeded'
                  AND c.kind IN (${recommendationKindParameters})
              ) = ?
            )
          )
          UPDATE businesses b SET recommendation_data_version = candidate.digest
          FROM candidate
          WHERE b.id = candidate.id AND b.recommendation_data_version IS DISTINCT FROM candidate.digest`,
    args: [id, ...BUSINESS_RECOMMENDATION_KINDS, BUSINESS_RECOMMENDATION_KINDS.length],
  });
}

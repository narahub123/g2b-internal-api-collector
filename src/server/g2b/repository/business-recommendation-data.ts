import type { BusinessApi } from "@/entities/business/model/business-apis";
import type { G2bDatabase } from "./database";

/** 추천 원본을 제공하며 최초 버전 발급에 정상 수집이 필요한 업무 유형이다. */
export const BUSINESS_RECOMMENDATION_KINDS: readonly BusinessApi[] = ["basic", "industry", "product", "sanction"];

/** 최초 발급 시 확인할 각 유형을 안전한 SQL 매개변수로 전달한다. */
const recommendationKindParameters = Array(BUSINESS_RECOMMENDATION_KINDS.length).fill("?").join(", ");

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

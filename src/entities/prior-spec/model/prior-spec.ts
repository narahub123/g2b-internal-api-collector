import { g2bNumber } from "@/shared/model/g2b/g2b-number";

export type PriorSpec = {
  number: string;
  collectedAt: string;
  payload: Record<string, unknown> & { dlBfSpecM: Record<string, unknown> };
  attachments?: Record<string, unknown>;
};

/**
 * 공고 원본에서 사전규격등록번호를 조회한다.
 * @param payload 공고 상세 응답.
 * @returns 연결된 사전규격 번호 또는 undefined.
 */
export function getNoticePriorSpecNumber(payload: Record<string, unknown>) {
  // 외자 전용 상세의 사전규격 등록번호도 동일한 관계 키로 읽는다.
  const detail = (payload.dmItemMap ?? payload.dlBidPbancM) as Record<string, unknown> | undefined;
  const spec = payload.dlBfSpecM as Record<string, unknown> | undefined;
  return g2bNumber(detail?.bfSpecRegNo) ?? g2bNumber(spec?.bfSpecRegNo);
}

/**
 * 사전규격 원본이 명시한 발주계획통합번호를 검증한다.
 * @param spec 사전규격 상세 원본.
 * @returns 유효한 발주계획번호 또는 undefined.
 */
export function getPriorSpecOrderPlanNumber(spec: PriorSpec) {
  // 발주계획통합번호가 유효할 때만 공통 관계 키로 사용한다.
  return g2bNumber(spec.payload.dlBfSpecM.oderPlanNo);
}

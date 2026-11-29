import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * 관리자 상세에 포함된 결과 ID에 대해서만 페이지 조회용 서명을 발급한다.
 * 미리보기 발급 서버와 검증 서버는 동일한 전용 서명 키를 사용한다.
 * @param resultId 관리자가 조회하는 추출 결과의 내부 식별자.
 * @returns 결과별 서명. 전용 키가 비어 있으면 undefined.
 */
export function signAttachmentResult(resultId: number) {
  // 환경별로 발급과 검증에 공유하는 전용 키를 읽는다.
  const secret = process.env.ATTACHMENT_PREVIEW_SIGNING_SECRET?.trim();
  // 키가 있는 환경에서만 미리보기 결과에 서명한다.
  return secret && createHmac("sha256", secret).update(`g2b:attachment-pdf:v1:${resultId}`).digest("hex");
}

/**
 * 미리보기 조회 전에 서명 형식을 확인하고 현재 키로 계산한 값과 상수 시간으로 비교한다.
 * @param resultId 요청이 조회하려는 추출 결과의 내부 식별자.
 * @param signature 요청 헤더가 제공한 서명. 헤더가 없으면 null.
 * @returns 현재 키가 설정돼 있고 요청 서명이 해당 결과에 유효하면 true.
 */
export function verifyAttachmentResult(resultId: number, signature: string | null) {
  // 유효한 길이와 형식의 서명만 바이트 비교에 전달한다.
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  // 현재 키로 계산한 결과별 서명을 비교한다.
  const expected = signAttachmentResult(resultId);
  // 키가 제거되거나 교체되면 이전에 발급한 미리보기 요청을 차단한다.
  return Boolean(expected && timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex")));
}

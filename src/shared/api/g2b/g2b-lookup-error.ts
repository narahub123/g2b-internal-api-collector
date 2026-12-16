/** 조회 업체를 특정하지 못했거나 반환 식별자가 다른 경우의 화면용 오류다. */
export class G2bLookupError extends Error {
  /**
   * 원본 응답을 노출하지 않고 조회 실패의 종류와 사용자 안내를 전달한다.
   * @param status 조회 대상 없음 또는 결과 검증 실패를 나타내는 HTTP 상태.
   * @param message 화면에 표시해도 되는 오류 안내.
   */
  constructor(readonly status: 404 | 502, message: string) {
    super(message);
  }
}

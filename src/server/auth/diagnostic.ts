import { describeCollectionError, type CollectionDiagnostic } from "@/shared/api/g2b/collection-diagnostic";

/**
 * 인증 작업의 오류에서 정제한 메시지, 코드와 호출 위치만 서버 로그에 남긴다.
 * @param label 실패한 인증 작업의 로그 식별자.
 * @param step 예외가 발생했을 때 실행하던 단계.
 * @param error 해당 단계에서 받은 예외.
 * @param transientSecrets 요청에서 이미 알고 있는 일회성 인증 값.
 */
export function logAuthFailure(label: string, step: string, error: unknown, transientSecrets: readonly string[] = []) {
  // 연결 문자열 자체와 파싱된 비밀번호를 모두 가릴 수 있도록 인증 값 목록을 구성한다.
  const databaseUrls = [process.env.DATABASE_URL, process.env.DATABASE_URL_UNPOOLED];
  const secrets = new Set([...databaseUrls, process.env.AUTH_SECRET, process.env.GOOGLE_CLIENT_SECRET, ...transientSecrets]);
  for (const connection of databaseUrls) {
    // 유효하지 않은 환경값도 원문은 마스킹 목록에 남겨 연결 설정 오류에서 노출되지 않게 한다.
    const url = connection ? URL.parse(connection.trim()) : null;
    if (!url?.password) continue;
    secrets.add(url.password);
    try {
      secrets.add(decodeURIComponent(url.password));
    } catch {
      // 잘못 인코딩된 비밀번호는 위에서 추가한 원래 표현을 마스킹한다.
    }
  }

  /**
   * 인증 자격 증명과 연결 주소를 공용 진단 정제 전에 제거한다.
   * @param value 오류 메시지나 호출 프레임의 원문.
   * @returns 알려진 자격 증명과 일반 인증 값 패턴을 제거한 문자열.
   */
  function redact(value: string) {
    // 전체 연결 URL을 먼저 가리고 진단에 필요한 일반 오류 문구는 남긴다.
    let safe = value.replace(/\b(?:postgres(?:ql)?|libsql|mysql|mongodb(?:\+srv)?):\/\/[^\s"'<>]+/gi, "[연결 정보 생략]");
    for (const secret of secrets) {
      // 원문과 URL 인코딩된 형태의 인증 값을 모두 제거한다.
      if (!secret) continue;
      safe = safe.split(secret).join("[인증 정보 생략]");
      const encoded = new URLSearchParams({ value: secret }).toString().slice("value=".length);
      safe = safe.split(encoded).join("[인증 정보 생략]").split(encoded.replace(/\+/g, "%20")).join("[인증 정보 생략]");
    }
    // 알려지지 않은 토큰도 필드명이나 표준 토큰 형식으로 식별할 수 있으면 제거한다.
    return safe
      .replace(/\b(?:code|state|nonce|(?:code[_ -]?)?verifier|(?:access|refresh|id|oauth)[_ -]?token|client[_ -]?secret|password|passwd|pwd|connection[_ -]?string|database[_ -]?url)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, "[인증 정보 생략]")
      .replace(/\b(?:eyJ[\w-]+(?:\.[\w-]*){2,4}|ya29\.[\w.-]+|1\/\/[\w-]+)/g, "[인증 정보 생략]");
  }

  /**
   * 공용 진단 결과에서 로그에 허용한 오류 필드와 중첩 원인만 고른다.
   * @param diagnostic 정제된 공용 오류 진단 값.
   * @returns 요청·응답과 원본 예외 속성을 제외한 구조화 로그 필드.
   */
  function errorFields(diagnostic: CollectionDiagnostic): object {
    // 전송 실패의 상위 예외에 코드가 없어도 중첩 원인에서 확인할 수 있게 한다.
    return {
      name: diagnostic.name,
      message: diagnostic.message,
      code: diagnostic.code,
      stack: diagnostic.stack,
      cause: diagnostic.cause && errorFields(diagnostic.cause),
      errors: diagnostic.errors?.map(errorFields),
    };
  }

  // JSON 한 줄로 기록해 Vercel에서 단계와 여러 줄 스택을 같은 로그로 읽을 수 있게 한다.
  console.error(label, JSON.stringify({ step, ...errorFields(describeCollectionError(error, redact)) }));
}

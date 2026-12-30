import sanitizeHtml from "sanitize-html";

/**
 * HTML 원본의 인코딩을 해석하고 iframe에 표시할 안전한 문서 구조를 만든다.
 * @param body 다운로드 시 저장한 변환 전 바이트.
 * @param charset 다운로드 응답에서 확인한 선택적 문자 인코딩.
 * @returns 표와 텍스트 구조를 포함하는 정제된 HTML 본문.
 */
export function renderAttachmentHtmlPreview(body: Uint8Array, charset?: string) {
  // 앞부분의 ASCII 메타 선언은 UTF-8과 국내 레거시 인코딩에서 동일하게 읽을 수 있다.
  const header = new TextDecoder().decode(body.subarray(0, 1024));
  // BOM을 우선하며, 이어서 HTTP와 문서가 지정한 문자 인코딩을 시도한다.
  const bom = body[0] === 0xff && body[1] === 0xfe ? "utf-16le"
    : body[0] === 0xfe && body[1] === 0xff ? "utf-16be"
      : body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? "utf-8" : undefined;
  // 문자 인코딩을 선언하지 않은 국내 첨부는 UTF-8을 먼저 검사하고 EUC-KR을 시도한다.
  const metaCharset = /<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i.exec(header)?.[1];
  // 지원되지 않는 선언이나 잘못된 바이트가 있어도 다음 후보로 미리보기를 구성한다.
  let html: string | undefined;
  for (const encoding of [bom, charset, metaCharset, "utf-8", "euc-kr"]) {
    // 인코딩 선언이 없는 후보는 건너뛴다.
    if (!encoding) continue;
    try {
      // 대체 문자로 조용히 변환하지 않도록 엄격하게 해석한다.
      html = new TextDecoder(encoding, { fatal: true }).decode(body);
      // 처음 유효한 인코딩으로 본문을 표시한다.
      break;
    } catch {
      // 브라우저에서 지원하지 않는 인코딩이나 잘못된 바이트는 다음 후보를 시도한다.
    }
  }
  // 원본은 그대로 두고 프레임에서 읽을 표·문단만 남기며 이동과 원격 요청을 만드는 속성을 제거한다.
  return sanitizeHtml(html ?? new TextDecoder().decode(body), {
    allowedTags: sanitizeHtml.defaults.allowedTags,
    allowedAttributes: { td: ["colspan", "rowspan"], th: ["colspan", "rowspan", "scope"] },
  });
}

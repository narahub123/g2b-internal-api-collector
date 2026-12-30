import sanitizeHtml from "sanitize-html";

/**
 * HTML 원본의 인코딩을 해석하고 iframe에 표시할 안전한 문서 구조를 만든다.
 * @param body 다운로드 시 저장한 변환 전 바이트.
 * @param charset 다운로드 응답에서 확인한 선택적 문자 인코딩.
 * @returns 문서 구조, 내부 스타일 및 data URL 이미지를 포함하는 격리 표시용 HTML 본문.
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
  // 프레임에서 재현할 내부 CSS와 이미지에 필요한 태그와 속성만 허용한다.
  return sanitizeHtml(html ?? new TextDecoder().decode(body), {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "style", "img"],
    // 원본 스타일은 격리 프레임에서만 사용하며 CSS 내부 네트워크 요청은 프레임의 CSP가 차단한다.
    allowVulnerableTags: true,
    allowedAttributes: {
      "*": ["id", "class", "style"],
      img: ["src", "alt", "width", "height"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan", "scope"],
    },
    // 절대 외부 주소의 이미지와 프로토콜 상대 주소를 제거한다.
    allowedSchemesByTag: { img: ["data"] },
    allowProtocolRelative: false,
    /**
     * 이미지 요소에 보관할 인라인 주소가 있는지 확인한다.
     * @param frame 정제 중인 요소와 허용된 속성.
     * @returns 내장 이미지가 아닌 이미지 요소를 제거할지 여부.
     */
    exclusiveFilter(frame) {
      // 상대 경로도 제거하고 data URL은 이미지 미디어 유형만 허용한다.
      return frame.tag === "img" && !/^data:image\/[a-z0-9.+-]+[;,]/i.test(frame.attribs.src ?? "");
    },
  });
}

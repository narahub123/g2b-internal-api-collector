import { decodeHTMLStrict } from "entities";
import sanitizeHtml from "sanitize-html";

// HTML 태그가 포함된 문자열인지 판별한다.
const htmlTag = /<\/?[a-z][\w:-]*(?:\s[^<>]*?)?\s*\/?>/i;

// HTML 엔티티로 인코딩된 태그 시작 문자(<)를 감지한다.
const escapedLessThan = /&(?:lt|#0*60|#x0*3c);/i;

// 자료실 편집기가 빨강과 파랑을 RGB 또는 16진수로 저장한 경우도 허용한다.
const bidProgramColor = /^(?:#(?:f00|00f|ff0000|0000ff)|rgb\(\s*(?:255\s*,\s*0\s*,\s*0|0\s*,\s*0\s*,\s*255)\s*\))$/i;

// 줄바꿈이나 공백 문자만 들어 있는 빈 p 요소를 찾는다.
const emptyParagraph =
  /<p(?:\s[^>]*)?>\s*(?:(?:<br\s*\/?>|&nbsp;|&#160;)\s*)*<\/p>/gi;

/**
 * 공고 본문의 안전한 HTML을 만들고 MAS 안내에서는 원본의 제한된 강조와 문단을 보존한다.
 * @param value 원본 또는 표시용 본문 문자열.
 * @param emphasis MAS 전용 보정은 true, 자료실 원본의 강조와 문단 보존은 bid-writing-program.
 * @returns 정제된 HTML 또는 일반 텍스트일 때 null.
 */
export function renderNoticeHtml(value: string, emphasis: boolean | "bid-writing-program" = false): string | null {
  // MAS 전용 문구 보정과 공통 강조 보존 조건을 구분한다.
  const masGuidance = emphasis === true;
  const keepEmphasis = emphasis !== false;
  // 인코딩된 HTML인 경우에만 엔티티를 디코딩한다.
  const html =
    htmlTag.test(value) || !escapedLessThan.test(value)
      ? value
      : decodeHTMLStrict(value);

  // HTML 태그가 없다면 일반 문자열로 간주해 HTML 렌더링을 건너뛴다.
  if (!htmlTag.test(html)) {
    return null;
  }

  // 신규 MAS의 알림 본문에서 원본이 강조하는 거래정지 문단만 파란색으로 표시한다.
  const markup = masGuidance ? html.replace(
    /<p id=["']masNtceMatr_end["']>(?=해당 세부품명에 대하여 거래정지 및 차기계약배제)/g,
    '<p style="color:blue">',
  ) : html;
  // 위험한 HTML을 정제하면서 필요한 텍스트 서식만 제한적으로 허용한다.
  const sanitized = sanitizeHtml(markup, {
    // MAS의 구형 원본과 협상성립 응답에서 사용하는 font 색상을 안전한 span 서식으로 바꾼다.
    ...(keepEmphasis ? {
      transformTags: {
        /**
         * 원본 font 태그에서 red와 blue만 강조 색상으로 전달한다.
         * @param _tagName 원본 font 태그 이름.
         * @param attributes 원본 태그의 속성.
         * @returns 허용한 색상이 있는 span 또는 색상 없는 span.
         */
        font(_tagName: string, attributes: Record<string, string>) {
          // 허용 목록에 없는 색상이나 기타 속성은 전달하지 않는다.
          const color = attributes.color?.toLowerCase();
          // 전체 필드 대신 원래 font 요소 범위에만 색상을 적용한다.
          return { tagName: "span", attribs: color && (color === "red" || color === "blue" ||
            (emphasis === "bid-writing-program" && bidProgramColor.test(color))) ? { style: `color:${color}` } : {} };
        },
      },
    } : {}),
    // 프로토콜 상대 URL(//example.com)을 허용하지 않는다.
    allowProtocolRelative: false,
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      // 모든 허용 태그에서 style 속성을 정제 규칙에 따라 사용할 수 있게 한다.
      "*": ["style"],
    },
    allowedStyles: {
      // 원본 문서의 정렬·굵기·크기·줄 높이에 필요한 CSS 값만 허용한다.
      "*": {
        // 안내 강조에 사용하는 두 색상만 허용한다.
        ...(keepEmphasis ? { color: [/^(red|blue)$/, ...(emphasis === "bid-writing-program" ? [bidProgramColor] : [])] } : {}),
        "text-align": [/^(left|right|center|justify)$/],
        "font-weight": [/^(normal|bold|[1-9]00)$/],
        "font-size": [/^\d+(\.\d+)?(px|pt|em|rem|%)$/],
        "line-height": [/^\d+(\.\d+)?(px|pt|em|rem|%)?$/],
      },
    },
  });

  // DB에 저장된 원본은 유지하고, 화면에 출력할 때만 빈 문단을 제거한다.
  // MAS에서는 원본 안내의 빈 문단과 명시적인 줄바꿈을 유지한다.
  return keepEmphasis ? sanitized : sanitized.replace(emptyParagraph, "");
}

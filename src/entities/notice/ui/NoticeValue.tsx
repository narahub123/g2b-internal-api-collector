import type { ReactNode } from "react";
import { decodeHTMLStrict } from "entities";
import { renderNoticeHtml } from "../lib/notice-html";

/**
 * 공고 필드값을 HTML 표시 정책에 따라 출력한다.
 * HTML로 처리할 수 없는 값은 엔티티를 디코딩한 일반 텍스트로 표시한다.
 * @param props 수집된 원본 필드값, 인라인 표시 여부와 선택적 보조 문구.
 * @returns HTML 또는 일반 텍스트로 표시한 필드값.
 */
export function NoticeValue({ value, inline = false, suffix, masGuidance = false }: {
  value: string;
  inline?: boolean;
  suffix?: ReactNode;
  // MAS 안내 서식의 강조 색상과 문단을 보존하는 경우에만 설정한다.
  masGuidance?: boolean;
}) {
  const Container = inline ? "span" : "div";
  // MAS 안내에만 원본 강조와 문단 보존을 적용한다.
  const html = renderNoticeHtml(value, masGuidance);
  // 원본 MAS HTML은 태그로 줄바꿈하고, 태그 사이 개행에 별도의 문단 간격을 더하지 않는다.
  const spacing = masGuidance && html !== null ? "whitespace-normal" : "whitespace-pre-wrap [&_p+p]:mt-2";
  // 공통 링크와 목록 서식에 해당 필드의 줄바꿈 규칙을 적용한다.
  const className = `wrap-anywhere overflow-x-auto [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 ${spacing}`;
  // 일반 텍스트는 기존 표시 영역 안에서 보조 문구를 이어 표시한다.
  if (html === null) return <Container className={className}>{decodeHTMLStrict(value)}{suffix}</Container>;
  // HTML 본문과 보조 문구는 기존 서식을 공유하되 HTML 정제 결과에 문구를 합치지 않는다.
  if (suffix) return (
    <Container className={className}>
      <Container className="contents" dangerouslySetInnerHTML={{ __html: html }} />
      {suffix}
    </Container>
  );
  // 보조 문구가 없는 HTML은 기존 마크업으로 표시한다.
  return <Container className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

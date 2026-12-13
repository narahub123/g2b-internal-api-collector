import type { ReactNode } from "react";
import { decodeHTMLStrict } from "entities";
import { renderNoticeHtml } from "../lib/notice-html";

/**
 * 공고 필드값을 HTML 표시 정책에 따라 출력한다.
 * HTML로 처리할 수 없는 값은 엔티티를 디코딩한 일반 텍스트로 표시한다.
 * @param props 수집된 원본 필드값, 인라인 표시 여부와 선택적 보조 문구.
 * @returns HTML 또는 일반 텍스트로 표시한 필드값.
 */
export function NoticeValue({ value, inline = false, suffix }: {
  value: string;
  inline?: boolean;
  suffix?: ReactNode;
}) {
  const Container = inline ? "span" : "div";
  const html = renderNoticeHtml(value);
  const className =
    "wrap-anywhere overflow-x-auto whitespace-pre-wrap [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_p+p]:mt-2 [&_ul]:list-disc [&_ul]:pl-5";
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

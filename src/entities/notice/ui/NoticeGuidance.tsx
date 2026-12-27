import type { NoticeGuidanceLine } from "../model/notice-inline-display";

/**
 * 공고 안내 문구의 문단과 부분별 서식을 표시한다.
 * @param props 문단별 안내 문구와 서식 정보.
 * @returns 지정된 서식을 적용한 공고 안내 문구.
 */
export function NoticeGuidance({ lines }: { lines: NoticeGuidanceLine[] }) {
  return (
    <div className="grid gap-2">
      {lines.map((line, lineIndex) => (
        <p key={lineIndex} className="wrap-anywhere whitespace-pre-wrap">
          {line.map(({ text, color, bold, underline }, textIndex) => (
            <span
              key={textIndex}
              className={[
                color === "blue"
                  ? "text-blue-600 dark:text-blue-400"
                  : color === "red"
                    ? "text-destructive"
                    : undefined,
                bold ? "font-bold" : undefined,
                underline ? "underline" : undefined,
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {text}
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

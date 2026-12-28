import type { ReactNode } from "react";
import { decodeHTMLStrict } from "entities";
import { AttachmentLink } from "@/shared/ui/g2b/AttachmentLink";
import { BaseAmountButton } from "./BaseAmountDisclosure";
import { NoticeValue } from "./NoticeValue";

/** 공고 표의 가로 정렬 방향이다. */
export type NoticeTableAlign = "left" | "center" | "right";

/** 데이터 열의 헤더와 본문에 적용할 정렬 정보를 담는다. */
export type NoticeTableColumnAlignment = {
  /** 헤더의 가로 정렬 방향이다. 미지정 시 가운데 정렬한다. */
  header?: NoticeTableAlign;
  /** 본문의 가로 정렬 방향이다. 미지정 시 기존 셀 정렬 설정을 따른다. */
  body?: NoticeTableAlign;
};

// 정렬 방향에 대응하는 Tailwind CSS 클래스를 정의한다.
const alignmentClasses: Record<NoticeTableAlign, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

// 공고 목록 표에 출력할 셀의 표시값과 선택적 렌더링 정보를 담는다.
type NoticeTableCell = {
  /** 기존 형식이 적용된 셀의 표시값이다. */
  value?: string;
  /** 표시값으로 이동할 다운로드 또는 상세 주소다. */
  href?: string;
  /** 순번을 제외한 데이터 열의 병합 범위다. */
  colSpan?: number;
  /** 첫 셀의 세로 병합 길이. 앞 행에 포함되는 셀은 0으로 표시한다. */
  rowSpan?: number;
  /** 금액이나 비율처럼 오른쪽에 정렬하는 표시값인지 나타낸다. */
  alignRight?: boolean;
  /** 별도 서식이 필요한 셀에 사용할 화면 내용이다. */
  content?: ReactNode;
};

/**
 * 공고 목록 표의 최종 행에 연속 순번을 붙이고 기존 셀 내용과 이동 링크를 출력한다.
 * 헤더와 본문은 기본적으로 가운데 정렬하며 데이터 열별 정렬을 지정할 수 있다.
 * @param props 접근성 이름으로 사용할 제목, 데이터 열 제목, 표시 순서가 확정된 행 및 열별 정렬 정보.
 * @returns 데이터 표. 행이 없으면 표를 렌더링하지 않는다.
 */
export function NoticeTable({ title, columns, rows, columnAlignments }: {
  title: string;
  columns: readonly string[];
  rows: readonly (readonly NoticeTableCell[])[];
  /** 순번을 제외한 데이터 열의 순서에 대응하는 정렬 정보다. */
  columnAlignments?: readonly NoticeTableColumnAlignment[];
}) {
  // 빈 목록은 헤더나 별도 메시지 없이 숨긴다.
  if (!rows.length) return null;
  // 순번 열과 원래 데이터 열을 같은 행에 배치한다.
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-center text-sm" aria-label={decodeHTMLStrict(title)}>
        <thead className="bg-secondary">
          {title === "평가대상 주력분야" ? (() => {
            const industryColumns = columns.filter((column) =>
              ["구분", "전문업종", "당해업종-상호시장허용업종"].includes(column)
            );
            const focusColumns = columns.filter((column) =>
              !industryColumns.includes(column)
            );

            return (
              <>
                <tr>
                  <th scope="col" rowSpan={2} className="px-3 py-2 whitespace-nowrap">No</th>
                  {industryColumns.length > 0 && (
                    <th scope="colgroup" colSpan={industryColumns.length} className="px-3 py-2 whitespace-nowrap text-center">
                      평가대상 업종
                    </th>
                  )}
                  {focusColumns.length > 0 && (
                    <th scope="colgroup" colSpan={focusColumns.length} className="px-3 py-2 whitespace-nowrap text-center">
                      평가대상 주력분야
                    </th>
                  )}
                </tr>
                <tr>
                  {columns.map((column, index) => (
                    <th key={column} scope="col" className={`px-3 py-2 whitespace-nowrap ${alignmentClasses[columnAlignments?.[index]?.header ?? "center"]}`}>
                      {decodeHTMLStrict(column)}
                    </th>
                  ))}
                </tr>
              </>
            );
          })() : (
            <tr>
              <th scope="col" className="px-3 py-2 whitespace-nowrap">No</th>
              {/* 모델의 열 순서를 유지해 각 데이터 셀과 헤더를 대응시킨다. */}
              {columns.map((column, index) => {
                const mergeSubTrade = title === "부공종" && columns.includes("부공종코드") && columns.includes("부공종");
                if (mergeSubTrade && column === "부공종") return null;
                return (
                  <th
                    key={column}
                    scope={mergeSubTrade && column === "부공종코드" ? "colgroup" : "col"}
                    colSpan={mergeSubTrade && column === "부공종코드" ? 2 : undefined}
                    className={`px-3 py-2 whitespace-nowrap ${ mergeSubTrade && column === "부공종코드" ? "text-center" : alignmentClasses[columnAlignments?.[index]?.header ?? "center"] }`}
                  >
                    {mergeSubTrade && column === "부공종코드" ? "부공종" : decodeHTMLStrict(column)}
                  </th>
                );
              })}
            </tr>
          )}
        </thead>
        <tbody>
          {/* 최종 표시 순서대로 각 표의 순번을 1부터 부여한다. */}
          {rows.map((row, index) => (
            <tr key={index} className="border-t align-middle">
              <td className="min-w-20 px-3 py-2">{index + 1}</td>
              {/* 앞 행에 병합된 셀은 생략하고 열별 정렬, 기존 오른쪽 정렬, 기본 가운데 정렬 순으로 적용한다. */}
              {row.map(({ value, href, colSpan, rowSpan, alignRight, content }, column) => rowSpan === 0 ? null : (
                <td
                  key={columns[column]}
                  colSpan={colSpan}
                  rowSpan={rowSpan}
                  className={`min-w-20 px-3 py-2 ${ alignmentClasses[ columnAlignments?.[column]?.body ?? (alignRight ? "right" : "center") ] }`}
                >
                  {content ?? (
                    title === "기초금액공개" && columns[column] === "상세보기" && value === "기초금액조회" ? (
                      <BaseAmountButton />
                    ) : value === undefined ? null : href ? (
                      <AttachmentLink href={href} className="wrap-anywhere text-primary underline underline-offset-2">
                        {decodeHTMLStrict(value)}
                      </AttachmentLink>
                    ) : (
                      <NoticeValue value={value} />
                    )
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

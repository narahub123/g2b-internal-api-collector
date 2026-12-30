import type { ReactNode } from "react";
import { decodeHTMLStrict } from "entities";
import { AttachmentLink } from "@/shared/ui/g2b/AttachmentLink";
import { BaseAmountButton } from "./BaseAmountDisclosure";
import { NoticeValue } from "./NoticeValue";
// 호출부가 지정하는 두 행 구조의 셀 병합 계약이다.
import type { NoticeTableLayout } from "../model/notice-table-layout";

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
 * 두 행 구조를 지정하면 헤더와 각 품목에 같은 병합을 적용하고 순번은 두 행에 걸쳐 한 번만 표시한다.
 * @param props 표 제목, 논리 열과 행 데이터, 열별 정렬과 선택적 두 행 구조.
 * @returns 데이터 표. 행이 없으면 표를 렌더링하지 않는다.
 */
export function NoticeTable({ title, columns, rows, columnAlignments, layout }: {
  /** 표를 식별하는 접근성 이름이다. */
  title: string;
  /** 표시 순서대로 정리한 데이터 열 제목이다. */
  columns: readonly string[];
  /** 품목 또는 업무 데이터 한 건마다 유지하는 논리 행이다. */
  rows: readonly (readonly NoticeTableCell[])[];
  /** 순번을 제외한 데이터 열의 순서에 대응하는 정렬 정보다. */
  columnAlignments?: readonly NoticeTableColumnAlignment[];
  /** 헤더와 품목을 각각 두 행으로 표시할 때 적용하는 셀 병합 정보다. */
  layout?: NoticeTableLayout;
}) {
  // 빈 목록은 헤더나 별도 메시지 없이 숨긴다.
  if (!rows.length) return null;
  // 두 행 구조에서는 둘째 행의 시작 위치를 첫 행의 논리 열 개수로 계산한다.
  const secondRowStart = layout?.firstRow.length;
  // 두 행 구조에서는 품목 행과 헤더에 같은 분할 위치를 사용한다.
  const rowStarts = secondRowStart === undefined ? [0] : [0, secondRowStart];
  // 기존 표와 두 행 표가 같은 외곽 테두리와 가로 스크롤을 사용한다.
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-center text-sm" aria-label={decodeHTMLStrict(title)}>
        <thead className="bg-secondary">
          {layout ? (
            // 명시적인 두 행 구조에는 순번과 원본 위치에 맞춘 열 제목을 표시한다.
            rowStarts.map((start, rowIndex) => (
              <tr key={start}>
                {/* 순번 머리글을 두 행에 걸쳐 한 번만 표시한다. */}
                {rowIndex === 0 && <th scope="col" rowSpan={2} className="px-3 py-2 whitespace-nowrap">No</th>}
                {/* 원래 열 위치로 정렬과 병합을 찾아 해당 행의 헤더에 적용한다. */}
                {columns.slice(start, rowStarts[rowIndex + 1]).map((column, index) => {
                  // 둘째 행에는 첫 행의 병합 설정이 적용되지 않는다.
                  const columnIndex = start + index;
                  const span = layout.firstRow[columnIndex];
                  // 원본에서 가로로 병합하는 열의 제목은 병합된 범위에 걸쳐 표시한다.
                  return (
                    <th
                      key={column}
                      scope={span?.colSpan ? "colgroup" : "col"}
                      colSpan={span?.colSpan}
                      rowSpan={span?.rowSpan}
                      className={`px-3 py-2 whitespace-nowrap ${alignmentClasses[columnAlignments?.[columnIndex]?.header ?? "center"]}`}
                    >
                      {decodeHTMLStrict(column)}
                    </th>
                  );
                })}
              </tr>
            ))
          ) : title === "평가대상 주력분야" ? (() => {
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
          {/* 한 품목의 논리 행을 구조 설정에 따라 한 행 또는 두 행으로 표시한다. */}
          {rows.flatMap((row, index) => rowStarts.map((start, rowIndex) => (
            <tr key={`${index}-${start}`} className="border-t align-middle">
              {/* 품목 순번은 첫 행에서 부여하며 두 행 표에서는 같은 순번 셀을 공유한다. */}
              {rowIndex === 0 && <td rowSpan={layout ? 2 : undefined} className="min-w-20 px-3 py-2">{index + 1}</td>}
              {/* 앞 행에 병합된 셀은 생략하고 열별 정렬, 기존 오른쪽 정렬, 기본 가운데 정렬 순으로 적용한다. */}
              {row.slice(start, rowStarts[rowIndex + 1]).map(({ value, href, colSpan, rowSpan, alignRight, content }, offset) => {
                // 앞 행에서 이미 표시한 셀은 기존 병합 규칙에 따라 건너뛴다.
                if (rowSpan === 0) return null;
                // 분할 전 열 위치로 제목과 정렬을 찾고 명시적인 두 행 병합을 우선한다.
                const column = start + offset;
                const span = layout?.firstRow[column];
                // 각 셀은 기존 링크·내용 처리와 지정된 병합을 함께 적용한다.
                return (
                  <td
                    key={columns[column]}
                    colSpan={span?.colSpan ?? colSpan}
                    rowSpan={span?.rowSpan ?? rowSpan}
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
                );
              })}
            </tr>
          )))}
        </tbody>
      </table>
    </div>
  );
}

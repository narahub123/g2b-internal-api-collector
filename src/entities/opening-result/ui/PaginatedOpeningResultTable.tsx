"use client";

import Link from "next/link";
import { useState } from "react";
import { ListView } from "@/shared/ui/list-controls/ListView";
import type { DisplayTable } from "../model/opening-result-display";
import { ResultTable } from "./ResultTable";

// 원본 공개 기본 목록과 같은 크기로 브라우저에서 표시한다.
const pageSize = 10;

/**
 * 최초 상세에서 받은 개찰결과를 화면 상태로만 페이지 이동한다.
 * @param props.table 공개 표시값으로만 구성한 전체 행과 열.
 * @param props.totalCount 개찰결과 전체 건수.
 * @param props.statusLinks 진행상태 열에 연결할 수집된 상세 주소. 전체 행 순서와 일치한다.
 * @returns 전체 건수와 현재 페이지의 행을 표시하는 공통 목록.
 */
export function PaginatedOpeningResultTable({ table, totalCount, statusLinks }: {
  // 현재 분류에서 이미 조회한 결과다.
  table: DisplayTable;
  // 원본이 보고한 전체 개찰결과 건수다.
  totalCount: number;
  // 분류 목록의 진행 상태 열에서만 기존 상세로 연결한다.
  statusLinks?: readonly (string | undefined)[];
}) {
  // URL 이동 없이 선택한 페이지를 이 표 안에 보관한다.
  const [selected, setSelected] = useState(1);
  // 재수집으로 행이 줄면 현재 선택을 표시 가능한 범위로 제한한다.
  const totalPages = Math.max(1, Math.ceil(table.rows.length / pageSize));
  const page = Math.min(selected, totalPages);
  const start = (page - 1) * pageSize;
  // 서버 요청 없이 메모리에 있는 현재 페이지의 행만 표에 전달한다.
  return (
    <ListView pagination={{ page, totalPages, onPageChange: setSelected }}>
      {/* 일부 목록을 갱신하기 전에도 건수는 원본 전체 건수 하나만 표시한다. */}
      <p className="mb-2 text-sm">{`전체 ${totalCount.toLocaleString("ko-KR")}건`}</p>
      {/* 기존 표 컴포넌트가 열 렌더링과 빈 결과를 처리한다. */}
      <ResultTable table={{ ...table, rows: table.rows.slice(start, start + pageSize) }}
        renderCell={statusLinks && (
          /**
           * 현재 페이지의 진행상태 셀에 저장된 상세 링크를 붙인다.
           * @param key 현재 표의 열 이름.
           * @param index 현재 페이지에서의 행 인덱스.
           * @returns 상세 링크 또는 표의 기본 표시를 사용하기 위한 undefined.
           */
          function renderStatusLink(key, index) {
            // 현재 페이지의 행 번호를 전체 목록의 인덱스로 변환한다.
            const href = statusLinks[start + index];
            // 저장된 개찰 상세가 있고 진행상태 열일 때만 이동 링크를 표시한다.
            return href && key === "bidPgstCd" ? (
              <Link href={href} className="underline underline-offset-4">
                {String(table.rows[start + index].bidPgstCd ?? "")}
              </Link>
            ) : undefined;
          }
        )}
      />
    </ListView>
  );
}

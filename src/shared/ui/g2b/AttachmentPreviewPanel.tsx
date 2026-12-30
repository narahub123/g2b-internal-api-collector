"use client";

import { businessFetch } from "@/features/service-auth/business-client";
import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AttachmentPreview } from "@/shared/model/g2b/attachment-extraction";
import type { DocumentUnit } from "@/shared/model/g2b/attachment-document";
import { AttachmentDocumentBlocks } from "./AttachmentDocumentBlocks";
import { Button } from "@/shared/ui/button";
import { ListView } from "@/shared/ui/list-controls/ListView";

type Preview = AttachmentPreview & { filename: string; rowKey: string };
/** 미리보기 API가 반환하는 단위 응답이다. */
type UnitResponse = {
  // 요청한 단위의 1부터 시작하는 번호다.
  pageNumber: number;
  // 단위의 위치, 경고, 본문 블록을 표시하는 데 사용한다.
  document: DocumentUnit;
};
const locationLabels = { page: "페이지", section: "구역", sheet: "시트", slide: "슬라이드" };

const PreviewContext = createContext<{
  panelId: string;
  activeRow?: string;
  open: (file: Preview) => void;
  close: () => void;
} | null>(null);

/** 테이블의 선택 상태를 관리하고 선택한 파일의 미리보기를 바로 아래에 표시한다. */
export function AttachmentPreviewPanel({ children }: { children: ReactNode }) {
  const panelId = useId();
  const [selection, setSelection] = useState<{ file: Preview; page: number }>();

  // 목록과 미리보기 영역에서 동일한 닫기 동작을 사용한다.
  const close = () => setSelection(undefined);

  return (
    <PreviewContext.Provider value={{
      panelId,
      activeRow: selection?.file.rowKey,
      open: (file) => setSelection({ file, page: 1 }),
      close,
    }}>
      <div className="grid min-w-0 gap-3">
        {children}
        {/* HTML은 문서 단위 조회와 페이지 이동 없이 격리된 원본 미리보기를 표시한다. */}
        {selection?.file.format === "html" ? (
          <HtmlAttachmentPreview
            id={panelId}
            file={selection.file}
            onClose={close}
          />
        ) : selection && (
          <TextUnitPreview
            key={selection.file.rowKey}
            id={panelId}
            file={selection.file}
            page={selection.page}
            onPageChange={(page) => setSelection((current) =>
              current === selection ? { file: selection.file, page } : current
            )}
            onClose={close}
          />
        )}
      </div>
    </PreviewContext.Provider>
  );
}

/**
 * 해당 행의 파일 미리보기를 열거나 닫는다.
 * @param props 파일명과 결과 ID, 접근 서명 및 선택 행을 담은 입력.
 * @returns 패널이 있을 때 파일 미리보기 버튼, 없으면 null.
 */
export function AttachmentPreviewButton({ file }: { file: Preview }) {
  const panel = useContext(PreviewContext);
  if (!panel) return null;

  // 현재 선택된 행의 미리보기 상태를 확인한다.
  const expanded = panel.activeRow === file.rowKey;

  // 미리보기 상태에 따라 버튼 이름을 변경한다.
  const label = expanded ? "닫기" : "보기";

  const ariaLabel = file.format === "html"
    ? label
    : `추출 내용 ${label}`;

  // 선택된 행은 닫고, 선택되지 않은 행은 미리보기를 연다.
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-expanded={expanded}
      aria-controls={expanded ? panel.panelId : undefined}
      aria-label={`${file.filename} ${ariaLabel}`}
      onClick={() => expanded ? panel.close() : panel.open(file)}
    >
      {label}
    </Button>
  );
}

/**
 * 선택한 HTML을 내부 CSS와 내장 이미지가 허용되는 격리 프레임에서 보여준다.
 * @param props 결과 서명, 패널 ID 및 닫기 동작.
 * @returns 로딩·오류·빈 결과 또는 격리된 HTML 미리보기 패널.
 */
function HtmlAttachmentPreview({ id, file, onClose }: { id: string; file: Preview; onClose: () => void }) {
  // HTML 본문은 행을 열 때만 조회하며 프레임을 닫으면 진행 중인 요청을 취소할 수 있다.
  const query = useQuery({
    queryKey: ["attachment-result-html", file.resultId, file.signature],
    retry: false,
    /**
     * 결과 서명을 첨부해 관리자 미리보기 응답을 조회한다.
     * @param context 선택을 바꾸거나 닫을 때 사용할 요청 취소 신호.
     * @returns 표시용으로 정제된 HTML 본문.
     * @throws 접근 권한 또는 조회 실패와 요청 취소를 전달한다.
     */
    async queryFn({ signal }): Promise<{ html: string }> {
      // 기존 업무 인증 클라이언트로 클릭한 결과의 원본 미리보기를 읽는다.
      const response = await businessFetch(`/api/g2b/attachment-results/${file.resultId}/html`, {
        headers: { "X-Attachment-Pdf-Signature": file.signature },
        signal,
      });
      // 조회 실패는 오류 화면으로 넘겨 사용자가 다시 시도할 수 있게 한다.
      if (!response.ok) throw new Error("HTML 미리보기를 조회하지 못했습니다.");
      // HTML을 부모 문서에 삽입하지 않고 표시용 데이터로 받는다.
      return response.json();
    },
  });
  // 조회 중, 실패, 본문이 없는 경우와 본문이 있는 경우를 패널 안에서 구분한다.
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="grid min-w-0 gap-3 rounded-md border p-3">
      {/* 선택한 파일을 식별하고 목록 아래의 미리보기를 닫을 수 있게 한다. */}
      <div className="flex items-center justify-between gap-2">
        <h4 id={`${id}-title`} className="min-w-0 wrap-anywhere font-medium">{file.filename}</h4>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>닫기</Button>
      </div>
      {query.isPending ? <p role="status">HTML 미리보기를 불러오는 중입니다.</p>
        : query.isError ? (
          // 재조회 중에는 같은 요청을 다시 제출하지 않는다.
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert">HTML 미리보기를 조회하지 못했습니다.</p>
            <Button type="button" size="sm" variant="outline" disabled={query.isFetching}
              onClick={() => void query.refetch()}>다시 시도</Button>
          </div>
        ) : query.data.html.trim() ? (
          // 격리된 출처에서 내부 스타일과 data 이미지만 허용하고 스크립트 및 외부 로드는 차단한다.
          <iframe title={`${file.filename} HTML 미리보기`} sandbox="" referrerPolicy="no-referrer"
            className="h-96 w-full rounded-md border bg-white"
            srcDoc={`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"></head><body>${query.data.html}</body></html>`} />
        ) : <p>표시할 HTML 내용이 없습니다.</p>}
    </section>
  );
}

/** 현재 페이지를 처음 열 때만 조회하고 성공한 본문은 탭의 메모리에서 재사용한다. */
function TextUnitPreview({ id, file, page, onPageChange, onClose }: {
  id: string;
  file: Preview;
  page: number;
  onPageChange: (page: number) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [pendingPage, setPendingPage] = useState<number>();
  const [failedPage, setFailedPage] = useState<number>();

  // 현재 페이지 조회와 다음 페이지 사전 조회에서 동일한 설정을 사용한다.
  const getQueryOptions = (targetPage: number) => ({
    queryKey: ["attachment-result-unit", file.resultId, targetPage],
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false as const,
    queryFn: async (): Promise<UnitResponse> => {
      const response = await businessFetch(
        `/api/g2b/attachment-results/${file.resultId}/pages/${targetPage}`,
        {
          headers: { "X-Attachment-Pdf-Signature": file.signature },
        }
      );

      if (!response.ok) throw new Error("추출 내용을 조회하지 못했습니다.");
      return response.json();
    },
  });

  const query = useQuery(getQueryOptions(page));

  // 다음 페이지 조회가 완료된 이후에만 표시 페이지를 변경한다.
  const changePage = async (targetPage: number) => {
    if (targetPage === page || pendingPage !== undefined) return;

    setPendingPage(targetPage);
    setFailedPage(undefined);

    try {
      await queryClient.fetchQuery(getQueryOptions(targetPage));
      onPageChange(targetPage);
    } catch {
      setFailedPage(targetPage);
    } finally {
      setPendingPage(undefined);
    }
  };

  return (
    <section id={id} aria-labelledby={`${id}-title`} className="grid min-w-0 gap-3 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 id={`${id}-title`} className="min-w-0 wrap-anywhere font-medium">{file.filename}</h4>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>닫기</Button>
      </div>
      <ListView pagination={{ page, totalPages: file.unitCount, onPageChange: changePage, }}>
        <p className="mb-2 text-sm text-muted-foreground" aria-live="polite"> {page} / {file.unitCount} {file.format === "pdf" ? "페이지" : "단위"} </p>
        {pendingPage !== undefined && ( <p role="status" className="text-sm text-muted-foreground">다음 내용을 불러오는 중입니다.</p>)}
        {failedPage !== undefined && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert">다음 내용을 조회하지 못했습니다.</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void changePage(failedPage)}
            >
              다시 시도
            </Button>
          </div>
        )}
        {query.isPending ? <p role="status">추출 내용을 불러오는 중입니다.</p>
          : query.isError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert">추출 내용을 조회하지 못했습니다.</p>
              <Button type="button" size="sm" variant="outline" disabled={query.isFetching}
                onClick={() => void query.refetch()}>다시 시도</Button>
            </div>
          ) : (
            // 조회가 성공하면 단위의 구조화 본문과 위치·경고를 표시한다.
            <div className={`grid min-w-0 gap-2 transition-opacity ${pendingPage !== undefined ? "opacity-50" : "opacity-100"}`}>
              {query.data.document.location && <p className="text-sm text-muted-foreground">
                {locationLabels[query.data.document.location.kind]} {query.data.document.location.number}
              </p>}
              {query.data.document.warnings?.map((warning, index) => (
                <p key={index} className="wrap-anywhere text-sm">
                  {warning.page ? `${warning.page}쪽 · ` : ""}{warning.message}
                </p>
              ))}
              {query.data.document.blocks.length > 0
                ? <AttachmentDocumentBlocks blocks={query.data.document.blocks} />
                : <p>추출된 내용이 없습니다.</p>}
            </div>
          )}
      </ListView>
    </section>
  );
}

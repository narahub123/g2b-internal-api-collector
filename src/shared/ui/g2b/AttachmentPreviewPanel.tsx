"use client";

import { businessFetch } from "@/features/service-auth/business-client";
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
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

const PreviewContext = createContext<{
  panelId: string;
  activeRow?: string;
  // 접는 동안 선택된 행에서 닫기 요청을 다시 받지 않는다.
  closing: boolean;
  open: (file: Preview) => void;
  close: () => void;
} | null>(null);

/**
 * 목록 아래에 선택한 미리보기를 표시하고, 파일 선택 후 상단으로 이동한다.
 * 닫을 때는 표시 영역을 접고, 접기가 끝나기 전에 다른 파일을 선택하면 새 미리보기를 표시한다.
 * @param props.children 미리보기 버튼을 포함하는 첨부파일 목록.
 * @returns 목록과 선택한 파일의 공통 미리보기 영역.
 */
export function AttachmentPreviewPanel({ children }: { children: ReactNode }) {
  // 첨부파일 행의 버튼과 패널을 연결하는 ID다.
  const panelId = useId();
  // 파일을 새로 선택하면 첫 페이지부터 표시하고, 페이지 이동 시 파일은 유지한다.
  const [selection, setSelection] = useState<{ file: Preview; page: number }>();
  // 접는 동안 버튼과 본문에서 추가 조작을 받지 않는다.
  const [closing, setClosing] = useState(false);
  // 파일 형식과 관계없이 같은 요소의 높이를 줄여 미리보기를 접는다.
  const previewRef = useRef<HTMLDivElement>(null);
  // 연속 닫기를 차단하고 다른 파일을 선택하면 기존 애니메이션을 취소한다.
  const closeAnimation = useRef<Animation | null>(null);
  // 페이지 이동과 파일 선택을 구분하여 파일이 바뀔 때만 렌더링 직후 스크롤한다.
  const selectedFile = selection?.file;

  /**
   * 목록과 패널 사이 여백을 제외한 미리보기 상단을 화면 상단에 맞춘다.
   */
  function scrollToPreview() {
    // 접는 동안에는 스크롤 요청을 받지 않으며 내부 본문의 스크롤 위치는 건드리지 않는다.
    if (closeAnimation.current) return;
    // 실제 미리보기의 상단을 기준으로 문서를 부드럽게 이동한다.
    previewRef.current?.firstElementChild?.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
  }

  /**
   * 새로 선택한 미리보기가 DOM에 배치된 직후 화면을 이동한다.
   */
  useLayoutEffect(() => {
    // 닫힌 상태에서는 이동할 대상이 없다.
    if (selectedFile) scrollToPreview();
  }, [selectedFile]);

  /**
   * 기존 접기를 중단하고 요청한 파일의 첫 페이지를 표시한다.
   * @param file 첨부파일 행에서 선택한 미리보기 정보.
   */
  function open(file: Preview) {
    // 취소된 애니메이션의 완료 이벤트는 새 선택을 제거할 수 없다.
    closeAnimation.current?.cancel();
    closeAnimation.current = null;
    // 접기 상태를 해제하고 새 파일의 첫 페이지를 선택한다.
    setClosing(false);
    setSelection({ file, page: 1 });
  }

  /**
   * 목록과 미리보기의 닫기 버튼에 공통으로 적용한다.
   * 표시 높이를 여백과 함께 줄인 뒤 선택을 해제하며, 접는 중에는 추가 닫기를 무시한다.
   */
  function close() {
    // 높이를 측정할 대상이 없거나 이미 닫는 중이면 작업을 시작하지 않는다.
    const preview = previewRef.current;
    if (!preview || closeAnimation.current) return;

    // 현재 높이에서 시작하고, 제거가 반영될 때까지 마지막 높이 0을 유지한다.
    const animation = preview.animate(
      [{ height: `${preview.getBoundingClientRect().height}px` }, { height: "0px" }],
      { duration: 240, easing: "ease-in-out", fill: "forwards" },
    );
    // React가 다시 그리기 전의 연속 클릭도 차단한다.
    closeAnimation.current = animation;
    setClosing(true);

    /**
     * 아직 같은 접기 작업이 유효할 때만 표시 영역을 제거한다.
     */
    animation.onfinish = () => {
      // 파일 전환으로 취소된 작업이면 현재 선택을 보존한다.
      if (closeAnimation.current !== animation) return;
      // 높이가 0인 상태에서 표시 영역을 제거하고 다음 열기를 준비한다.
      closeAnimation.current = null;
      setSelection(undefined);
      setClosing(false);
    };
  }

  /**
   * 미리보기 표면을 클릭하면 상단으로 이동한다.
   * @param event 패널 표면 또는 내부 컨트롤에서 전달된 클릭 이벤트.
   */
  function handlePreviewClick(event: MouseEvent<HTMLDivElement>) {
    // 버튼은 자체 동작에서 이동 여부를 결정하고 iframe 내부 클릭은 부모 문서로 전달되지 않는다.
    if (event.target instanceof Element && event.target.closest("button, iframe")) return;
    // 패널 표면을 클릭한 경우에만 공통 이동을 실행한다.
    scrollToPreview();
  }

  // 형식별 조회와 화면 구성은 유지하고 공통 스크롤과 접기를 바깥에서 적용한다.
  return (
    <PreviewContext.Provider value={{
      panelId,
      activeRow: selection?.file.rowKey,
      closing,
      open,
      close,
    }}>
      <div className="grid min-w-0">
        {children}
        {/* 여백을 패널과 함께 접고, 접는 동안 내부 요소의 클릭과 초점 이동을 막는다. */}
        {selection && (
          <div
            ref={previewRef}
            className={`grid min-h-0 min-w-0 [&>section]:mt-3 ${closing ? "overflow-clip" : "cursor-pointer"}`}
            inert={closing}
            onClick={handlePreviewClick}
          >
            {/* HTML은 문서 단위 조회와 페이지 이동 없이 격리된 원본 미리보기를 표시한다. */}
            {selection.file.format === "html" ? (
              <HtmlAttachmentPreview
                id={panelId}
                file={selection.file}
                onClose={close}
                onScroll={scrollToPreview}
              />
            ) : (
              <TextUnitPreview
                key={selection.file.rowKey}
                id={panelId}
                file={selection.file}
                page={selection.page}
                onPageChange={(page) => setSelection((current) =>
                  // 조회 도중 다른 파일을 선택했으면 새로 열린 파일의 페이지를 유지한다.
                  current === selection ? { file: selection.file, page } : current
                )}
                onClose={close}
                onScroll={scrollToPreview}
              />
            )}
          </div>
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
      disabled={expanded && panel.closing}
      onClick={() => expanded ? panel.close() : panel.open(file)}
    >
      {label}
    </Button>
  );
}

/**
 * 선택한 HTML을 내부 CSS와 내장 이미지가 허용되는 격리 프레임에서 보여준다.
 * @param props 결과 서명, 패널 ID, 닫기 및 화면 이동 동작.
 * @returns 로딩·오류·빈 결과 또는 격리된 HTML 미리보기 패널.
 */
function HtmlAttachmentPreview({ id, file, onClose, onScroll }: { id: string; file: Preview; onClose: () => void; onScroll: () => void }) {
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
    <section id={id} aria-labelledby={`${id}-title`} className="grid h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-3 rounded-md border p-3">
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
              onClick={() => {
                // 패널 상단으로 이동을 시작하고 같은 클릭에서 HTML 본문을 다시 조회한다.
                onScroll();
                void query.refetch();
              }}>다시 시도</Button>
          </div>
        ) : query.data.html.trim() ? (
          // 격리된 출처에서 내부 스타일과 data 이미지만 허용하고 스크립트 및 외부 로드는 차단한다.
          <iframe title={`${file.filename} HTML 미리보기`} sandbox="" referrerPolicy="no-referrer"
            className="h-full min-h-0 w-full cursor-auto rounded-md border bg-white"
            srcDoc={`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"></head><body>${query.data.html}</body></html>`} />
        ) : <p>표시할 HTML 내용이 없습니다.</p>}
    </section>
  );
}

/**
 * 현재 페이지를 조회하고 성공한 본문을 탭의 메모리에서 재사용한다.
 * 페이지 이동과 재시도는 패널 상단으로 이동하며, 다음 페이지가 준비되면 본문을 교체한다.
 * @param props 패널 ID, 파일과 표시 페이지, 페이지 적용·닫기·화면 이동 동작.
 * @returns 문서 본문, 조회 상태 및 페이지 이동을 표시하는 패널.
 */
function TextUnitPreview({ id, file, page, onPageChange, onClose, onScroll }: {
  id: string;
  file: Preview;
  page: number;
  onPageChange: (page: number) => void;
  onClose: () => void;
  onScroll: () => void;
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

  /**
   * 패널 상단으로 이동하면서 다음 페이지를 조회한다.
   * 조회 성공 시에만 표시 페이지를 바꾸고 실패하면 기존 본문과 재시도 대상을 유지한다.
   * @param targetPage 페이지 버튼 또는 재시도에서 선택한 1부터 시작하는 페이지 번호.
   * @returns 조회와 상태 정리가 끝나거나 추가 조회가 필요 없을 때 완료되는 Promise.
   */
  const changePage = async (targetPage: number) => {
    // 화면 이동을 시작하고 현재 페이지 또는 이미 처리 중인 요청이면 조회는 생략한다.
    onScroll();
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
    <section id={id} aria-labelledby={`${id}-title`} className="grid h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-3 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 id={`${id}-title`} className="min-w-0 wrap-anywhere font-medium">{file.filename}</h4>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>닫기</Button>
      </div>
      <ListView fillHeight scrollResetKey={page} pagination={{ page, totalPages: file.unitCount, onPageChange: changePage, }}>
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
                onClick={() => {
                  // 패널 상단으로 이동을 시작하고 같은 클릭에서 현재 페이지를 다시 조회한다.
                  onScroll();
                  void query.refetch();
                }}>다시 시도</Button>
            </div>
          ) : (
            // 조회가 성공하면 단위의 구조화 본문과 경고를 표시한다.
            <div className={`grid min-w-0 gap-2 transition-opacity ${pendingPage !== undefined ? "opacity-50" : "opacity-100"}`}>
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

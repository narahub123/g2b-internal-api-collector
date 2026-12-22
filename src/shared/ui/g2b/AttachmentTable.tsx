import { Fragment, type ReactNode } from "react";
import { AttachmentLink } from "@/shared/ui/g2b/AttachmentLink";
import type { AttachmentPreview } from "@/shared/model/g2b/attachment-extraction";
import { AttachmentPreviewButton, AttachmentPreviewPanel } from "./AttachmentPreviewPanel";
import { decodeHTMLStrict } from "entities";
import { formatAttachmentFileSize } from "@/shared/model/g2b/attachment-file-size";
import type { publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";

// 각 상세 화면에서 공통으로 사용하는 첨부파일 데이터 형식이다.
type AttachmentFile = ReturnType<typeof publicAttachmentFiles>[number];

type AttachmentTableProps = {
  files: readonly AttachmentFile[];
  /** 입찰공고 파일첨부와 제안요청정보에서 문서구분 열을 표시한다. */
  showDocumentType?: boolean;
  /** 파일크기 정보가 없는 제안요청정보에서는 false로 설정한다. */
  showFileSize?: boolean;
  /** 각 상세 화면에서 생성한 다운로드 경로를 전달받는다. */
  getDownloadHref: (file: AttachmentFile) => string | undefined;
  getAttachmentPreview?: (seq: string) => AttachmentPreview | undefined;
  /** 지정한 파일 행 앞에 삽입할 문서구분과 본문. files.length는 마지막 위치다. */
  additionalRows?: readonly { before: number; label: string; content: ReactNode }[];
};

/**
 * 나라장터 첨부파일을 화면별 열 구성에 맞춰 공통 테이블로 표시한다.
 *
 * 발주계획·사전규격: 파일명 / 파일크기
 * 입찰공고 파일첨부: 문서구분 / 파일명 / 파일크기
 * 입찰공고 제안요청정보: 문서구분 / 파일명
 *
 * 파일의 수집·공개 여부 판단과 다운로드 URL 생성은 각 화면에서 처리한다.
 * 이 컴포넌트는 전달받은 파일을 원래 배열 순서대로 표시한다.
 * @param props.additionalRows 화면에서 지정한 위치에 함께 표시할 문서 정보.
 * @param props.getAttachmentPreview 표시 행의 순번으로 결과 메타데이터를 찾는 서버 콜백. 지정하면 추출 내용 열을 표시한다.
 */
export function AttachmentTable({
  files,
  showDocumentType = false,
  showFileSize = true,
  getDownloadHref,
  getAttachmentPreview,
  additionalRows,
}: AttachmentTableProps) {
  // 파일명은 항상 표시하고, 선택적으로 표시하는 열의 수를 더한다.
  // 빈 목록 메시지의 colSpan에도 실제 표시 열 개수를 적용한다.
  const columnCount = 1 + Number(showDocumentType) + Number(showFileSize) + Number(Boolean(getAttachmentPreview));

  /**
   * 파일 목록의 지정 위치에 배치할 문서 행을 만든다.
   * @param index 현재 파일 행 위치 또는 마지막 위치.
   * @returns 해당 위치에 배치할 문서 행.
   */
  const renderAdditionalRows = (index: number) => additionalRows?.filter(({ before }) => before === index)
    .map(({ label, content }) => (
      <tr key={label} className="border-t align-top">
        {showDocumentType && <th scope="row" className="px-3 py-2 font-normal">{label}</th>}
        <td colSpan={columnCount - Number(showDocumentType)} className="px-3 py-2">{content}</td>
      </tr>
    ));

  const table = (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-sm" aria-label="파일첨부">
        <thead className="bg-secondary">
          <tr>
            {showDocumentType && (
              <th scope="col" className="whitespace-nowrap px-3 py-2">
                문서구분
              </th>
            )}
            <th scope="col" className="whitespace-nowrap px-3 py-2">
              파일명
            </th>
            {/* 제안요청정보는 파일크기 열을 표시하지 않는다. */}
            {showFileSize && (
              <th scope="col" className="whitespace-nowrap px-3 py-2">
                파일크기
              </th>
            )}
            {getAttachmentPreview && <th scope="col" className="whitespace-nowrap px-3 py-2">추출 내용</th>}
          </tr>
        </thead>
        <tbody>
          {files.length === 0 && !additionalRows?.length && (
            <tr className="border-t">
              <td
                colSpan={columnCount}
                className="px-3 py-2 text-center text-muted-foreground"
              >
                조회된 내역이 없습니다.
              </td>
            </tr>
          )}
          {files.map((file, index) => {
            // 다운로드가 허용된 파일에만 링크를 연결한다.
            // 다운로드 URL은 각 화면의 기존 생성 로직을 그대로 사용한다.
            const href = file.downloadable ? getDownloadHref(file) : undefined;
            const filename = decodeHTMLStrict(file.filename);
            const preview = file.downloadable ? getAttachmentPreview?.(file.seq) : undefined;

            return (
              <Fragment key={file.seq}>
                {renderAdditionalRows(index)}
                <tr className="border-t">
                  {showDocumentType && (
                    <td className="whitespace-pre-wrap px-3 py-2">
                      {file.documentType
                        ? decodeHTMLStrict(file.documentType)
                        : ""}
                    </td>
                  )}
                  <td className="wrap-anywhere whitespace-pre-wrap px-3 py-2">
                    {href ? (
                      <AttachmentLink
                        href={href}
                        className="text-primary underline underline-offset-2"
                      >
                        {filename}
                      </AttachmentLink>
                    ) : (
                      filename
                    )}
                  </td>
                  {showFileSize && (
                    <td className="whitespace-nowrap px-3 py-2">
                      {formatAttachmentFileSize(file.fileSize) ?? ""}
                    </td>
                  )}
                  {getAttachmentPreview && (
                    <td className="whitespace-nowrap px-3 py-2">
                      {preview && <AttachmentPreviewButton file={{ ...preview, filename, rowKey: file.seq }} />}
                    </td>
                  )}
                </tr>
              </Fragment>
            );
          })}
          {renderAdditionalRows(files.length)}
        </tbody>
      </table>
    </div>
  );

  return getAttachmentPreview ? <AttachmentPreviewPanel>{table}</AttachmentPreviewPanel> : table;
}

import { decodeHTMLStrict } from "entities";
import { Accordion } from "@/shared/ui/accordion";
import type { AttachmentPreviewLookup } from "@/shared/model/g2b/attachment-extraction";
import { AttachmentTable } from "@/shared/ui/g2b/AttachmentTable";
import { DetailAccordionSection } from "@/shared/ui/g2b/DetailAccordionSection";
import {
  attachmentGroup,
  publicAttachmentFiles,
} from "@/shared/model/g2b/g2b-attachments";
import { renderNoticeHtml } from "../lib/notice-html";
import {
  noticePostFields,
  noticePostRecord,
  noticePostTitle,
  privateNoticePostFields,
  privateNoticePostRows,
  visibleNoticePostRows,
  type NoticePosts,
} from "../model/notice-posts";
import type { Notice, NoticeKey } from "../model/types";

// 일반과 민간 공지에서 같은 아코디언을 사용하기 위해 필요한 저장 데이터와 첨부 조회 정보를 받는다.
type NoticePostsSectionProps = NoticeKey & {
  // 일반 또는 기초금액 공지의 목록과 게시물별 저장 응답이다.
  posts?: NoticePosts;
  // 민간 공지의 원본 목록 행과 상세 배열에서 사용하는 인덱스다.
  privateRows?: ReturnType<typeof privateNoticePostRows>;
  // 민간 공지의 원본 인덱스와 대응하는 상세 및 첨부 응답이다.
  privateDetails?: NonNullable<Notice["privatePosts"]>["details"];
  // 기초금액 전용 첨부 다운로드 경로와 섹션 제목 수준을 지정한다.
  source?: "base-amount";
  // 적용 범위 밖의 기존 공지 표시를 유지한다.
  preserveLegacyDisplay?: boolean;
  // 첨부 순번으로 기존 추출 결과를 읽는 조회 함수다.
  previewLookup?: AttachmentPreviewLookup;
};

/**
 * 저장된 순서대로 공지를 표시하고 각 공지를 펼치면 상세 및 공개 첨부를 보여 준다.
 * 유형별 본문과 첨부를 읽은 뒤 표시할 행을 정하고 기존 다운로드 및 추출 결과에 연결한다.
 * @param props 공고 키, 유형별 저장 응답, 첨부 추출 조회 및 기존 표시 유지 옵션.
 * @returns 공지사항 아코디언 또는 표시할 공지가 없을 때 null.
 * @throws 일반 목록 응답의 구조 또는 게시글 키가 올바르지 않으면 오류를 전달한다.
 */
export function NoticePostsSection({
  posts,
  privateRows,
  privateDetails,
  previewLookup,
  number,
  revision,
  source,
  preserveLegacyDisplay,
}: NoticePostsSectionProps) {
  // 기초금액과 범위 밖 공고에는 이전 문구와 빈값 표시 규칙을 적용한다.
  const legacy = Boolean(source || preserveLegacyDisplay);
  // 민간에는 원본 인덱스를 넘기고 일반은 저장 목록에서 게시글 키를 읽는다.
  const rows = privateRows?.map(/** @param entry 민간 공지 행과 원본 위치. @returns 공통 목록 렌더링에 전달할 행. */ ({ row, index }) => ({
    row, index, bbsNo: "", pstNo: "",
  })) ?? (posts ? visibleNoticePostRows(posts.list, legacy) : []);

  // 공지 목록이 없으면 제목을 포함한 상위 영역을 숨긴다.
  if (!rows.length) return null;

  // 하위 아코디언의 키와 화면 제목을 일치시켜 표시되는 상세와 첨부를 기본으로 펼친다.
  const detailTitle = legacy ? "게시물 상세" : "공지사항 상세";
  const attachmentTitle = legacy ? "게시물 첨부파일" : "공지사항 첨부파일";

  // 최상위 공지 영역 안에서 개별 공지를 모두 접은 상태로 시작하고 동시에 펼칠 수 있게 한다.
  return (
    <DetailAccordionSection title="공지사항" heading={source === "base-amount" ? "h3" : "h2"}>
      <Accordion
        type="multiple"
        className="min-w-0 [&_[data-slot=accordion-trigger]]:wrap-anywhere"
      >
        {/* 목록 순서대로 각 공지의 저장 상세와 첨부를 연결한다. */}
        {rows.map(/**
         * 저장 자료를 읽고 공지 목록 항목 및 펼쳤을 때 보이는 내용을 구성한다.
         * @param entry 게시글 키와 원본 목록 행.
         * @param position 화면 목록의 위치.
         * @returns 한 개의 공지 아코디언 항목.
         */ (entry, position) => {
          // 민간은 필터링 전의 목록 위치를 첨부 주소에 사용한다.
          const { row, bbsNo, pstNo } = entry;
          const index = "index" in entry && typeof entry.index === "number" ? entry.index : position;
          // 민간은 원본 인덱스로, 일반은 게시판 및 게시글 번호로 저장 응답을 찾는다.
          const privateEntry = privateDetails?.[index];
          const post = posts?.entries.find(/** @param saved 저장된 공지. @returns 두 게시글 키가 모두 일치하면 참. */ (saved) =>
            saved.bbsNo === bbsNo && saved.pstNo === pstNo);
          // 유형별 상세 데이터맵과 본문 경로를 적용하며 저장 원본은 보존한다.
          const detail = privateRows
            ? noticePostRecord(noticePostRecord(privateEntry?.raw.result).noceMap)
            : noticePostRecord(post?.detail?.dlPstM);
          const body = privateRows ? detail.bulkPstCn : noticePostRecord(post?.body?.dlPstCnM).bulkPstCn;
          // 기존 일반 본문과 동일하게 HTML을 정제하고 일반 텍스트의 엔티티를 해석한다.
          const bodyText = typeof body === "string" ? body : "";
          const html = renderNoticeHtml(bodyText);
          const text = decodeHTMLStrict(bodyText);
          // 정제 과정에서 제거된 태그와 줄바꿈만 남은 경우까지 빈 본문으로 처리한다.
          const hasBody = Boolean(html === null ? text.trim() : decodeHTMLStrict(html.replace(/<[^>]*>/g, "")).trim());
          // 상세 데이터가 있을 때만 각 유형에서 허용하는 필드를 기존 순서로 구성한다.
          const hasDetail = privateRows ? Object.keys(detail).length > 0 : Boolean(post?.detail);
          const fields = hasDetail ? (privateRows
            ? privateNoticePostFields(detail, { number, revision })
            : noticePostFields(detail).flat()) : [];
          // 새 표시 규칙에서는 빈 필드와 빈 본문 라벨을 제외하고 기존 화면에서는 이전 표시를 유지한다.
          const visibleFields = legacy ? fields : fields.filter(/** @param field 상세 필드. @returns 공백을 제외한 표시값. */ ({ value }) => value.trim());
          const showBody = hasDetail && (legacy || hasBody);
          // 공개 첨부만 표시하며 기존 카탈로그와 같은 키로 추출 결과를 찾는다.
          const group = attachmentGroup(detail.untyAtchFileNo);
          const files = publicAttachmentFiles(group, privateRows ? privateEntry?.attachments : post?.attachments, "notice-post");
          const previewSource = JSON.stringify(privateRows
            ? ["private-post", row.bbsNo ?? index, row.pstNo]
            : [source === "base-amount" ? "base-amount-post" : "notice-post", bbsNo, pstNo]);
          // 실제 보이는 하위 섹션만 기본 펼침 목록에 넣는다.
          const sections = [
            ...(visibleFields.length || showBody ? [detailTitle] : []),
            ...(files.length ? [attachmentTitle] : []),
          ];
          // 같은 게시글이 목록에 반복돼도 각 위치에서 독립적으로 열리도록 한다.
          const value = JSON.stringify([bbsNo, pstNo, index]);

          // 목록에는 줄인 제목을 쓰고 툴팁에는 디코딩한 전체 제목을 제공한다.
          return (
            <DetailAccordionSection
              key={value}
              value={value}
              title={noticePostTitle(row, legacy)}
              heading="h3"
              triggerTitle={typeof row.pstNm === "string" ? decodeHTMLStrict(row.pstNm) : undefined}
            >
              {/* 실제 상세나 첨부가 있으면 기존 하위 아코디언 구조로 제공한다. */}
              {sections.length > 0 ? (
                <Accordion type="multiple" defaultValue={sections} className="ml-2 min-w-0 border-t">
                  {/* 라벨과 값은 유형별 필드 순서대로 표시하고 본문을 마지막에 배치한다. */}
                  {sections.includes(detailTitle) && (
                    <DetailAccordionSection title={detailTitle} heading="h4">
                      <dl className="grid gap-2">
                        {visibleFields.map(/** @param field 표시할 상세 필드. @returns 라벨과 값이 있는 행. */ ({ label, value }) => (
                          <div key={label} className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className="wrap-anywhere whitespace-pre-wrap">{value}</dd>
                          </div>
                        ))}
                        {/* 본문 값이 있는 경우 정제된 HTML 또는 줄바꿈을 보존한 텍스트로 표시한다. */}
                        {showBody && (
                          <div className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                            <dt className="text-muted-foreground">내용</dt>
                            <dd className="wrap-anywhere whitespace-pre-wrap">
                              {legacy && !post?.body ? (
                                <p>공지사항 내용을 가져오지 못했습니다.</p>
                              ) : html !== null ? (
                                <div
                                  className="wrap-anywhere overflow-x-auto whitespace-pre-wrap [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_p+p]:mt-2 [&_ul]:list-disc [&_ul]:pl-5 [&_h1]:font-bold"
                                  dangerouslySetInnerHTML={{ __html: html }}
                                />
                              ) : text}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </DetailAccordionSection>
                  )}
                  {/* 파일이 있는 공지만 공통 표를 표시하고 다운로드 및 추출 결과에 연결한다. */}
                  {files.length > 0 && (
                    <DetailAccordionSection title={attachmentTitle} heading="h4">
                      <AttachmentTable
                        files={files}
                        getAttachmentPreview={previewLookup && (/** @param seq 파일 순번. @returns 기존 추출 미리보기 메타데이터. */ (seq) => previewLookup(previewSource, group, seq))}
                        getDownloadHref={/** @param file 표에서 선택한 첨부파일. @returns 유형별 기존 다운로드 경로. */ ({ seq }) => privateRows
                          ? `/api/notices/${encodeURIComponent(number)}/${encodeURIComponent(revision)}/attachments/${encodeURIComponent(seq)}?post=${index}`
                          : `/api/notices/${encodeURIComponent(number)}/${encodeURIComponent(revision)}/post-download?${new URLSearchParams({ bbsNo, pstNo, seq, ...(source && { source }) })}`}
                      />
                    </DetailAccordionSection>
                  )}
                </Accordion>
              ) : !hasDetail && !privateRows ? (
                <p>공지사항 상세를 가져오지 못했습니다.</p>
              ) : null}
            </DetailAccordionSection>
          );
        })}
      </Accordion>
    </DetailAccordionSection>
  );
}

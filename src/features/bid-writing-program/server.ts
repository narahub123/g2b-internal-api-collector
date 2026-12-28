import { decodeHTMLStrict } from "entities";
import { canLoadBidWritingProgram } from "@/entities/notice/model/construction-specifications";
import { renderNoticeHtml } from "@/entities/notice/lib/notice-html";
import { noticePostRecord } from "@/entities/notice/model/notice-posts";
import type { NoticeKey } from "@/entities/notice";
import { collectAttachments } from "@/features/collect-g2b/api/attachments";
import { requestNoticePost, requestNoticePostBody } from "@/features/collect-g2b/api/notice-post-request";
import { resolvePublicAttachmentDownload } from "@/features/download-g2b-attachment/server/public-attachment-download";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { maintenanceResponse } from "@/shared/api/g2b/g2b-maintenance";
import { attachmentGroup, publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { getG2bRepository } from "@/server/g2b/repository";

// 운영 자료실이 입찰내역작성프로그램 버튼에 사용하는 고정 게시글이다.
const bbsNo = "R23AB00000128";
const pstNo = "5";

/**
 * 자료실 응답을 공유 캐시에 남기지 않고 전송한다.
 * @param body 화면에 전달할 결과 또는 오류.
 * @param status 응답 상태 코드.
 * @returns 캐시 금지 JSON 응답.
 */
function reply(body: unknown, status = 200) {
  // 브라우저는 현재 상세의 컴포넌트 상태에서만 성공 결과를 보관한다.
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * 자료실의 고정 게시글을 대상 공고에서만 조회하고 요청 시 파일 다운로드 권한을 확인한다.
 * @param request 조회 요청 또는 다운로드할 첨부 순번을 담은 URL.
 * @param context 현재 공고번호와 차수.
 * @returns 본문과 파일 목록, 확인된 다운로드 주소 또는 실패 응답.
 */
export async function getBidWritingProgram(request: Request, context: { params: Promise<NoticeKey> }) {
  // 경로와 파일 순번을 검사해 잘못된 입력이 외부 요청까지 전달되지 않게 한다.
  const key = await context.params;
  const seq = new URL(request.url).searchParams.get("file");
  if (g2bNumber(key.number) !== key.number || !/^\d{3}$/.test(key.revision) ||
    (seq !== null && !/^[1-9]\d*$/.test(seq))) {
    return reply({ error: "공고 또는 첨부파일을 확인해 주세요." }, 400);
  }

  try {
    // 저장된 공고의 자료실 표시 조건을 조회와 다운로드에서 동일하게 검사한다.
    const notice = await getG2bRepository().find(key);
    if (!notice || !canLoadBidWritingProgram(notice.payload, notice.documents)) {
      return reply({ error: "입찰내역작성프로그램 대상 공고를 찾을 수 없습니다." }, 404);
    }
    // 대상 공고를 확인한 뒤 익명 세션을 만들고 연관 요청이 공유하도록 한다.
    const session = await createG2bSession();
    const detail = noticePostRecord((await requestNoticePost(bbsNo, pstNo, session)).dlPstM);
    // 반환 식별자가 고정 게시글과 다르면 첨부 그룹을 신뢰할 수 없다.
    if (detail.bbsNo !== bbsNo || String(detail.pstNo) !== pstNo) {
      return reply({ error: "자료실 게시글을 확인하지 못했습니다." }, 502);
    }
    // 올바른 첨부 그룹이 있을 때만 해당 게시글의 목록을 요청한다.
    const group = attachmentGroup(detail.untyAtchFileNo);
    if (detail.untyAtchFileNo && !group) return reply({ error: "첨부파일 목록을 확인하지 못했습니다." }, 502);
    const attachments = group ? await collectAttachments(group, "notice-post", session) : undefined;

    // 파일 요청은 현재 목록과 메타데이터의 그룹·순번·허용 여부를 확인한 후 주소를 반환한다.
    if (seq !== null) {
      const url = await resolvePublicAttachmentDownload(group, attachments, seq, "bid-writing-program",
        undefined, undefined, undefined, session);
      // 보호된 다운로드 진입점에서 브라우저 요청에 맞춰 응답 형식을 적용한다.
      return url ? new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } })
        : reply({ error: "다운로드할 수 없는 첨부파일입니다." }, 404);
    }

    // 목록 조회가 성공한 경우 동일 세션에서 본문을 가져오고 해당 글의 데이터인지 확인한다.
    const body = noticePostRecord((await requestNoticePostBody(bbsNo, pstNo, session)).dlPstCnM);
    if (body.bbsNo !== bbsNo || String(body.pstNo) !== pstNo || typeof body.bulkPstCn !== "string") {
      return reply({ error: "자료실 게시글 본문을 확인하지 못했습니다." }, 502);
    }
    // 원본 강조는 정제된 HTML에만 허용하고 일반 텍스트는 React가 이스케이프하도록 전달한다.
    const html = renderNoticeHtml(body.bulkPstCn, "bid-writing-program");
    return reply({
      html,
      text: html === null ? decodeHTMLStrict(body.bulkPstCn) : "",
      files: publicAttachmentFiles(group, attachments, "bid-writing-program"),
    });
  } catch (error) {
    // 점검 응답과 일반 실패를 안내해 사용자가 버튼으로 재시도할 수 있게 한다.
    return maintenanceResponse(error) ?? reply({ error: "자료를 불러오지 못했습니다. 다시 시도해 주세요." }, 503);
  }
}

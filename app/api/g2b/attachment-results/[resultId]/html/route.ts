import { withBusinessAccess } from "@/server/auth/business-access";
import { verifyAttachmentResult } from "@/features/download-g2b-attachment/server/attachment-preview-access";
import { renderAttachmentHtmlPreview } from "@/features/download-g2b-attachment/server/attachment-html-preview";
import { getG2bDatabase } from "@/server/g2b/repository";
import { readAttachmentHtmlOriginal } from "@/server/g2b/repository/attachment-results";

// 사용자별 관리자 결과가 공유 캐시에 남거나 HTML 응답으로 해석되지 않도록 한다.
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

/**
 * 관리자 권한과 결과 서명이 확인된 요청에 격리 표시용 HTML을 JSON으로 전달한다.
 * @param request 기존 미리보기 결과 서명을 헤더로 받는 요청.
 * @param context 결과 ID를 제공하는 Next.js 경로 매개변수.
 * @returns 표시용 본문 또는 잘못된 요청 400, 서명 오류 403, 결과 없음 404, 처리 오류 500.
 */
async function handleGET(request: Request, context: { params: Promise<{ resultId: string }> }) {
  // 결과 서명과 DB 조회에 사용할 양의 정수 ID를 검증한다.
  const input = await context.params;
  const resultId = Number(input.resultId);
  if (!/^[1-9]\d*$/.test(input.resultId) || !Number.isSafeInteger(resultId)) {
    // 경로가 올바르지 않으면 DB를 조회하지 않는다.
    return Response.json({ error: "올바르지 않은 HTML 미리보기 요청입니다." }, { status: 400, headers });
  }
  // 현재 요청이 상세 화면이 발급한 결과 서명을 가지고 있는지 확인한다.
  if (!verifyAttachmentResult(resultId, request.headers.get("X-Attachment-Pdf-Signature"))) {
    // 권한 없는 요청에는 저장 결과의 존재를 표시하지 않는다.
    return Response.json({ error: "HTML 미리보기를 조회할 권한이 없습니다." }, { status: 403, headers });
  }
  try {
    // 서명이 확인된 HTML 원본을 읽어 표시용으로만 디코딩하고 정제한다.
    const original = await readAttachmentHtmlOriginal(getG2bDatabase(), resultId);
    // 미저장 결과에는 404를 반환하고 원본 바이트를 응답으로 내보내지 않는다.
    return original
      ? Response.json({ html: renderAttachmentHtmlPreview(original.body, original.charset) }, { headers })
      : Response.json({ error: "저장된 HTML 원본이 없습니다." }, { status: 404, headers });
  } catch (error) {
    // 저장소 또는 변환 오류는 운영 로그에 남기고 화면에서 재시도할 수 있도록 응답한다.
    console.error("[첨부 HTML 미리보기 조회]", error);
    return Response.json({ error: "HTML 미리보기를 조회하지 못했습니다." }, { status: 500, headers });
  }
}

// 첨부 결과 페이지와 동일한 관리자 접근 정책을 적용한다.
export const GET = withBusinessAccess("ADMIN", handleGET);

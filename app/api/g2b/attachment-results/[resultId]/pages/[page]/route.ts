import { withBusinessAccess } from "@/server/auth/business-access";
import { verifyAttachmentResult } from "@/features/download-g2b-attachment/server/attachment-preview-access";
import { getG2bDatabase } from "@/server/g2b/repository";
import { readAttachmentResultUnit } from "@/server/g2b/repository/attachment-results";

const headers = { "Cache-Control": "private, no-store" };

function positiveInteger(value: string) {
  const number = Number(value);
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(number) ? number : undefined;
}

/**
 * 관리자 요청의 경로와 결과 서명을 검증하고 저장된 구조화 단위 한 건을 읽는다.
 * @param request 미리보기 결과의 서명을 헤더로 전달하는 요청.
 * @param context 결과 ID와 1부터 시작하는 단위 번호가 담긴 경로 매개변수 제공 객체.
 * @returns 구조화 단위 또는 경로 400, 서명 403, 미저장 단위 404, 저장소 오류 500 응답.
 */
async function handleGET(request: Request, context: {
  params: Promise<{ resultId: string; page: string }>;
}) {
  // Next.js가 제공하는 경로 매개변수가 준비되면 숫자 ID와 단위 번호를 검사한다.
  const input = await context.params;
  const resultId = positiveInteger(input.resultId);
  const page = positiveInteger(input.page);
  if (resultId === undefined || page === undefined) {
    return Response.json({ error: "올바르지 않은 추출 페이지 요청입니다." }, { status: 400, headers });
  }
  if (!verifyAttachmentResult(resultId, request.headers.get("X-Attachment-Pdf-Signature"))) {
    return Response.json({ error: "추출 페이지를 조회할 권한이 없습니다." }, { status: 403, headers });
  }
  try {
    const result = await readAttachmentResultUnit(getG2bDatabase(), resultId, page);
    // 구조화 단위에 기존 페이지 번호를 붙이고 조회 결과가 없으면 404로 응답한다.
    return result ? Response.json({ pageNumber: result.unitNumber, document: result.document }, { headers })
      : Response.json({ error: "저장된 페이지가 없습니다." }, { status: 404, headers });
  } catch (error) {
    console.error("[첨부 추출 페이지 조회]", error);
    return Response.json({ error: "추출 페이지를 조회하지 못했습니다." }, { status: 500, headers });
  }
}

// 최신 관리자 권한을 확인한 뒤 운영 기능을 실행한다.
export const GET = withBusinessAccess("ADMIN", handleGET);

import { bidNoticeDetailMenu } from "@/features/collect-g2b/api/request";
import { downloadMenuAttachment } from "@/features/download-g2b-attachment/server/menu-attachment-download";
import { withDownloadAccess } from "@/server/auth/business-access";

/**
 * 입찰무효 안내자료의 다운로드 응답을 기존 보호 첨부 링크의 HTTP 형식으로 제공한다.
 * @param request 권한 확인을 통과한 브라우저의 다운로드 요청.
 * @returns 서버가 지정한 안내자료의 다운로드 목적지 또는 조회 실패 응답.
 */
async function downloadBidInvalidityGuide(request: Request) {
  // 이 진입점에서 허용한 메뉴 자료만 조회하고 브라우저 입력으로 대상 파일을 변경할 수 없게 한다.
  return downloadMenuAttachment(request, { menuNo: "01196", materialSeq: 1, fileSeq: 1, menuInfo: bidNoticeDetailMenu });
}

// 기존 링크가 쓰는 302와 인증 확인용 목적지 응답을 지원하므로 파일 다운로드용 Route Handler를 둔다.
export const GET = withDownloadAccess(downloadBidInvalidityGuide);

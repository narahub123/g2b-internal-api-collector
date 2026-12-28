import { getBidWritingProgram } from "@/features/bid-writing-program/server";
import { withDownloadAccess } from "@/server/auth/business-access";

// 조회와 다운로드 모두 업무 인증을 적용하고 공용 링크의 응답 규약을 지원한다.
export const GET = withDownloadAccess(getBidWritingProgram);

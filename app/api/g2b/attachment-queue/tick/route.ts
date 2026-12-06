import { createHash, timingSafeEqual } from "node:crypto";
import { dispatchPendingAttachments } from "@/features/download-g2b-attachment/server/attachment-actions";
import { getG2bDatabase } from "@/server/g2b/repository";
import { reconcileNoticeAttachmentRun } from "@/server/g2b/notice-attachment-recovery";
import { dispatchG2bWorkflow, requireWorkflowTarget } from "@/server/g2b/github-workflow";

/**
 * 인증 헤더와 서버 설정값을 길이가 같은 비교값으로 변환한다.
 * @param value 비교할 헤더 문자열.
 * @returns SHA-256 비교값.
 */
function digest(value: string) {
  // 원문 길이에 따른 안전 비교 오류를 피한다.
  return createHash("sha256").update(value).digest();
}

/**
 * 외부 스케줄러 인증 후 공고 실행 상태를 복구하고 남은 첨부의 실행을 요청한다.
 * @param request 스케줄러 인증 헤더를 담은 POST 요청.
 * @returns 접수는 202, 보류 또는 빈 큐는 204, 인증 실패는 401, 설정이나 호출 오류는 503.
 */
export async function POST(request: Request) {
  const secret = process.env.NOTICE_CRON_TOKEN?.trim();
  if (!secret || process.env.ATTACHMENT_WORKER_MODE !== "github-actions") return new Response(null, { status: 503 });
  if (!timingSafeEqual(digest(request.headers.get("Authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return new Response(null, { status: 401 });
  }
  // 설정 누락은 큐 상태와 관계없이 DB 접근 전에 설정 오류로 반환한다.
  let target: ReturnType<typeof requireWorkflowTarget>;
  try {
    target = requireWorkflowTarget();
  } catch {
    console.error("[첨부 복구 실행 요청] GitHub Actions 배포 설정을 확인해 주세요.");
    return new Response(null, { status: 503 });
  }
  try {
    // 미종료 공고 상태를 복구하되 GitHub 조회 장애 중에도 이미 등록된 첨부는 실행한다.
    let activeCycle: Awaited<ReturnType<typeof reconcileNoticeAttachmentRun>>;
    try {
      activeCycle = await reconcileNoticeAttachmentRun(getG2bDatabase(), target.repository, target.credential);
    } catch (error) {
      // GitHub 상태를 검증할 수 없으면 예정된 Job만 보고 기존 작업의 복구를 막지 않는다.
      console.error("[공고 실행 상태 복구]", error instanceof Error ? error.name : "오류");
    }
    // 정기 복구는 이미 준비 중인 추출 Job이 있으면 추가 호출을 예약하지 않는다.
    /** @param token PostgreSQL에서 확보한 첨부 워크플로 예약 토큰. */
    const dispatch = (token: string) => dispatchG2bWorkflow("attachment-processing.yml", target, { reservation_token: token });
    return new Response(null, { status: await dispatchPendingAttachments(dispatch, activeCycle) ? 202 : 204 });
  } catch {
    // DB 또는 네트워크 오류 객체에 담긴 환경 정보는 출력하지 않는다.
    console.error("[첨부 복구 실행 요청] 예약 또는 워크플로 호출에 실패했습니다.");
    return new Response(null, { status: 503 });
  }
}

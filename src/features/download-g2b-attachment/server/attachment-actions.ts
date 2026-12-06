import { dispatchG2bWorkflow } from "@/server/g2b/github-workflow";
import { getG2bDatabase } from "@/server/g2b/repository";
import { openAttachmentDispatch } from "@/server/g2b/repository/attachment-dispatch";

/**
 * 자동 호출을 예약한 뒤 워크플로에 전달한다. 호출 실패 시 첨부 작업은 다음 복구 요청에서 처리한다.
 * @param dispatch 예약 토큰으로 첨부 처리 워크플로를 호출하는 함수.
 * @param activeCycle GitHub로 확인한 공고 연동 추출 실행. 해당 실행이 열려 있으면 복구 예약을 생략한다.
 * @returns 실제 Actions 호출이 접수됐으면 true.
 * @throws 예약이나 Actions 호출에 실패한 경우.
 */
export async function dispatchPendingAttachments(
  dispatch = (token: string) => dispatchG2bWorkflow("attachment-processing.yml", undefined, { reservation_token: token }),
  activeCycle?: NoticeAttachmentRun,
) {
  const reservation = openAttachmentDispatch(getG2bDatabase());
  const token = await reservation.reserve(activeCycle);
  if (!token) return false;
  try {
    await dispatch(token);
  } catch (error) {
    try {
      await reservation.releaseReservation(token);
    } catch (releaseError) {
      // 예약을 풀 수 없으면 DB 시각 기준 만료 후 복구한다.
      console.error("[첨부 자동 실행 예약 해제]", releaseError);
    }
    throw error;
  }
  return true;
}
import type { NoticeAttachmentRun } from "@/server/g2b/repository/notice-attachment-runs";

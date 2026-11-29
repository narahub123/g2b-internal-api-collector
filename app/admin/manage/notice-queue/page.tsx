import { Suspense } from "react";
import { NOTICE_QUEUE_PATH } from "@/_pages/admin/config/routes";
import { NoticeQueuePage } from "@/_pages/admin/manage/NoticeQueuePage";
import { withPageAccess } from "@/server/auth/page-guard";

/**
 * 주소 쿼리의 페이지 번호를 읽는 큐 화면을 로딩 경계로 감싼다.
 * @returns 기존 공고 수집 큐 화면 및 로딩 중 제목.
 */
function NoticeQueueRoute() {
  // 주소 조건과 큐 요약을 읽는 동안에도 화면 제목을 제공한다.
  return (
    <Suspense fallback={<h1 className="text-2xl font-semibold">공고 수집 큐</h1>}>
      <NoticeQueuePage />
    </Suspense>
  );
}

// 업무 화면이 조회를 시작하기 전에 관리자 접근을 검사한다.
export default withPageAccess(NOTICE_QUEUE_PATH, NoticeQueueRoute);

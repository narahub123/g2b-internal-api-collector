import { FileCog, ListTodo } from "lucide-react";
import { ADMIN_ATTACHMENT_EXTRACTION_PATH, NOTICE_QUEUE_PATH } from "../config/routes";
import { AdminDashboardCard } from "../ui/AdminDashboardCard";

/**
 * 관리 랜딩에서 공고 수집 큐와 첨부파일 추출 설정으로 이동하는 카드를 제공한다.
 * @returns 관리 기능으로 이동할 수 있는 화면.
 */
export function ManagePage() {
  // 사이드바와 같은 순서로 관리 기능을 배치한다.
  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-semibold">관리</h1>
      {/* 관리 기능을 추가할 때 같은 그리드에 이동 카드를 배치한다. */}
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {/* 관리자용 공고 수집 큐의 현재 경로로 이동한다. */}
        <AdminDashboardCard href={NOTICE_QUEUE_PATH} title="공고 수집 큐" icon={<ListTodo className="size-5" />} />
        {/* 첨부파일 자동 추출 조건을 편집하는 전용 페이지로 이동한다. */}
        <AdminDashboardCard href={ADMIN_ATTACHMENT_EXTRACTION_PATH} title="첨부파일 추출 설정"
          icon={<FileCog className="size-5" />} />
      </div>
    </section>
  );
}

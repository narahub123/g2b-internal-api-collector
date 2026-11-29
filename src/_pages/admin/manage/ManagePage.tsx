import { BookOpen, FileCog, ListTodo } from "lucide-react";
import { ADMIN_ATTACHMENT_EXTRACTION_PATH, ADMIN_DICTIONARIES_PATH, NOTICE_QUEUE_PATH } from "../config/routes";
import { AdminDashboardCard } from "../ui/AdminDashboardCard";
import { formatCount, getDictionaryCards } from "./dictionary-server";

/**
 * 관리 랜딩에서 공고 수집 큐, 첨부파일 추출 설정, 사전 목록의 이동 카드를 순서대로 제공한다.
 * @returns 관리 기능 이동과 사전별 전체 건수를 표시하는 화면.
 */
export async function ManagePage() {
  // 사전 목록 본문은 상세 화면에서만 읽고 여기서는 집계만 준비한다.
  const cards = await getDictionaryCards();
  // 사이드바와 같은 순서로 기능을 배치하고 사전 카드에는 집계를 함께 표시한다.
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
        {/* 집계 건수가 표시된 사전 목록 카드에서 사전 관리로 이동한다. */}
        <AdminDashboardCard href={ADMIN_DICTIONARIES_PATH} title="사전 목록" icon={<BookOpen className="size-5" />}>
          <dl className="space-y-2 text-sm">
            {cards.map(({ id, title, details, failed }) => (
              <div key={id} className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{title}</dt>
                <dd>{failed ? "조회 실패" : formatCount(details?.total ?? 0)}</dd>
              </div>
            ))}
          </dl>
        </AdminDashboardCard>
      </div>
    </section>
  );
}

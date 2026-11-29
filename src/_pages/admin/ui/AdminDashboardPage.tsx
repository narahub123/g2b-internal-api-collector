import { connection } from "next/server";
import { getG2bRepository } from "@/server/g2b/repository";
import { G2bDashboardCard } from "./G2bDashboardCard";
import { ManageDashboardCard } from "./ManageDashboardCard";

/**
 * 관리자 대시보드에서 나라장터 수집 현황과 공통 관리 기능의 현황을 표시한다.
 *
 * 실제 요청 시점까지 렌더링을 지연한 뒤 나라장터 저장소에서
 * 업무별 수집 데이터의 건수를 조회한다.
 * 조회한 건수는 나라장터 현황 카드에 전달하며,
 * 관리 기능의 현황은 독립적인 관리 카드에서 구성한다.
 *
 * @returns 나라장터 및 관리 영역으로 이동할 수 있는 관리자 대시보드.
 * @throws Turso 저장소를 열거나 저장 건수를 집계하지 못한 경우.
 */
export default async function AdminDashboardPage() {
  // 빌드 시점이 아닌 실제 요청 시점에 수집 현황을 조회하도록 렌더링을 지연한다.
  await connection();

  // 나라장터 저장소에서 업무별 수집 데이터 건수를 조회한다.
  // 조회 결과는 나라장터 카드의 전체 수집 건수와 업무별 건수를 표시하는 데 사용한다.
  const counts = await getG2bRepository().getCollectionCounts();

  // 나라장터 수집 현황과 관리 기능 현황을 포함하는 대시보드를 반환한다.
  return (
    <section className="space-y-6">
      {/* 현재 화면이 관리자 대시보드임을 표시한다. */}
      <h1 className="text-2xl font-semibold">관리자 대시보드</h1>

      {/* 화면 너비에 따라 카드의 열 개수를 조정하고 각 카드를 상단에 정렬한다. */}
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {/* 조회한 업무별 건수를 전달하여 나라장터 수집 현황과 이동 경로를 표시한다. */}
        <G2bDashboardCard counts={counts} />

        {/* 기존 관리자 메뉴 정의를 기반으로 관리 기능 현황과 이동 경로를 표시한다. */}
        <ManageDashboardCard />
      </div>
    </section>
  );
}

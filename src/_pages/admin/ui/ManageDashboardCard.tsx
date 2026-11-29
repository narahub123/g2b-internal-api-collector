import { Settings } from "lucide-react";
import { ADMIN_MANAGE_PATH } from "../config/routes";
import { dictionaries } from "../manage/dictionaries";
import { AdminDashboardCard } from "./AdminDashboardCard";

/**
 * 관리자 대시보드에 표시할 개별 관리 기능의 정보를 정의한다.
 */
type ManagementItem = {
  /** 관리 기능을 식별하는 고유 키다. */
  id: string;

  /** 관리 카드에 표시할 기능의 이름이다. */
  label: string;

  /** 기능 이름과 함께 표시할 부가 정보이며, 필요한 기능에만 지정한다. */
  detail?: string;
};

/**
 * 관리자 대시보드에 전체 관리 기능 수와 개별 관리 기능을 표시한다.
 *
 * 공고 수집 큐, 첨부파일 추출 설정, 사전 목록 관리 순서로
 * 관리 기능을 구성하고 전체 기능 수를 계산한다.
 * 사전 목록 관리에는 등록된 사전의 종류 수를 함께 표시한다.
 *
 * 관리 기능과 사전 종류의 개수는 별도의 DB 조회나
 * API 호출 없이 기존 정의를 사용하여 계산한다.
 *
 * @returns 관리 랜딩 페이지로 이동할 수 있는 관리 현황 카드.
 */
export function ManageDashboardCard() {
  // 관리 영역에서 제공하는 기능을 대시보드 표시 순서대로 구성한다.
  // 별도 페이지가 없는 기능도 관리 랜딩에서 제공하면 목록에 포함한다.
  const items: ManagementItem[] = [
    // 입찰공고 수집 작업을 확인하고 관리하는 기능이다.
    {
      id: "notice-queue",
      label: "공고 수집 큐",
    },

    // 첨부파일 자동 추출 여부와 추출 대상을 설정하는 기능이다.
    {
      id: "attachment-extraction",
      label: "첨부파일 추출 설정",
    },

    // 사전 목록 관리 기능과 현재 등록된 사전 종류 수를 표시한다.
    {
      id: "dictionaries",
      label: "사전 목록 관리",
      detail: `${dictionaries.length.toLocaleString("ko-KR")}종`,
    },
  ];

  // 표시할 관리 기능 목록을 기준으로 전체 기능 수를 계산한다.
  const total = items.length;

  // 전체 관리 기능 수와 개별 기능 목록을 포함하는 이동 카드를 반환한다.
  return (
    <AdminDashboardCard
      href={ADMIN_MANAGE_PATH}
      title="관리"
      description="시스템 관리 기능을 제공합니다."
      icon={<Settings className="size-5" />}
    >
      {/* 나라장터 현황 카드와 동일한 구조로 관리 기능의 현황을 표시한다. */}
      <dl>
        {/* 전체 관리 기능 수를 강조 영역에 표시한다. */}
        <div className="mb-2 rounded-lg bg-muted/60 p-4 flex justify-between items-center">
          <dt className="text-sm text-muted-foreground">전체 관리 기능</dt>

          {/* 전체 기능 수를 한국어 숫자 형식으로 표시한다. */}
          <dd className="wrap-break-word text-md font-semibold tabular-nums">
            {total.toLocaleString("ko-KR")}개
          </dd>
        </div>

        {/* 관리 기능 목록을 정의된 순서대로 표시한다. */}
        {items.map(({ id, label, detail }) => (
          <div
            key={id}
            className="flex justify-between gap-2 border-b py-2 text-sm last:border-b-0"
          >
            {/* 개별 관리 기능의 이름을 표시한다. */}
            <dt className="text-muted-foreground">{label}</dt>

            {/* 부가 정보가 지정된 기능에만 해당 정보를 표시한다. */}
            {detail !== undefined && (
              <dd className="text-right font-medium tabular-nums">{detail}</dd>
            )}
          </div>
        ))}
      </dl>
    </AdminDashboardCard>
  );
}

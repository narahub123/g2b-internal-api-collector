import { loadWorkRelations, WorkRelationLinks } from "@/_pages/admin/g2b/ui/WorkRelationLinks";
import { DetailNavigation } from "@/shared/ui/g2b/DetailNavigation";
import { loadAttachmentPreviewLookup } from "@/_pages/admin/g2b/ui/attachment-preview-data";
import { AttachmentJobsSection } from "@/_pages/admin/g2b/ui/AttachmentJobsSection";
import { CollectionDetailActions } from "@/_pages/admin/g2b/ui/CollectionDetailActions";
import { noticePath, priorSpecPath } from "@/_pages/admin/config/routes";
import { notFound } from "next/navigation";
import { getG2bRepository } from "@/server/g2b/repository";
import { OrderPlanDetail } from "@/entities/order-plan/ui/OrderPlanDetail";
import { orderPlanNoticeReferences, orderPlanPriorSpecNumbers } from "@/entities/order-plan/model/order-plan";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { RecollectButton } from "@/features/collect-g2b/ui/RecollectButton";
import { UncollectedBadge } from "@/shared/ui/g2b/UncollectedBadge";

/**
 * 저장된 발주계획과 연결된 업무를 표시하고, 미수집 계획에는 최초 수집 동작을 제공한다.
 * @throws 발주계획번호가 정규화된 형식과 일치하지 않으면 404 처리한다. 저장소 조회 오류는 호출자에 전달한다.
 */
export async function OrderPlanDetailPage({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;
  if (g2bNumber(number) !== number) notFound();
  const repository = getG2bRepository();
  const plan = await repository.findOrderPlan(number);
  const previewLookup = plan && await loadAttachmentPreviewLookup({ section: "order-plans", number, revision: "" });

  // 기존 원본의 표시 순서를 유지하고 확인된 역방향 관계를 뒤에 추가한다.
  const relations = plan ? await loadWorkRelations({ section: "order-plans", number }) : [];
  const references = plan && orderPlanNoticeReferences(plan, [
    ...await repository.findNoticesForOrderPlan(number),
    ...relations.flatMap((relation) => relation.section === "notices" && relation.available && relation.revision
      ? [{ number: relation.number, revision: relation.revision }] : []),
  ]);
  // 기존 관계 필드의 목적지는 추가 링크에서 제외한다.
  const existingPaths = plan && references ? [
    ...references.map(noticePath),
    ...orderPlanPriorSpecNumbers(plan).map(priorSpecPath),
  ] : [];

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {/* 앱 내부의 직전 탐색 기록이 확인되면 이전 페이지 버튼을 제공한다. */}
      <DetailNavigation />
      <h1 className="sr-only">발주계획</h1>
      {plan && references ? (
        <OrderPlanDetail
          previewLookup={previewLookup || undefined}
          plan={plan}
          notices={references}
          supplementalRelations={<WorkRelationLinks inline relations={relations} existingPaths={existingPaths} />}
          noticePath={noticePath}
          priorSpecPath={priorSpecPath}
          actions={
            <CollectionDetailActions section="order-plans" records={[plan]}>
              <RecollectButton endpoint={`/api/order-plans/${encodeURIComponent(number)}`} compact />
            </CollectionDetailActions>
          }
        />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl border bg-card p-5">
          <p className="wrap-anywhere">
            발주계획 <UncollectedBadge /> {number}의 상세를 아직 수집하지 않았습니다.
          </p>
          <RecollectButton
            endpoint={`/api/order-plans/${encodeURIComponent(number)}`}
            initial
          />
        </div>
      )}
      {plan && <AttachmentJobsSection owner={{ section: "order-plans", number, revision: "" }} />}
    </div>
  );
}

import { loadWorkRelations, WorkRelationLinks } from "@/_pages/admin/g2b/ui/WorkRelationLinks";
import { getPriorSpecOrderPlanNumber } from "@/entities/prior-spec/model/prior-spec";
import { DetailNavigation } from "@/shared/ui/g2b/DetailNavigation";
import { loadAttachmentPreviewLookup } from "@/_pages/admin/g2b/ui/attachment-preview-data";
import { AttachmentJobsSection } from "@/_pages/admin/g2b/ui/AttachmentJobsSection";
import { CollectionDetailActions } from "@/_pages/admin/g2b/ui/CollectionDetailActions";
import { ADMIN_G2B_PATH, orderPlanPath } from "@/_pages/admin/config/routes";
import { notFound } from "next/navigation";
import { getG2bRepository } from "@/server/g2b/repository";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { PriorSpecDetail } from "@/entities/prior-spec/ui/PriorSpecDetail";
import { RecollectButton } from "@/features/collect-g2b/ui/RecollectButton";
import { UncollectedBadge } from "@/shared/ui/g2b/UncollectedBadge";

/**
 * 저장된 사전규격과 연결된 발주계획을 표시하고, 미수집 건에는 최초 수집 동작을 제공한다.
 * 요청받은 사전규격등록번호를 검증하고 저장된 상세 정보와 첨부파일 미리보기 정보를 조회한다.
 * 수집된 사전규격의 추가 연관 업무를 조회하여 기존 상세 카드 내부에 표시한다.
 * 수집 여부에 따라 기존 재수집 또는 최초 수집 동작을 제공한다.
 * 수집된 사전규격에는 첨부파일 작업 현황을 함께 표시한다.
 * @param props 관리자 사전규격 상세 페이지의 경로 매개변수.
 * @param props.params 사전규격등록번호를 포함하는 비동기 경로 매개변수.
 * @returns 사전규격 상세 또는 최초 수집 안내를 포함하는 관리자 페이지.
 * @throws 사전규격등록번호가 정규화된 형식과 일치하지 않으면 404 처리한다. 저장소 조회 오류는 호출자에 전달한다.
 */
export async function PriorSpecDetailPage({
  params,
}: {
  // 상세 페이지 경로에서 전달받은 사전규격등록번호를 제공한다.
  params: Promise<{ number: string }>;
}) {
  // 비동기 경로 매개변수가 준비될 때까지 기다린 후 사전규격등록번호를 가져온다.
  const { number } = await params;

  // 요청받은 번호가 정규화된 업무 번호 형식과 일치하지 않으면 상세 조회를 중단하고 404 처리한다.
  if (g2bNumber(number) !== number) notFound();

  // 저장된 나라장터 업무 데이터를 조회할 공용 저장소를 가져온다.
  const repository = getG2bRepository();

  // 요청받은 사전규격등록번호에 해당하는 저장된 상세 정보를 조회한다.
  const spec = await repository.findPriorSpec(number);

  // 수집된 사전규격에 대해서만 첨부파일 미리보기 정보를 조회한다.
  const previewLookup = spec && await loadAttachmentPreviewLookup({ section: "prior-specs", number, revision: "" });

  // 발주계획 원본 필드에서 이미 표시하는 링크를 보존하고 추가 관계를 조회한다.
  const planNumber = spec && getPriorSpecOrderPlanNumber(spec);

  // 수집된 사전규격의 추가 연관 업무를 조회하고 미수집 상태에서는 빈 목록을 사용한다.
  const relations = spec ? await loadWorkRelations({ section: "prior-specs", number }) : [];

  // 원본의 발주계획 필드와 겹치지 않는 링크를 표시한다.
  // 기존 상세 카드 내부에 삽입할 수 있도록 별도 카드가 없는 목록 형태로 구성한다.
  // 표시 가능한 추가 연관 업무가 없으면 공통 컴포넌트에서 빈 표시 결과를 반환한다.
  const supplementalRelations = WorkRelationLinks({
    inline: true,
    relations,
    existingPaths: planNumber ? [orderPlanPath(planNumber)] : [],
  });

  // 목록 이동 영역과 수집 여부에 따른 상세 화면 및 첨부파일 작업 현황을 반환한다.
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {/* 관리자 상세에서도 공통 이동 버튼으로 해당 관리자 업무 목록에 연결한다. */}
      <DetailNavigation listHref={`${ADMIN_G2B_PATH}/prior-specs`} />
      {/* 화면 낭독기에서 현재 업무의 페이지 제목을 확인할 수 있도록 제공한다. */}
      <h1 className="sr-only">사전규격</h1>
      {/* 저장된 상세 정보의 존재 여부에 따라 상세 화면 또는 최초 수집 안내를 표시한다. */}
      {spec ? (
        <PriorSpecDetail
          previewLookup={previewLookup || undefined}
          spec={spec}
          orderPlanPath={orderPlanPath}
          supplementalRelations={supplementalRelations}
          actions={
            // 수집된 사전규격의 기존 관리자 동작과 재수집 버튼을 제공한다.
            <CollectionDetailActions section="prior-specs" records={[spec]}>
              <RecollectButton endpoint={`/api/prior-specs/${encodeURIComponent(number)}`} compact />
            </CollectionDetailActions>
          }
        />
      ) : (
        // 미수집 사전규격은 상세 데이터 대신 수집 상태와 최초 수집 동작을 제공한다.
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl border bg-card p-5">
          {/* 현재 사전규격등록번호와 미수집 상태를 표시한다. */}
          <p className="wrap-anywhere">
            사전규격 <UncollectedBadge /> {number}의 상세를 아직 수집하지 않았습니다.
          </p>
          {/* 해당 사전규격등록번호를 대상으로 기존 최초 수집 동작을 제공한다. */}
          <RecollectButton
            endpoint={`/api/prior-specs/${encodeURIComponent(number)}`}
            initial
          />
        </div>
      )}
      {/* 수집된 사전규격에 대해서만 기존 첨부파일 작업 현황을 표시한다. */}
      {spec && <AttachmentJobsSection owner={{ section: "prior-specs", number, revision: "" }} />}
    </div>
  );
}

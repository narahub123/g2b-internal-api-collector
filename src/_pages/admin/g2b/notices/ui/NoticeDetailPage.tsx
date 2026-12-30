import { loadWorkRelations, WorkRelationLinks } from "@/_pages/admin/g2b/ui/WorkRelationLinks";
import { canLookUpBriefingParticipation } from "@/entities/notice/model/briefing-participation";
import { getNoticeRelationExclusionPaths } from "@/entities/notice/model/notice-display";
import { DetailNavigation } from "@/shared/ui/g2b/DetailNavigation";
import { loadAttachmentPreviewLookup } from "@/_pages/admin/g2b/ui/attachment-preview-data";
import { AttachmentJobsSection } from "@/_pages/admin/g2b/ui/AttachmentJobsSection";
import { CollectionDetailActions } from "@/_pages/admin/g2b/ui/CollectionDetailActions";
import { notFound } from "next/navigation";
import { getG2bRepository } from "@/server/g2b/repository";
import { getNoticeOrderPlanNumber } from "@/entities/order-plan/model/order-plan";
import {
  collectionDetailPaths,
  contractPath,
  contractRequestPath,
  noticePath,
  openingResultPath,
  orderPlanPath,
  priorSpecPath,
} from "@/_pages/admin/config/routes";
import type { NoticeKey } from "@/entities/notice";
import { NoticeDetail } from "@/entities/notice/ui/NoticeDetail";
import { RecollectButton } from "@/features/collect-g2b/ui/RecollectButton";
import { NoticeBriefingDialog } from "@/features/notice-briefing/NoticeBriefingDialog";
import { noticeRunJobLabels } from "@/_pages/admin/g2b/ui/notice-run-status";
import { CollectionFailureDetails } from "@/_pages/admin/g2b/ui/CollectionFailureDetails";

/**
 * 저장된 공고와 연결 가능한 발주계획을 조회하고 관리자 상세 경로를 본문에 전달한다.
 * 참가조회 대상 공고에는 현장설명일시 값 옆에 공통 조회 Dialog를 제공한다.
 * @param props Next.js에서 전달한 공고번호와 차수.
 * 기간 수집에만 등록된 공고는 식별 정보와 최근 수집 상태를 표시한다.
 * @throws 저장 상세와 기간 수집 기록이 모두 없으면 404를 반환하고, 조회 오류는 호출자에 전달한다.
 */
export async function NoticeDetailPage({ params }: { params: Promise<NoticeKey> }) {
  const repository = getG2bRepository();
  const key = await params;
  const notice = await repository.find(key);
  const failure = await repository.collectionAttempts.latestNoticeFailure(key.number, key.revision);
  if (!notice) {
    const target = await repository.noticeQueue.findRunNotice(key.number, key.revision);
    if (!target) notFound();
    return (
      <div className="grid min-w-0 gap-6">
        {/* 앱 내부의 직전 탐색 기록이 확인되면 이전 페이지 버튼을 제공한다. */}
        <DetailNavigation />
        <section className="space-y-3 rounded-lg border bg-card p-4">
          <h1 className="text-xl font-semibold">{target.title || "공고명 미확인"}</h1>
          <p className="text-sm">공고번호 {target.number} · 차수 {target.revision}</p>
          <p className="text-sm">수집 상태 {noticeRunJobLabels[target.status]}</p>
          {target.status === "failed" && (
            <>
              {(failure?.error || target.error) && (
                <p className="text-sm text-destructive">{failure?.error || target.error}</p>
              )}
              {failure?.diagnostics && <CollectionFailureDetails diagnostics={failure.diagnostics} />}
              <RecollectButton endpoint="/api/notices" requestBody={{ ...key, methodCode: target.methodCode }} refreshOnError />
            </>
          )}
        </section>
      </div>
    );
  }

  const previewLookup = await loadAttachmentPreviewLookup({ section: "notices", ...key });
  const number = notice.orderPlanNumber ?? getNoticeOrderPlanNumber(notice.payload);
  const orderPlanNumber =
    number && (await repository.findOrderPlan(number)) ? number : undefined;
  // 수집한 업무 관계와 기존 상세에서 제공하는 관계를 비교한다.
  const relations = await loadWorkRelations({ section: "notices", ...key });
  // 공통 표시 정책으로 결정한 제외 대상을 관리자 상세 주소로 변환한다.
  const existingPaths = getNoticeRelationExclusionPaths(notice, orderPlanNumber,
    /**
     * 보충 관계 비교에 사용할 관리자 경로를 생성한다.
     * @param section 공고에서 참조하는 업무 유형.
     * @param reference 해당 업무의 번호와 차수.
     * @returns 관리자 상세 경로.
     */
    (section, reference) => collectionDetailPaths[section](reference));
  // 이미 묶음 조회한 관련 공고는 원본을 다시 읽지 않고 링크 여부를 정한다.
  const relatedNotices = new Map(relations.filter(({ section }) => section === "notices")
    .map((relation) => [noticePath({ number: relation.number, revision: relation.revision ?? "" }), relation.available]));
  // 저장된 개찰결과는 입찰진행현황의 표시 여부와 관계없이 연관정보에 제공한다.
  // 추가 항목이 없으면 공고 상세에 새 관계 영역을 만들지 않는다.
  const supplementalRelations = WorkRelationLinks({ inline: true, relations, existingPaths });
  // 일반 사용자 상세와 같은 원본 조건을 충족할 때 기존 Dialog를 현장설명일시 옆에 연결한다.
  const briefingParticipationAction = canLookUpBriefingParticipation(notice)
    ? <NoticeBriefingDialog key={`${key.number}/${key.revision}`} {...key} />
    : undefined;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {/* 앱 내부의 직전 탐색 기록이 확인되면 이전 페이지 버튼을 제공한다. */}
      <DetailNavigation />
      {failure && (
        <section aria-label="최근 수집 실패" className="rounded-lg border bg-card p-4">
          <p className="text-sm text-destructive">{failure.error || "최근 수집에 실패했습니다."}</p>
          {failure.diagnostics && <CollectionFailureDetails diagnostics={failure.diagnostics} />}
        </section>
      )}
      <NoticeDetail
        previewLookup={previewLookup}
        notice={notice}
        // 분류 목록의 링크는 현재 공고에서 저장된 상세에만 부여한다.
        loadOpeningResults={() => repository.listOpeningResults(key)}
        briefingParticipationAction={briefingParticipationAction}
        orderPlanNumber={orderPlanNumber}
        supplementalRelations={supplementalRelations}
        links={{
          contractPath,
          contractRequestPath,
          /** 기존 원본 링크의 대상이 수집되었으면 관리자 상세로 이동한다. */
          noticePath: async (reference) => {
            // 관계 저장 실패로 조회 결과에 없을 때 기존 저장소 확인을 사용한다.
            const href = noticePath(reference);
            const available = relatedNotices.get(href) ?? Boolean(await repository.findUsableNotice(reference));
            return available ? href : undefined;
          },
          openingResultPath,
          orderPlanPath,
          priorSpecPath,
        }}
        renderActions={(input) => (
          <CollectionDetailActions section="notices" records={[notice]}>
            <RecollectButton endpoint="/api/notices" requestBody={input} compact refreshOnError />
          </CollectionDetailActions>
        )}
      />
      <AttachmentJobsSection owner={{ section: "notices", ...key }} />
    </div>
  );
}

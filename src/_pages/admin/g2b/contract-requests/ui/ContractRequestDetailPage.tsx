import {
  loadWorkRelations,
  WorkRelationLinks,
} from "@/_pages/admin/g2b/ui/WorkRelationLinks";
import { DetailNavigation } from "@/shared/ui/g2b/DetailNavigation";
import { ADMIN_G2B_PATH } from "@/_pages/admin/config/routes";
import { CollectionDetailActions } from "@/_pages/admin/g2b/ui/CollectionDetailActions";
import { contractRequestApiPath } from "@/features/collect-g2b/api/routes";
import { notFound } from "next/navigation";
import {
  contractRequestRevision,
  type ContractRequestKey,
} from "@/entities/contract-request/model/contract-request";
import { ContractRequestDetail } from "@/entities/contract-request/ui/ContractRequestDetail";
import { getG2bRepository } from "@/server/g2b/repository";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { RecollectButton } from "@/features/collect-g2b/ui/RecollectButton";
import { UncollectedBadge } from "@/shared/ui/g2b/UncollectedBadge";

/**
 * 저장된 계약요청과 품목을 표시하고, 미수집 요청에는 최초 수집 동작을 제공한다.
 * 요청받은 계약요청접수번호와 차수를 검증하고 저장된 계약요청을 조회한다.
 * 수집된 계약요청의 추가 연관 업무를 조회하여 기존 상세 카드 내부에 표시한다.
 * 수집 여부에 따라 기존 재수집 또는 최초 수집 동작을 제공한다.
 * @param props 관리자 계약요청 상세 페이지의 경로 매개변수.
 * @param props.params 계약요청접수번호와 차수를 포함하는 비동기 경로 매개변수.
 * @returns 계약요청 상세 또는 최초 수집 안내를 포함하는 관리자 페이지.
 * @throws 계약요청접수번호와 차수가 정규화된 형식과 일치하지 않으면 404 처리한다. 저장소 조회 오류는 호출자에 전달한다.
 */
export async function ContractRequestDetailPage({
  params,
}: {
  // 상세 페이지 경로에서 전달받은 계약요청접수번호와 차수를 제공한다.
  params: Promise<ContractRequestKey>;
}) {
  // 비동기 경로 매개변수가 준비될 때까지 기다린 후 계약요청 식별자를 가져온다.
  const key = await params;

  // 계약요청접수번호와 차수가 정규화된 형식과 일치하지 않으면 상세 조회를 중단하고 404 처리한다.
  if (
    g2bNumber(key.number) !== key.number ||
    contractRequestRevision(key.revision) !== key.revision
  )
    notFound();

  // 현재 계약요청 식별자에 해당하는 저장된 상세 정보를 공용 저장소에서 조회한다.
  const contractRequest = await getG2bRepository().findContractRequest(key);

  // 상세가 있는 업무의 관계만 조회하여 기존 상세 본문 내부에 제공한다.
  const relations = contractRequest
    ? await loadWorkRelations({ section: "contract-requests", ...key })
    : [];

  // 기존 상세에 없는 연관 업무의 이동 링크를 표시한다.
  // 기존 상세 카드 내부에 삽입할 수 있도록 별도 카드가 없는 목록 형태로 구성한다.
  // 표시 가능한 추가 연관 업무가 없으면 공통 컴포넌트에서 빈 표시 결과를 반환한다.
  const supplementalRelations = WorkRelationLinks({
    inline: true,
    relations,
  });

  // 목록 이동 영역과 수집 여부에 따른 계약요청 상세 또는 최초 수집 안내를 반환한다.
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {/* 관리자 상세에서도 공통 이동 버튼으로 해당 관리자 업무 목록에 연결한다. */}
      <DetailNavigation listHref={`${ADMIN_G2B_PATH}/contract-requests`} />
      {/* 화면 낭독기에서 현재 업무의 페이지 제목을 확인할 수 있도록 제공한다. */}
      <h1 className="sr-only">계약요청</h1>
      {/* 저장된 계약요청의 존재 여부에 따라 상세 화면 또는 최초 수집 안내를 표시한다. */}
      {contractRequest ? (
        <ContractRequestDetail
          contractRequest={contractRequest}
          supplementalRelations={supplementalRelations}
          actions={
            // 수집된 계약요청의 기존 관리자 동작과 재수집 버튼을 제공한다.
            <CollectionDetailActions
              section="contract-requests"
              records={[contractRequest]}
            >
              <RecollectButton endpoint={contractRequestApiPath(key)} compact />
            </CollectionDetailActions>
          }
        />
      ) : (
        // 미수집 계약요청은 상세 데이터 대신 수집 상태와 최초 수집 동작을 제공한다.
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl border bg-card p-5">
          {/* 현재 계약요청접수번호와 차수 및 미수집 상태를 표시한다. */}
          <p className="wrap-anywhere">
            계약요청 <UncollectedBadge /> {key.number} / {key.revision}의 상세를
            아직 수집하지 않았습니다.
          </p>
          {/* 해당 계약요청 식별자를 대상으로 기존 최초 수집 동작을 제공한다. */}
          <RecollectButton endpoint={contractRequestApiPath(key)} initial />
        </div>
      )}
    </div>
  );
}

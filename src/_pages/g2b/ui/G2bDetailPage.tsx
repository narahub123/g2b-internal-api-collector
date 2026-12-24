import { notFound } from "next/navigation";
import { contractRequestRevision } from "@/entities/contract-request/model/contract-request";
import { ContractRequestDetail } from "@/entities/contract-request/ui/ContractRequestDetail";
import { contractRevision } from "@/entities/contract/model/contract";
import { ContractDetail } from "@/entities/contract/ui/ContractDetail";
import { isMockNotice } from "@/entities/notice/model/notice-detail";
import { canLookUpBriefingParticipation } from "@/entities/notice/model/briefing-participation";
import { NoticeDetail } from "@/entities/notice/ui/NoticeDetail";
import { NoticeBriefingDialog } from "@/features/notice-briefing/NoticeBriefingDialog";
import { openingResultNoticeKey } from "@/entities/opening-result/model/opening-result-display";
import { openingResultHeader } from "@/entities/opening-result/model/opening-result-header";
import { OpeningResultDetail } from "@/entities/opening-result/ui/OpeningResultDetail";
import { getNoticeOrderPlanNumber, orderPlanNoticeReferences, orderPlanPriorSpecNumbers } from "@/entities/order-plan/model/order-plan";
import { OrderPlanDetail } from "@/entities/order-plan/ui/OrderPlanDetail";
import { getRelatedNoticeKeys } from "@/entities/notice/model/notice-display";
import { getNoticePriorSpecNumber, getPriorSpecOrderPlanNumber } from "@/entities/prior-spec/model/prior-spec";
import { PriorSpecDetail } from "@/entities/prior-spec/ui/PriorSpecDetail";
import { getG2bRepository } from "@/server/g2b/repository";
import { loadWorkRelations } from "@/server/g2b/repository/load-work-relations";
import { WorkRelationLinks } from "@/shared/ui/g2b/WorkRelationLinks";
import type { CollectionSection } from "@/server/g2b/repository/collection-attempts";
import { G2B_SECTIONS } from "@/shared/config/g2b-sections";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import type { CollectionSearchParams } from "@/shared/model/g2b/collection-list-query";
import type { NumberWithRevision } from "@/shared/lib/g2b/revision-route";
import { DetailNavigation } from "@/shared/ui/g2b/DetailNavigation";
import { userDetailPath, userListReturnHref } from "../config/routes";

async function savedNoticePaths(keys: NumberWithRevision[]) {
  const repository = getG2bRepository();
  const references = new Map(keys.map((key) => [userDetailPath("notices", key), key]));
  const paths = new Set<string>();
  await Promise.all(Array.from(references, async ([href, key]) => {
    const notice = await repository.find(key);
    if (notice && !isMockNotice(notice)) paths.add(href);
  }));
  return (key: NumberWithRevision) => {
    const href = userDetailPath("notices", key);
    return paths.has(href) ? href : undefined;
  };
}

/**
 * 사용자 상세의 저장 원본과 기존 표시 경로를 구하고 업무별 연관 정보 목록을 전달한다.
 * @param section 표시할 나라장터 업무.
 * @param key 해당 업무의 번호와 상세 차수. 차수 없는 업무에서는 생략한다.
 * @returns 저장 원본과 열 수 있는 연관 업무를 표시하는 상세 본문.
 * @throws 식별자가 유효하지 않거나 원본이 없거나 모의공고 상세를 요청하면 404 처리한다. 원본 조회 오류는 호출자에게 전달한다.
 */
async function loadDetail(section: CollectionSection, { number, revision = "" }: {
  number: string;
  revision?: string;
}) {
  if (g2bNumber(number) !== number) notFound();
  const repository = getG2bRepository();
  const key = { number, revision };
  const orderPlanPath = async (number: string) => (await repository.findOrderPlan(number))
    ? userDetailPath("order-plans", { number, revision: "" })
    : undefined;
  const priorSpecPath = async (number: string) => (await repository.findPriorSpec(number))
    ? userDetailPath("prior-specs", { number, revision: "" })
    : undefined;

  /**
   * 기존 원본 필드에 추가할 연관 업무 링크를 저장된 관계에서 준비한다.
   * @param existingPaths 원본에서 이미 제공하는 주소 중 연관 정보에서 제외할 주소.
   * @returns 사용자 상세로 연결하는 목록 또는 표시할 항목이 없거나 관계 조회에 실패했을 때 null.
   * @throws 공용 DB 연결을 구성할 수 없는 경우.
   */
  async function supplementalRelationsFor(existingPaths: string[] = []) {
    // 업무별 저장 원본을 확인한 뒤 대상의 상세 접근 가능 여부까지 함께 읽는다.
    const relations = await loadWorkRelations({ section, ...key }, { excludeMockNotices: true });
    // 빈 결과는 기존 상세가 빈 연관 정보 영역을 펼치지 않도록 목록 함수에서 즉시 계산한다.
    return WorkRelationLinks({ inline: true, relations, existingPaths, detailPath: userDetailPath });
  }

  switch (section) {
    case "order-plans": {
      const plan = await repository.findOrderPlan(number);
      if (!plan) notFound();
      // 공통 본문의 링크 함수는 동기이므로 연결된 공고의 저장 여부를 먼저 조회한다.
      const notices = orderPlanNoticeReferences(plan, await repository.findNoticesForOrderPlan(number));
      const noticePath = await savedNoticePaths(notices);
      // 사전규격과 입찰공고 원본 필드가 이미 제공하는 경로를 추가 목록에서 제외한다.
      const existingPaths = [
        ...notices.map(
          /**
           * 기존 발주계획의 공고 참조를 상세 주소로 변환한다.
           * @param reference 기존 입찰공고 번호와 차수.
           * @returns 중복 제거에 사용할 사용자 공고 상세 주소.
           */
          (reference) => userDetailPath("notices", reference),
        ),
        ...orderPlanPriorSpecNumbers(plan).map(
          /**
           * 기존 발주계획의 사전규격 참조를 상세 주소로 변환한다.
           * @param reference 기존 사전규격번호.
           * @returns 중복 제거에 사용할 사용자 사전규격 상세 주소.
           */
          (reference) => userDetailPath("prior-specs", { number: reference, revision: "" }),
        ),
      ];
      // 기존 연관 정보 아코디언 안에서 원본 필드 뒤에 추가 관계를 표시한다.
      return <OrderPlanDetail
        plan={plan}
        supplementalRelations={await supplementalRelationsFor(existingPaths)}
        notices={notices}
        priorSpecPath={priorSpecPath}
        noticePath={noticePath}
      />;
    }
    case "prior-specs": {
      const spec = await repository.findPriorSpec(number);
      if (!spec) notFound();
      // 원본 발주계획 필드와 같은 주소는 추가 관계 목록에서 제외한다.
      const planNumber = getPriorSpecOrderPlanNumber(spec);
      // 원본이 발주계획을 참조할 때만 중복 제외 대상을 전달한다.
      return <PriorSpecDetail
        spec={spec}
        orderPlanPath={orderPlanPath}
        supplementalRelations={await supplementalRelationsFor(
          planNumber ? [userDetailPath("order-plans", { number: planNumber, revision: "" })] : [],
        )}
      />;
    }
    case "contract-requests": {
      if (contractRequestRevision(revision) !== revision) notFound();
      const contractRequest = await repository.findContractRequest(key);
      if (!contractRequest) notFound();
      // 저장된 계약요청에 연결 가능한 업무가 있으면 기존 상세 카드 안에 표시한다.
      return <ContractRequestDetail
        contractRequest={contractRequest}
        supplementalRelations={await supplementalRelationsFor()}
      />;
    }
    case "contracts": {
      if (contractRevision(revision) !== revision) notFound();
      const contract = await repository.findContract(key);
      if (!contract) notFound();
      // 저장된 계약현황에 연결 가능한 업무가 있으면 기존 상세 카드 안에 표시한다.
      return <ContractDetail contract={contract} supplementalRelations={await supplementalRelationsFor()} />;
    }
    case "notices": {
      if (!/^\d{3}$/.test(revision)) notFound();
      const notice = await repository.find(key);
      if (!notice || isMockNotice(notice)) notFound();
      // 대상 공고의 사용자 상세에만 현장설명일시 옆의 Dialog 버튼을 전달한다.
      const briefingParticipationAction = canLookUpBriefingParticipation(notice)
        ? <NoticeBriefingDialog key={`${number}/${revision}`} number={number} revision={revision} />
        : undefined;
      // 원본 필드와 중복을 확인할 발주계획 번호는 본문에 넘기는 값과 일치시킨다.
      const orderPlanNumber = notice.orderPlanNumber ?? getNoticeOrderPlanNumber(notice.payload);
      // 원본 사전규격 필드에서 제공하는 번호를 중복 제외에 사용한다.
      const priorSpecNumber = getNoticePriorSpecNumber(notice.payload);
      // 개찰결과는 입찰진행현황에도 표시되는 경우 연관정보에 함께 제공한다.
      const existingPaths = [
        ...getRelatedNoticeKeys(notice.payload).map(
          /**
           * 원본 관련공고 번호와 차수의 사용자 상세 주소를 얻는다.
           * @param reference 관련공고 식별자.
           * @returns 추가 목록에서 제외할 공고 상세 주소.
           */
          (reference) => userDetailPath("notices", reference),
        ),
        ...(notice.contracts ?? []).map(
          /**
           * 원본 계약 참조의 사용자 상세 주소를 얻는다.
           * @param reference 계약 식별자.
           * @returns 추가 목록에서 제외할 계약 상세 주소.
           */
          (reference) => userDetailPath("contracts", reference),
        ),
        ...(notice.contractRequests ?? []).map(
          /**
           * 원본 계약요청 참조의 사용자 상세 주소를 얻는다.
           * @param reference 계약요청 식별자.
           * @returns 추가 목록에서 제외할 계약요청 상세 주소.
           */
          (reference) => userDetailPath("contract-requests", reference),
        ),
        ...(orderPlanNumber ? [userDetailPath("order-plans", { number: orderPlanNumber, revision: "" })] : []),
        ...(priorSpecNumber ? [userDetailPath("prior-specs", { number: priorSpecNumber, revision: "" })] : []),
      ];
      // 공용 공고 상세가 공고 유형에 맞는 위치에 원본 정보와 추가 목록을 표시한다.
      return <NoticeDetail
        notice={notice}
        briefingParticipationAction={briefingParticipationAction}
        orderPlanNumber={orderPlanNumber}
        supplementalRelations={await supplementalRelationsFor(existingPaths)}
        links={{
          noticePath: async (reference) => {
            const related = await repository.findUsableNotice(reference);
            return related && !isMockNotice(related) ? userDetailPath("notices", reference) : undefined;
          },
          orderPlanPath,
          priorSpecPath,
          contractPath: async (reference) => (await repository.findContract(reference))
            ? userDetailPath("contracts", reference)
            : undefined,
          contractRequestPath: async (reference) => (await repository.findContractRequest(reference))
            ? userDetailPath("contract-requests", reference)
            : undefined,
          openingResultPath: async (reference) => (await repository.listOpeningResults(reference)).length
            ? userDetailPath("opening-results", reference)
            : undefined,
        }}
      />;
    }
    case "opening-results": {
      if (!/^\d{3}$/.test(revision)) notFound();
      const results = await repository.listOpeningResults(key);
      if (!results.length) notFound();
      const references = results.flatMap((result) => result.results.flatMap(({ query, detail }) => {
        const reference = openingResultNoticeKey(query, detail);
        return reference && (reference.number !== number || reference.revision !== revision) ? [reference] : [];
      }));
      const [notice, relatedNoticePath] = await Promise.all([repository.find(key), savedNoticePaths(references)]);
      const noticePath = (reference: NumberWithRevision) => {
        if (reference.number === number && reference.revision === revision) {
          return notice && !isMockNotice(notice) ? userDetailPath("notices", reference) : undefined;
        }
        return relatedNoticePath(reference);
      };
      // 현재 공고와 교차 공고 중 기존 본문에서 실제로 연결하는 주소만 중복 제외에 사용한다.
      const existingPaths = [key, ...references].flatMap(
        /**
         * 개찰결과의 원본 공고 참조에서 이동할 수 있는 주소만 선택한다.
         * @param reference 현재 공고 또는 개찰결과 원본이 가리키는 다른 공고 식별자.
         * @returns 중복 제외에 사용할 상세 주소 한 건 또는 연결할 수 없을 때 빈 배열.
         */
        (reference) => {
          // 기존 콜백의 저장 여부와 모의공고 제외 기준을 재사용한다.
          const href = noticePath(reference);
          // 주소가 있는 참조만 추가 목록에서 제외한다.
          return href ? [href] : [];
        },
      );
      // 개찰차수를 지정하지 않고 공고 번호와 차수의 전체 개찰결과 관계를 본문에 표시한다.
      return <OpeningResultDetail
        noticeKey={key}
        results={results}
        supplementalRelations={await supplementalRelationsFor(existingPaths)}
        noticePath={noticePath}
        {...openingResultHeader(notice, results)}
      />;
    }
  }
}

/**
 * 저장된 사용자 상세를 열고 직전 기록과 검증된 업무 목록에 각각 연결한다.
 * @param props 업무 유형, 상세 키 및 일반 업무 목록에서 전달한 복귀 조건.
 * @returns 상세 본문과 공통 이동 버튼이 있는 회원 화면.
 * @throws 식별자가 유효하지 않거나 자료가 없거나 모의공고 상세를 요청하면 404 처리하고, 저장소 오류는 호출자에 전달한다.
 */
export async function G2bDetailPage({ section, params, searchParams }: {
  section: CollectionSection;
  params: Promise<{ number: string; revision?: string }>;
  searchParams: Promise<CollectionSearchParams>;
}) {
  const [key, { from }] = await Promise.all([params, searchParams]);
  const detail = await loadDetail(section, key);

  return (
    <main className="mx-auto grid w-full min-w-0 max-w-6xl gap-6 px-4 py-8 sm:px-6">
      {/* 일반 업무 목록의 검색·필터·페이지 주소를 공통 이동 영역에 전달한다. */}
      <DetailNavigation listHref={userListReturnHref(section, from)} />
      {section !== "notices" && <h1 className="sr-only">{G2B_SECTIONS[section]}</h1>}
      {detail}
    </main>
  );
}

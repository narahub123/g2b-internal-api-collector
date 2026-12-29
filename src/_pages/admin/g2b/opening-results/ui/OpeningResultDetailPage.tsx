import {
  loadWorkRelations,
  WorkRelationLinks,
} from "@/_pages/admin/g2b/ui/WorkRelationLinks";
import { DetailNavigation } from "@/shared/ui/g2b/DetailNavigation";
import { CollectionDetailActions } from "@/_pages/admin/g2b/ui/CollectionDetailActions";
import { noticePath } from "@/_pages/admin/config/routes";
import { openingResultApiPath } from "@/features/collect-g2b/api/routes";
import { notFound } from "next/navigation";
import { etcNoticeDetail } from "@/entities/notice/model/notice-detail";
import type { NoticeKey } from "@/entities/notice/model/types";
import { getG2bRepository } from "@/server/g2b/repository";
import { openingResultQueries } from "@/entities/opening-result/model/opening-result";
import { OpeningResultDetail } from "@/entities/opening-result/ui/OpeningResultDetail";
import { g2bNumber } from "@/shared/model/g2b/g2b-number";
import { openingResultHeader } from "@/entities/opening-result/model/opening-result-header";
import { RecollectButton } from "@/features/collect-g2b/ui/RecollectButton";
import { BusinessBadge } from "@/shared/ui/g2b/BusinessBadge";
import { UncollectedBadge } from "@/shared/ui/g2b/UncollectedBadge";

/**
 * 공고와 차수별 개찰결과를 조회해 상세 및 연결된 공고로 돌아가는 링크를 구성한다.
 * 요청받은 공고번호와 차수를 검증하고 저장된 공고 및 개찰결과를 조회한다.
 * 조회 결과를 이용해 상세 제목과 업무구분을 결정한다.
 * 수집된 개찰결과의 추가 연관 업무는 기존 상세 카드 내부에 표시한다.
 * 수집 여부에 따라 기존 재수집 또는 최초 수집 동작을 제공한다.
 * @param props 관리자 개찰결과 상세 페이지의 경로 매개변수.
 * @param props.params 입찰공고번호와 차수를 포함하는 비동기 경로 매개변수.
 * @returns 개찰결과 상세 또는 최초 수집 안내를 포함하는 관리자 페이지.
 * @throws 공고번호나 차수가 유효하지 않거나, 저장 결과와 조회 가능한 공고가 모두 없으면 404 처리한다. 저장소 조회 오류는 호출자에 전달한다.
 */
export async function OpeningResultDetailPage({
  params,
}: {
  params: Promise<NoticeKey>;
}) {
  // 비동기 경로 매개변수가 준비될 때까지 기다린 후 입찰공고 식별자를 가져온다.
  const key = await params;

  // 공고번호가 정규화된 형식과 일치하지 않거나 차수가 세 자리 숫자가 아니면 404 처리한다.
  if (g2bNumber(key.number) !== key.number || !/^\d{3}$/.test(key.revision))
    notFound();

  // 저장된 나라장터 업무 데이터를 조회할 공용 저장소를 가져온다.
  const repository = getG2bRepository();

  // 현재 입찰공고 식별자에 대응하는 저장된 공고를 조회한다.
  const notice = await repository.find(key);

  // 현재 입찰공고에 대응하는 저장된 개찰차수별 결과를 조회한다.
  const results = await repository.listOpeningResults(key);

  // 제외 유형을 판단할 때도 통합 상세의 기존 연계기관 예외를 유지한다.
  const listApplies = notice && !notice.documents?.mas &&
    (!etcNoticeDetail(notice.payload) || notice.documents?.linkedInstitution);
  // 저장된 결과가 없어도 공통 목록 수집 대상 공고는 최초 수집 화면을 제공한다.
  if (
    !results.length &&
    (!notice || (!listApplies && !openingResultQueries(notice.payload).length))
  )
    notFound();

  // 연결 공고와 저장된 개찰결과를 이용해 상세 제목, 업무구분 및 원본 이동 정보를 구성한다.
  const header = openingResultHeader(notice, results);

  // 상세가 있는 업무의 관계만 조회하여 기존 상세 본문 내부에 제공한다.
  const relations = results.length
    ? await loadWorkRelations({ section: "opening-results", ...key })
    : [];

  // 기존 상세에 없는 연관 업무의 이동 링크를 표시한다.
  // 기존 입찰공고 링크와 중복되는 관계는 제외하고 상세 카드 내부에 삽입할 목록으로 구성한다.
  // 표시 가능한 추가 연관 업무가 없으면 공통 컴포넌트에서 빈 표시 결과를 반환한다.
  const supplementalRelations = WorkRelationLinks({
    inline: true,
    relations,
    existingPaths: [noticePath(key)],
  });

  // 목록 이동 영역과 수집 여부에 따른 개찰결과 상세 또는 최초 수집 안내를 반환한다.
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {/* 앱 내부의 직전 탐색 기록이 확인되면 이전 페이지 버튼을 제공한다. */}
      <DetailNavigation />
      {/* 화면 낭독기에서 현재 업무의 페이지 제목을 확인할 수 있도록 제공한다. */}
      <h1 className="sr-only">개찰결과</h1>
      {/* 저장된 개찰결과의 존재 여부에 따라 상세 화면 또는 최초 수집 안내를 표시한다. */}
      {results.length ? (
        <OpeningResultDetail
          noticeKey={key}
          noticePath={noticePath}
          supplementalRelations={supplementalRelations}
          actions={
            // 수집된 개찰결과의 기존 관리자 동작과 재수집 버튼을 제공한다.
            <CollectionDetailActions
              section="opening-results"
              records={results}
            >
              <RecollectButton endpoint={openingResultApiPath(key)} requestBody={{ includeList: "true" }} refreshOnError compact />
            </CollectionDetailActions>
          }
          results={results}
          {...header}
        />
      ) : (
        // 미수집 개찰결과는 상세 데이터 대신 수집 상태와 최초 수집 동작을 제공한다.
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl border bg-card p-5">
          {/* 현재 개찰결과의 업무구분과 미수집 상태를 표시한다. */}
          <p className="wrap-anywhere">
            개찰결과 <BusinessBadge business={header.business} />{" "}
            <UncollectedBadge /> 이 공고의 개찰결과 상세를 아직 수집하지 않았습니다.
          </p>
          {/* 해당 입찰공고 식별자를 대상으로 기존 최초 수집 동작을 제공한다. */}
          <RecollectButton endpoint={openingResultApiPath(key)} requestBody={{ includeList: "true" }} refreshOnError initial />
        </div>
      )}
    </div>
  );
}

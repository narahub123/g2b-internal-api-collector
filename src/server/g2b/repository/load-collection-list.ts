import { noticeListHref, parseNoticeListQuery } from "@/entities/notice/model/notice-list-query";
import { collectionListHref, type CollectionListQuery, type CollectionSearchParams } from "@/shared/model/g2b/collection-list-query";
import { parsePriorSpecListQuery } from "@/entities/prior-spec/model/prior-spec-list-query";
import { parseOpeningResultListQuery } from "@/entities/opening-result/model/opening-result-list-query";
import { parseContractListQuery } from "@/entities/contract/model/contract-list-query";
import { orderPlanListHref, parseOrderPlanListQuery } from "@/entities/order-plan/model/order-plan-list-query";
import { contractRequestListHref, parseContractRequestListQuery } from "@/entities/contract-request/model/contract-request-list-query";
import { getG2bRepository } from "./index";
import type { CollectionSection } from "./collection-attempts";

/**
 * 업무별 URL 조건을 검증하고 저장소에서 목록 페이지와 필터 선택지를 조회한다.
 * @param section 조회할 나라장터 업무.
 * @param params 검색·정렬·페이지를 검증하기 전의 URL 조건.
 * @param fixedStatus URL에 관계없이 조회할 수집 상태. 생략하면 검증된 URL 조건을 사용한다.
 * @param noticeOptions 입찰공고의 모의공고 제외 여부와 이력 필드를 생략할 공개 조회 여부.
 * @returns 업무별 목록 조회 결과와 필터 선택지 및 목록 링크 생성 함수.
 * @throws DB에서 목록이나 필터 선택지를 조회하지 못한 경우.
 */
export async function loadCollectionList<Public extends boolean = false>(
  section: CollectionSection,
  params: CollectionSearchParams,
  fixedStatus?: CollectionListQuery["status"],
  noticeOptions?: { excludeMockNotices?: boolean; publicView?: Public },
) {
  const attempts = getG2bRepository().collectionAttempts;
  const withStatus = (query: CollectionListQuery) => fixedStatus ? { ...query, status: fixedStatus } : query;
  if (section === "prior-specs" || section === "opening-results" || section === "contracts") {
    const [list, parse] = ({
      "prior-specs": [attempts.priorSpecList, parsePriorSpecListQuery],
      "opening-results": [attempts.openingResultList, parseOpeningResultListQuery],
      contracts: [attempts.contractList, parseContractListQuery],
    } as const)[section];
    const businesses = await list.businesses();
    const query = withStatus(parse(params, businesses));
    return { section, businesses, query, result: await list.page(query), href: collectionListHref } as const;
  }
  if (section === "contract-requests") {
    const businesses = await attempts.contractRequestList.businesses();
    const query = withStatus(parseContractRequestListQuery(params, businesses));
    return { section, businesses, query, result: await attempts.contractRequestList.page(query), href: contractRequestListHref } as const;
  }
  if (section === "order-plans") {
    const businesses = await attempts.orderPlanList.businesses();
    const query = withStatus(parseOrderPlanListQuery(params, businesses));
    return { section, businesses, query, result: await attempts.orderPlanList.page(query), href: orderPlanListHref } as const;
  }
  // 현재 목록의 공개 범위로 지역 선택지를 한 번 읽는다.
  const regions = await attempts.noticeList.regions(noticeOptions);
  // 같은 공개 범위에서 업무구분 선택지를 준비한다.
  const businesses = await attempts.noticeList.businesses(noticeOptions);
  // 현재 목록에서 노출할 저장 통화를 조회하여 화면과 URL 검증에 같이 사용한다.
  const currencies = await attempts.noticeList.currencies(noticeOptions);
  // 화면에 제공한 선택지로 URL의 지역·업무구분·통화 값을 검증한다.
  const query = withStatus(parseNoticeListQuery(params, regions, businesses, currencies));
  // 검증에 사용한 지역 선택지를 목록에도 전달해 시·도 확장에 재사용한다.
  const result = await attempts.noticeList.page(query, { ...noticeOptions, regionOptions: regions });
  // 기존 화면 데이터 형식과 페이지 링크 함수를 유지한다.
  return { section, regions, businesses, currencies, query, result, href: noticeListHref } as const;
}

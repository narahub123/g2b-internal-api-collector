import { isDeepStrictEqual } from "node:util";
import { noticeDetail, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import { sortDate } from "./collection-list-query";

// 업종 조건과 물품 조건에서 원본 맵의 속성을 읽는 데 사용하는 형식이다.
type Source = Record<string, unknown>;

/**
 * 공고의 선택 목록에서 유효한 레코드만 읽는다.
 * @param value 업무별 원본 목록.
 * @returns 레코드 배열 또는 원본 목록이 없을 때 undefined.
 */
function rows(value: unknown): Source[] | undefined {
  // 누락된 목록은 빈 결과와 구분하고 행이 아닌 값은 조건으로 사용하지 않는다.
  return Array.isArray(value) ? value.filter((row): row is Source =>
    row !== null && typeof row === "object" && !Array.isArray(row)) : undefined;
}

/**
 * 원본 코드의 문자열과 선행 0을 보존한다.
 * @param value 원본 코드 또는 그룹 순번.
 * @returns 원본 문자열, 숫자 순번을 문자열로 표현한 값 또는 누락값.
 */
function code(value: unknown) {
  // 빈 문자열에는 비교할 코드가 없으며 숫자 순번에는 별도 패딩을 적용하지 않는다.
  return typeof value === "string" && value.trim() ? value :
    typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
}

/**
 * 순서와 중복이 의미 없는 식별자 목록을 비교에 사용할 형태로 만든다.
 * @param values 원본에서 추출한 코드 목록.
 * @returns 중복을 제거한 문자열 목록.
 */
function codes(values: unknown[]) {
  // 코드가 있는 항목만 비교 대상으로 사용하고 입력 순서에 영향받지 않도록 정렬한다.
  return [...new Set(values.map(code).filter((value): value is string => value !== null))].sort();
}

/**
 * 같은 조건 집합을 순서와 중복에 영향받지 않는 배열로 정리한다.
 * @param values 같은 논리 연산으로 결합하는 고정 형태의 조건 배열.
 * @returns 각 조건을 한 번씩 포함한 배열.
 */
function orderedConditions<T>(values: T[]): T[] {
  // 고정된 구조의 조건을 문자열로 비교하고 원래 구조로 복원한다.
  return [...new Set(values.map((value) => JSON.stringify(value)))].sort().map((value) => JSON.parse(value) as T);
}

/**
 * 허용업종을 제한업종에 연결하고 제한 행의 그룹 번호를 유지한다.
 * @param restrictions 제한업종 원본 행.
 * @param permissions 허용업종 원본 행.
 * @param privateNotice 민간 전용 행의 제한업종 키 사용 여부.
 * @returns 그룹 간 OR, 그룹 내 제한 조건 AND, 조건의 허용업종 OR을 나타내는 그룹 목록.
 */
function licenseGroups(restrictions: Source[] | undefined, permissions: Source[] | undefined, privateNotice: boolean) {
  // 제한 목록이 없거나 허용 목록만 있는 경우에도 원본이 제공한 관계를 보존한다.
  if (!restrictions && !permissions) return null;
  // 그룹 번호별로 아직 결합하지 않은 제한업종 조건을 보관한다.
  const groups = new Map<string | null, { restricted: string | null; permitted: string[] | null }[]>();
  // 허용업종 원본은 제한 코드별로 묶어 같은 코드의 제한 행에 재사용한다.
  const permissionsByCode = new Map<string | null, (string | null)[]>();
  for (const permission of permissions ?? []) {
    // 허용 코드가 없는 행도 원본에 연결 관계가 있었다는 사실을 보존한다.
    const restricted = code(permission.bidLmtUntyCd);
    const alternatives = permissionsByCode.get(restricted) ?? [];
    alternatives.push(code(permission.bidPrmsIntpCd));
    permissionsByCode.set(restricted, alternatives);
  }
  // 허용 목록에만 존재하는 관계를 식별할 제한 코드를 모은다.
  const matched = new Set<string>();
  // 일반·민간 레코드에서 각각 업무에 해당하는 제한 코드를 읽는다.
  for (const restriction of restrictions ?? []) {
    // 그룹 번호와 제한업종 코드가 없는 경우에는 누락값을 그대로 보존한다.
    const group = code(restriction.lmtGupSqno);
    const restricted = code(restriction.bidLmtUntyCd ?? (privateNotice ? restriction.sbxBidLmtUntyCd : undefined));
    // 허용 목록은 제한업종 코드로 조인하며 누락된 제한 코드끼리는 연결하지 않는다.
    const permitted = permissions ? codes((restricted === null ? undefined : permissionsByCode.get(restricted)) ?? []) : null;
    if (restricted !== null) matched.add(restricted);
    // 같은 그룹의 제한 행을 AND 조건으로 한곳에 저장한다.
    const conditions = groups.get(group) ?? [];
    conditions.push({ restricted, permitted });
    groups.set(group, conditions);
  }
  // 제한 행에 연결되지 않은 허용 관계도 보존하되 실제 그룹의 조건에는 편입하지 않는다.
  const unlinkedPermissions = permissions ? [...permissionsByCode].filter(([restricted]) =>
    restricted === null || !matched.has(restricted)).map(([restricted, permitted]) =>
    ({ restricted, permitted: codes(permitted) })) : null;
  // 목록의 원본 순서가 바뀌어도 논리 조건이 같으면 같은 값을 반환한다.
  return { anyOf: orderedConditions([...groups].map(([group, conditions]) => ({
    group, allOf: orderedConditions(conditions),
  }))), unlinkedPermissions: unlinkedPermissions ? orderedConditions(unlinkedPermissions) : null };
}

/**
 * 참가가능지역 코드를 추천 비교 및 역색인에 사용할 코드로 변환한다.
 * @param value 원본의 10자리 지역코드.
 * @returns 시·도 두 자리, 시·군·구 다섯 자리 또는 비교 불가를 나타내는 null.
 */
function regionCode(value: unknown) {
  // 길이가 맞는 숫자 문자열만 검사하며 원본의 선행 0을 유지한다.
  if (typeof value !== "string" || !/^\d{10}$/.test(value)) return null;
  // 시·도 전체 조건이면 앞 두 자리를 비교한다.
  if (value.endsWith("00000000")) return value.slice(0, 2);
  // 시·군·구를 나타내는 구간이 있고 세부 하위코드가 비어 있으면 앞 다섯 자리를 비교한다.
  return value.slice(2, 5) !== "000" && value.endsWith("00000") ? value.slice(0, 5) : null;
}

/**
 * 업무별 원본에서 참가자격과 추천 판단에 추가로 필요한 조회 필드를 구성한다.
 * @param payload 공고 상세 API 원본.
 * @returns 추천 데이터 버전, 제한 조건, 지역코드 및 개별 추천 입력.
 */
export function recommendationNoticeFields(payload: Source) {
  // 민간 원본은 일반 공고와 분리된 맵과 목록을 사용한다.
  const privateResult = privateNoticeResult(payload);
  const detail = (privateResult?.bidPbancMap as Source | undefined) ?? noticeDetail(payload);
  const organization = privateResult?.pbancOrgMap as Source | undefined;
  // 지역과 업종의 제한코드 이름이 같더라도 각 용도에 대응하는 목록에서만 읽는다.
  const regionRows = privateResult ? privateResult.bidLmtRgnList : payload.dmRgnLmtList ??
    payload.dmItemLmtList1 ?? (detail.prcmBsneSeCd === "07" ? payload.dmItemList5 : undefined);
  const restrictions = rows(privateResult ? privateResult.bidLmtIntpList : payload.dmLcnsLmtList ?? payload.dmItemLmtList2);
  const permissions = rows((privateResult ?? payload).dmLcnsLmtPrmsIntpList ??
    (!privateResult && detail.prcmBsneSeCd === "07" ? payload.dmItemList6 : undefined));
  // 전용 품목 목록과 일반 구매품목 목록을 기존 상세 유형에 맞게 선택한다.
  const items = rows(payload.dlBidPbancM ? payload.dlBidPbancItemL :
    payload.dmItemItemList ?? payload.dmItrlItemItemList);
  // 카탈로그의 후속 물품 페이지도 원본 첫 페이지와 함께 추천 조건에 반영한다.
  const itemPages = rows(payload.catalogItemPages);
  const allItems = itemPages ? [...(items ?? []), ...itemPages.flatMap((page) => rows(page.dlBidPbancItemL) ?? [])] : items;
  // 정상 지역 키를 보존하면서 일부 행만 해석 가능한 경우를 구분한다.
  const regionValues = Array.isArray(regionRows) ? regionRows.map((row) => regionCode(
    row?.bidLmtUntyCd ?? (privateResult ? row?.sbxBidLmtUntyCd : undefined),
  )) : null;
  // 자격등록 일정은 카탈로그의 분리된 날짜·시간과 민간 기관 맵을 포함해 별도로 정규화한다.
  const qualification = organization?.bidQlfcRegDt ?? detail.bidQlfcRegDt;
  const qualificationTime = organization?.bidQlfcRegDtTime ?? detail.bidQlfcRegDtTime;
  const qualificationDate = qualificationTime && qualification
    ? sortDate(`${qualification} ${qualificationTime}`) : sortDate(qualification);
  // 추천 버전과 모든 추천 조회 속성을 기존 목록 필드에 추가할 값으로 반환한다.
  return {
    recommendationVersion: 1,
    noticeStatusCode: code(detail.pbancSttsCd),
    contractMethodCode: code(detail.stdCtrtMthdCd),
    regionLimited: code(detail.rgnLmtYn),
    branchBiddingAllowed: code(detail.bofcBdngPrmsYn),
    licenseLimited: code(detail.lcnsLmtYn),
    licenseGroups: licenseGroups(restrictions, permissions, Boolean(privateResult)),
    qualificationDeadline: qualificationDate,
    itemClassificationRestriction: code(detail.itemClsfBdngLmtAtrbCd),
    purchaseItemCodes: allItems ? codes(allItems.map((item) => item.dtlsPrnmNo)) : null,
    manufacturingItemLimited: code(detail.mnftrItemLmtYn),
    eligibleRegionCodes: regionValues ? codes(regionValues) : null,
    eligibleRegionCodeState: regionRows == null || regionValues?.length === 0 ? "missing" :
      !regionValues || regionValues.includes(null) ? "incomplete" : "complete",
  };
}

// 기존 검색값과 신규 조회값에서 추천 변경 비교에 사용할 속성만 선택한다.
const comparedFields = [
  "deadline", "business", "unrestrictedRegion", "recommendationVersion",
  "contractMethodCode", "regionLimited", "branchBiddingAllowed", "licenseLimited", "licenseGroups",
  "qualificationDeadline", "itemClassificationRestriction", "purchaseItemCodes", "manufacturingItemLimited",
  "eligibleRegionCodes", "eligibleRegionCodeState",
];

// 원본에서 유지하는 공동도급 의무 여부, 비율과 개별 지역 슬롯의 속성이다.
const dutyFields = [
  "rgnDutyJintSyddYn", "rgnDutyJintSyddRt", "odnDutyLgdngNm", "odn1DutyLgdngCd", "odn1DutyLgdngNm",
  "odn2DutyLgdngCd", "odn2DutyLgdngNm", "odn3DutyLgdngCd", "odn3DutyLgdngNm",
];

/**
 * 저장 원본과 조회 데이터에서 추천 비교에 필요한 값만 읽는다.
 * @param data 공고 원본 JSON 문자열.
 * @param queryData 기존 검색 필드 및 지역의무공동도급 조회 JSON 문자열.
 * @returns 추천 데이터 버전이 적용된 비교 데이터 또는 기존 미가공·손상 데이터의 null.
 */
export function recommendationSnapshot(data: string, queryData: string) {
  try {
    // 이전 저장본에 구조 버전이 없으면 최초 적용으로 취급한다.
    const query = JSON.parse(queryData);
    if (query?.fields?.recommendationVersion !== 1) return null;
    // 저장 원본에서 지명업체 번호와 개별 공동도급 조건만 읽는다.
    const payload = JSON.parse(data)?.payload ?? {};
    const privateResult = privateNoticeResult(payload);
    const designated = rows(privateResult ? privateResult.bidPstmNomnEtpsList : payload.dmEtpsGrpList);
    const detail = (privateResult?.bidPbancMap as Source | undefined) ?? noticeDetail(payload);
    // 수집 시각과 추천과 무관한 표시값은 비교에 포함하지 않는다.
    return {
      fields: comparedFields.map((key) => query.fields[key]),
      status: query.fields.noticeStatusCode,
      mock: query.mock,
      designated: designated ? codes(designated.map((row) => row.bzmnRegNo ?? row.ibxBzmnRegNo)) : null,
      duty: dutyFields.map((key) => detail[key]),
      dutyRegions: Array.isArray(query.odnDutyLgdngList) ? orderedConditions(query.odnDutyLgdngList) : null,
    };
  } catch (error) {
    // 이전 저장본의 잘못된 JSON은 최초 적용으로 복구하고 예상하지 못한 예외는 호출자에게 전달한다.
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * 기존 정상 추천 입력과 새 입력을 직접 비교한다.
 * @param previous 기존 공고의 추천 입력 스냅샷.
 * @param next 신규 공고의 추천 입력 스냅샷.
 * @returns 최초 적용이거나 추천 판단에 쓰는 값이 변경된 경우 true.
 */
export function recommendationChanged(
  previous: ReturnType<typeof recommendationSnapshot>, next: ReturnType<typeof recommendationSnapshot>,
) {
  // 저장 순서에 무관한 입력은 스냅샷에서 정렬하고 구조 자체를 비교한다.
  return previous === null || !isDeepStrictEqual(previous, next);
}

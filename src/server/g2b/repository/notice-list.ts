import { withBusinessKeys } from "./business-filter";
import type { G2bDatabase, SQLInputValue } from "./database";
import { defaultNoticeCurrency, noticeSortForCurrency, selectedNoticeCurrency, type NoticeListQuery } from "@/entities/notice/model/notice-list-query";
import { etcNoticeDetail, isMockNotice, noticeDetail, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import type { Notice } from "@/entities/notice/model/types";
import { isLeaseBusinessCode, privateNoticeFilterCodes, resolveG2bBusiness, resolvePrivateNoticeBusinessCode } from "@/shared/lib/g2b/g2b-business";
import { appendCollectionDateRange, cleanText, searchText, sortDate } from "./collection-list-query";
import { queryNoticePage } from "./notice-list-page";
import { withListSearch } from "./number-search";
import { withNoticeRegionKeys } from "./notice-region-search";
import { recommendationNoticeFields } from "./notice-recommendation";

// 사용자 입찰공고의 조회 결과, 집계, 선택지에 같은 노출 기준을 적용한다.
type NoticeListOptions = { excludeMockNotices?: boolean };

/** 사용자 목록에서 제외할 모의공고인지 판정한다. */
export function mockNoticeFlag(raw: SQLInputValue) {
  if (typeof raw !== "string") return 0;
  const notice = JSON.parse(raw) as Notice | null;
  return Number(notice !== null && isMockNotice(notice));
}

const sortColumns = new Map([
  ["posted", "posted"],
  ["submission", "submission"],
  ["deadline", "deadline"],
  ["title", "sortTitle"],
  ["budget", "budget"],
]);

// 목록 선택 상태와 URL에서 민간 업무 세 건을 대표하는 값이다.
const privateBusinessOption = { value: "private", label: "민간" };

// 시·도 전체 선택을 하위 지역으로 확장할 때 인정하는 공식 명칭을 관리한다.
const provinceNames = new Set([
  "서울특별시", "부산광역시", "대구광역시", "인천광역시", "광주광역시", "대전광역시", "울산광역시",
  "세종특별자치시", "경기도", "강원특별자치도", "충청북도", "충청남도", "전북특별자치도",
  "전라남도", "경상북도", "경상남도", "제주특별자치도",
]);

/**
 * 저장된 지역명이 공식 시·도명 뒤에 공백과 세부 지역을 포함하면 상위 시·도를 반환한다.
 * @param region 수집 원본에서 분리한 참가가능지역 이름.
 * @returns 공식 시·도 아래의 지역이면 해당 시·도명, 독립 선택지이면 undefined.
 */
function parentProvince(region: string): string | undefined {
  // 공백 경계가 없으면 약칭이나 붙여 쓴 명칭을 기존 개별 선택지로 취급한다.
  const separator = region.indexOf(" ");
  // 첫 공백 앞의 전체 문자열만 공식 명칭과 대조한다.
  const province = separator > 0 ? region.slice(0, separator) : undefined;
  // 정식 명칭으로 시작하는 하위 지역만 시·도 선택에 연결한다.
  return province && provinceNames.has(province) ? province : undefined;
}

/** 나라장터 지역 제한 문구를 중복 없는 선택지로 나눈다. */
export function regionsFrom(raw: unknown) {
  const value = cleanText(raw);
  const bracketed = [...value.matchAll(/\[([^\]]+)\]/g)];
  const labels = bracketed.length
    ? bracketed.map((match) => match[1])
    : [value];
  return [
    ...new Set(
      labels
        .flatMap((label) => label.split(/[,;\n]+/))
        .map((label) => label.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * 수집 원본에서 상세 맵을 선택하고 업무·일정·기관·지역과 유형별 금액·통화의 목록 조회값을 계산한다.
 * @param raw 저장된 공고의 원본 JSON 문자열. 문자열이 아니면 빈 공고로 처리한다.
 * 경쟁적대화 공고는 비어 있는 입찰서 제출 일시를 기본제안서 일정으로 보완한다.
 * @returns 목록 검색과 추천 판단에 사용하는 JSON 문자열. 지원하는 민간 업무는 원본 코드로 저장한다.
 * @throws 원본 문자열이 유효한 JSON이 아니면 파싱 오류를 전달한다.
 */
export function noticeFields(raw: unknown) {
  const { payload = {}, title } =
    (typeof raw === "string" ? JSON.parse(raw) : null) ?? {};
  const detail = noticeDetail(payload ?? {});
  const isEtc = Boolean(etcNoticeDetail(payload ?? {}));
  // 외자·리스·비축 전용 응답은 일정과 품목을 일반 공고와 다른 곳에 제공한다.
  const dedicatedDetail = Boolean(payload?.dlBidPbancM);
  // 리스 품목의 수수료와 품대는 공고 배정예산으로 사용하지 않는다.
  const lease = dedicatedDetail && isLeaseBusinessCode(detail.prcmBsneSeCd);
  // 비축 품목 페이지의 개별 배정금액을 공고 전체 금액으로 사용하지 않는다.
  const reserve = dedicatedDetail && (detail.prcmBsneSeCd === "12" || detail.prcmBsneSeCd === "13");
  // 외자 품목의 배정금액과 통화는 기존 외자 전용 응답에서 읽는다.
  const isForeign = dedicatedDetail && !lease && !reserve;
  const business = resolveG2bBusiness(detail.prcmBsneSeCd, detail.prcmBsneSeNm);
  // 민간 업무는 원본 명칭이 없거나 달라도 공고 목록의 조회값을 저장 코드로 통일한다.
  const privateBusinessCode = resolvePrivateNoticeBusinessCode(detail.prcmBsneSeCd);
  // 같은 시작 코드가 공동수급협정서에도 있으므로 입찰서 제출 종료 코드로 행을 구분한다.
  const rows = isForeign ? payload.dlBidPgstL : payload?.dmItemList1;
  const schedule = Array.isArray(rows) ? rows : [];
  const submission =
    schedule.find((item) => item?.endDtNm === "BIDPBANC_SLPRRCPTDDLNDT") ??
    schedule.find(
      (item) => cleanText(item?.subject).replace(/\s+/g, "") === "입찰서제출",
    );
  // 기존 공고 유형별 원본 경로에서 입찰서 제출 시작과 마감을 각각 정규화한다.
  const submissionStart = sortDate(isEtc || dedicatedDetail ? detail.slprRcptBgngDt : submission?.startDt);
  const submissionEnd = sortDate(isEtc || dedicatedDetail ? detail.slprRcptDdlnDt : submission?.endDt);
  // 경쟁적대화의 빈 일정만 보완하며 표시 문구보다 원본 일정 코드를 우선한다.
  const basicProposal =
    !isEtc && !dedicatedDetail && detail.scsbdMthdCd === "낙030008" &&
    (submissionStart === null || submissionEnd === null)
      ? schedule.find((item) =>
          item?.startDtNm === "EVLSTEPFLFMTSTNG_EVLDOCSBMSNBGNGDT" ||
          item?.endDtNm === "EVLSTEPFLFMTSTNG_EVLDOCSBMSNDDLNDT",
        ) ?? schedule.find((item) => cleanText(item?.subject).replace(/\s+/g, "") === "기본제안서제출")
      : undefined;
  // 민간 공고는 일반 공고와 다른 응답 맵에서 배정예산을 받는다.
  const privateResult = privateNoticeResult(payload ?? {});
  // 민간 금액과 통화는 입찰공고 상세 맵에서 함께 읽는다.
  const privateDetail = privateResult?.bidPbancMap as Record<string, unknown> | undefined;
  // 외자 전용은 품목이 정확히 한 건일 때만 해당 품목의 배정금액과 통화를 사용한다.
  const foreignItems = payload?.dlBidPbancItemL;
  // 다품목 공고에서는 품목 금액을 합산하거나 수량을 곱하지 않는다.
  const foreignItem = Array.isArray(foreignItems) && foreignItems.length === 1 ? foreignItems[0] : undefined;
  // 기타·연계기관과 민간·외자 전용 경로를 먼저 판별한 뒤 일반 공사의 추정금액을 읽는다.
  const budget = privateResult ? privateDetail?.alotBgtAmt
    : isEtc ? detail.bgtAmt
      : isForeign ? foreignItem?.alotAmt
        : business?.code === "07" ? detail.prspAmt : detail.alotBgtAmt;
  // 금액을 읽은 원본에서 통화를 가져와 금액과 통화가 서로 다른 레코드를 가리키지 않게 한다.
  const currency = cleanText(privateResult ? privateDetail?.crnyCd
    : isEtc ? detail.crnyCd : isForeign ? foreignItem?.crnyCd : detail.crnyCd);
  // 기존 숫자 문자열 규칙을 적용해 0과 유효한 소수 금액을 유지한다.
  const amount =
    typeof budget === "number" ||
    (typeof budget === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(budget.trim()))
      ? Number(budget)
      : null;
  const agencies = [isEtc ? detail.dmstNm : detail.dmstUntyGrpNm];
  for (const key of ["dmItemList2", "dmItemItemList", "dlBidPbancItemL"]) {
    if (Array.isArray(payload?.[key])) {
      agencies.push(...payload[key].map((item) => item?.dmstUntyGrpNm));
    }
  }
  // 공고서참조와 누락은 별도 제한 가능성이 있으므로 제한 없음으로 해석하지 않는다.
  const unrestrictedRegion =
    detail.rgnLmtYn === "N" && cleanText(detail.rgnLmtYnNm) === "해당없음";
  return JSON.stringify({
    posted: sortDate(detail.pbancPstgDt),
    // 기존 입찰서 일시를 보존하고 빈 값에만 대응하는 기본제안서 일시를 적용한다.
    submission: submissionStart ?? sortDate(basicProposal?.startDt),
    deadline: submissionEnd ?? sortDate(basicProposal?.endDt),
    sortTitle: cleanText(title || detail.bidPbancNm) || null,
    agencies: [...new Set(agencies.map(cleanText).filter(Boolean))],
    // 계산할 수 없는 금액은 빈값으로 저장하고 원본 통화가 없으면 원화를 사용한다.
    budget: Number.isFinite(amount) ? amount : null,
    currency: currency || defaultNoticeCurrency,
    // 민간 업무 이외에는 기존 업무구분 코드와 명칭의 우선순위를 유지한다.
    business: privateBusinessCode ?? business?.code ?? business?.label ?? null,
    regions: detail.rgnLmtYn === "Y" ? regionsFrom(detail.rgnLmtCn) : [],
    unrestrictedRegion,
    // 검색 속성을 유지한 채 원본의 추천 조건과 적용 버전을 같은 조회값에 포함한다.
    ...recommendationNoticeFields(payload ?? {}),
  });
}

/**
 * 저장 공고와 수집 이력을 합친 목록에서 입찰공고 조회를 준비한다.
 * @param db 입찰공고 전용 목록 및 선택지 집계를 조회하는 저장소 연결.
 * @throws Turso에서 함수 등록 또는 조회문 준비가 실패한 경우.
 */
export function openNoticeList(db: G2bDatabase) {
  // JSON 값과 배열 조건을 현재 DB의 연산자로 읽는다.
  const postgres = db.dialect === "postgres";
  const regionOrder = postgres ? "value::jsonb #>> '{}'" : "json_extract(value, '$')";
  const budgetValue = postgres ? "(CASE WHEN jsonb_typeof(public.g2b_search_json(fields) -> 'budget') = 'number' THEN (public.g2b_search_json(fields) ->> 'budget')::numeric END)"
    : "json_extract(fields, '$.budget')";
  // 통화 선택지와 외화 비교에서 같은 목록 JSON 표현식을 사용한다.
  const currencyValue = "(public.g2b_search_json(fields) ->> 'currency')";
  // 기본 통화 행을 제외한 저장 공고만 외화 선택지 인덱스에 포함된다.
  const foreignCurrencyScope = `collected_at IS NOT NULL AND ${currencyValue} <> 'KRW'`;
  // 화면별로 한 건 이상 사용 중인 선택지의 원래 값을 조회한다.
  const choices = db.prepare(`
    SELECT value FROM g2b_notice_list_options
    WHERE kind = ? AND (CASE WHEN ? THEN visible ELSE total END) > 0
    ORDER BY ${regionOrder}
  `);
  // 페이지를 열 때 기본 통화 행을 읽지 않도록 비원화만 포함하는 PostgreSQL 인덱스 범위에서 선택지를 조회한다.
  const currencyChoices = postgres ? db.prepare(`
    SELECT DISTINCT ${currencyValue} AS currency
    FROM g2b_notice_list
    WHERE ${foreignCurrencyScope} AND (? = 0 OR is_mock = 0)
    ORDER BY currency
  `) : undefined;
  /**
   * 목록과 같은 공개 범위에서 저장된 참가가능지역명만 읽는다.
   * @param excludeMockNotices 모의공고에서만 쓰는 지역을 제외할지 여부.
   * @returns 선택지 집계에 있는 원래 지역명 배열.
   * @throws DB 조회 또는 선택지의 JSON 복원이 실패하면 오류를 전달한다.
   */
  async function storedRegions(excludeMockNotices: boolean): Promise<string[]> {
    // 목록 선택지 집계에서 활성화된 지역의 JSON 문자열을 원래 이름으로 복원한다.
    const rows = await choices.all("region", Number(excludeMockNotices));
    // 조회 경로에서는 복원한 지역명으로만 하위 지역을 확장한다.
    return rows.map(({ value }) => JSON.parse(String(value)));
  }
  // 기존 선택지 집계가 읽지 않는 전용 원본은 목록의 업무구분 인덱스로 존재 여부만 확인한다.
  const businessValue = postgres ? "(public.g2b_search_json(fields) ->> 'business')" : "json_extract(fields, '$.business')";
  // 사용자 목록에서는 기존과 같이 모의 공고를 업무구분 선택지에 포함하지 않는다.
  const dedicatedBusinessChoices = db.prepare(`
    WITH candidates(code) AS (VALUES (?), (?), (?), (?))
    SELECT code FROM candidates
    WHERE code IS NOT NULL AND EXISTS (
      SELECT 1 FROM g2b_notice_list
      WHERE ${businessValue} = candidates.code AND (? = 0 OR is_mock = 0)
    )
  `);

  return {
    /**
     * 저장된 비원화 통화를 중복 없이 읽고 기본값인 원화를 맨 앞에 둔다.
     * @param options 목록과 같은 범위로 모의공고 선택지를 제외할지 지정한다.
     * @returns 원화와 현재 노출 범위에서 선택할 수 있는 저장 통화 코드.
     * @throws 저장된 통화 선택지를 조회하지 못한 경우.
     */
    async currencies({ excludeMockNotices = false }: NoticeListOptions = {}): Promise<string[]> {
      // 현재 화면의 모의공고 노출 조건을 선택지 조회에도 적용한다.
      const rows = await currencyChoices?.all(Number(excludeMockNotices)) ?? [];
      // 기본 통화는 공고가 빈 경우에도 초기 선택값으로 제공한다.
      return [defaultNoticeCurrency, ...rows.map(({ currency }) => String(currency))];
    },
    /**
     * 저장된 공고의 업무구분 선택지를 준비하고 해당 범위의 민간 업무를 한 선택지로 묶는다.
     * @param options 사용자 목록을 구성할 때 모의공고의 업무구분을 제외할지 지정한다.
     * @returns 표시 문구를 기준으로 정렬한 업무구분 선택지.
     * @throws 저장소에서 업무구분을 읽거나 집계 값을 해석하지 못한 경우.
     */
    async businesses({ excludeMockNotices = false }: NoticeListOptions = {}) {
      const options = new Map<string, string>();
      // 원본 코드와 명칭을 복원해 기존 업무구분 정규화 규칙을 적용한다.
      for (const { value } of await choices.all("business", Number(excludeMockNotices))) {
        const [code, label] = JSON.parse(String(value));
        // 민간 업무가 여러 개 있어도 같은 선택지 하나를 표시한다.
        if (resolvePrivateNoticeBusinessCode(code)) {
          // 저장된 민간 명칭 대신 통합 선택지의 값과 문구를 등록한다.
          options.set(privateBusinessOption.value, privateBusinessOption.label);
          // 이 원본의 명칭이 개별 선택지에 추가되지 않도록 다음 집계로 넘어간다.
          continue;
        }
        const business = resolveG2bBusiness(code, label);
        if (business) options.set(business.code ?? business.label, business.label);
      }
      // 집계에 없는 코드만 후보로 전달해 전용 업무마다 첫 일치 행만 한 번의 조회에서 확인한다.
      const missing = ["02", "10", "11", "14"].map((code) => options.has(code) ? null : code);
      // 선택지가 모두 있으면 파생 목록 조회를 생략한다.
      if (missing.some(Boolean)) {
        // 현재 공개 범위에서 저장이 확인된 전용 업무만 선택지로 등록한다.
        for (const { code } of await dedicatedBusinessChoices.all(...missing, Number(excludeMockNotices))) {
          // 기존 업무 명칭과 코드로 필터 선택지를 구성한다.
          const business = resolveG2bBusiness(code, undefined);
          // 유효한 코드와 이름이 있는 공고만 목록에 추가한다.
          if (business?.code) options.set(business.code, business.label);
        }
      }
      // 업무구분 필터의 표시 순서를 지정한다.
      const businessOrder = ["01", "02", "03", "05", "07", "09", "10", "11", "14", "private"];
      return [...options].map(([value, label]) => ({ value, label }))
        .sort((a, b) => {
          const aIndex = businessOrder.indexOf(a.value);
          const bIndex = businessOrder.indexOf(b.value);
          return (aIndex === -1 ? Infinity : aIndex)
            - (bIndex === -1 ? Infinity : bIndex)
            || a.label.localeCompare(b.label, "ko");
        });
    },
    /**
     * 저장된 참가가능지역과 하위 지역으로부터 선택할 수 있는 공식 시·도를 조회한다.
     * @param options 사용자 목록을 구성할 때 모의공고의 지역을 제외할지 지정한다.
     * @returns 표시 순서대로 중복을 제거한 지역 선택지.
     * @throws Turso에서 공고 자료를 읽지 못한 경우.
     */
    async regions({ excludeMockNotices = false }: NoticeListOptions = {}): Promise<string[]> {
      // 하위 지역만 저장되어 있어도 그 지역을 포함하는 공식 시·도를 선택할 수 있게 한다.
      const regions = await storedRegions(excludeMockNotices);
      // 기존 지역명과 합칠 상위 시·도 목록을 만든다.
      const parents = regions.map(parentProvince).filter((region) => region !== undefined);
      // 같은 선택지를 한 번만 표시하고 상위 지역도 지역명 순서에 맞춰 배치한다.
      return [...new Set([...regions, ...parents])].sort((a, b) => a.localeCompare(b, "ko"));
    },

    /**
     * 검색·필터에 일치하는 수집 상태별 건수와 선택된 상태의 현재 페이지를 함께 조회한다.
     * @param query 정규화할 검색어, 필터, 정렬과 요청 페이지.
     * @param options 모의공고 제외 조건을 집계와 페이지에 적용하고 공개 목록이면 이력 필드를 생략한다.
     * @param options.regionOptions 같은 요청과 공개 범위에서 읽은 지역 선택지. 생략하면 시·도 확장 시 집계를 조회한다.
     * @returns 범위를 벗어난 페이지는 마지막 페이지로 보정하며, 값 없는 행은 정렬 방향에 관계없이 뒤에 둔다.
     * @throws DB에서 검색 또는 집계에 실패한 경우.
     */
    async page<Public extends boolean = false>(
      query: NoticeListQuery,
      { excludeMockNotices = false, publicView, regionOptions }: NoticeListOptions & {
        // 공개 목록에서는 관리자 이력 필드를 생략한다.
        publicView?: Public;
        // 같은 범위에서 조회한 선택지로 시·도 하위 지역을 확장한다.
        regionOptions?: readonly string[];
      } = {},
    ) {
      // 사용자 노출 범위와 별개로 검색 및 필터의 조건과 바인딩 값을 모은다.
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      // 상세 화면의 하이픈과 목록의 슬래시 모두 같은 공고번호·차수로 검색한다.
      const search =
        query.search.field === "number"
          ? query.search.query.replace(/[\s/-]+/g, "")
          : query.search.query;
      // 최종 부분 일치에 전달하는 동일한 검색어로 후보 조각을 계산한다.
      const keyword = search ? searchText(search) : "";
      if (search) {
        const match = postgres ? (query.search.field === "number"
          ? "strpos(lower(number || revision), ?) > 0"
          : query.search.field === "agency"
            ? "EXISTS (SELECT 1 FROM jsonb_array_elements_text(public.g2b_search_json(fields) -> 'agencies') WHERE strpos(value, ?) > 0)"
            : "strpos(public.g2b_search_json(fields) ->> 'searchTitle', ?) > 0")
          : query.search.field === "number"
            ? "instr(lower(number || revision), ?) > 0"
            : query.search.field === "agency"
              ? "EXISTS (SELECT 1 FROM json_each(fields, '$.agencies') WHERE instr(value, ?) > 0)"
              : "instr(json_extract(fields, '$.searchTitle'), ?) > 0";
        where.push(match);
        values.push(keyword);
      }
      // 날짜 경계는 게시일 열과 제출 시작일 인덱스의 표현식에 직접 적용한다.
      appendCollectionDateRange(where, values, "posted", query.filters.posted);
      appendCollectionDateRange(where, values, postgres ? "(public.g2b_search_json(fields) ->> 'submission')" : "json_extract(fields, '$.submission')", query.filters.submission);
      // 명시 통화는 금액 범위와 정렬의 사용 여부와 독립적으로 적용한다.
      const currency = selectedNoticeCurrency(query.filters);
      // PostgreSQL의 전체 통화 조회에는 금액 경계를 적용하지 않는다.
      const budget = currency || !postgres ? query.filters.budget : undefined;
      // 범위가 지정된 경우에만 금액 필터로 판단하며 0도 유효한 경계로 유지한다.
      const budgetRange = budget && ("from" in budget || "to" in budget) ? budget : undefined;
      if (budgetRange) {
        // 최솟값이 지정된 경우 같거나 큰 예산을 선택한다.
        if (budgetRange.from !== undefined) {
          where.push(`${budgetValue} >= ?`);
          values.push(budgetRange.from);
        }
        // 최댓값이 지정된 경우 같거나 작은 예산을 선택한다.
        if (budgetRange.to !== undefined) {
          where.push(`${budgetValue} <= ?`);
          values.push(budgetRange.to);
        }
      }
      // 다중 선택값을 그대로 보존해 시·군·구와 붙여 쓴 지역은 완전히 일치할 때만 조회한다.
      const selected = query.filters.region;
      // 두 목록 조회 경로가 공유할 최종 지역명 집합을 준비한다.
      const matchingRegions = new Set(Array.isArray(selected) ? selected : []);
      // 시·도를 선택한 경우에만 저장된 하위 지역을 읽어 일치 범위를 확장한다.
      if (Array.isArray(selected) && selected.some((region) => provinceNames.has(region))) {
        // 화면 요청에서 읽은 선택지를 재사용하고 직접 호출에서만 같은 범위의 집계를 조회한다.
        const regions = regionOptions ?? await storedRegions(excludeMockNotices);
        // 모든 저장 지역에서 현재 선택한 시·도 소속 지역을 찾는다.
        for (const region of regions) {
          // 공식 시·도와 하위 지역의 공백 경계를 확인한다.
          const province = parentProvince(region);
          // 선택한 시·도의 하위 지역을 추가하고 중복 선택은 집합에서 흡수한다.
          if (province && selected.includes(province)) matchingRegions.add(region);
        }
      }
      // 두 SQL 조회에서 동일한 지역 배열을 바인딩한다.
      const regionValues = [...matchingRegions];
      // 지역 필터를 적용한 목록은 참가가능지역에 일치하는 공고만 조회한다.
      if (regionValues.length) {
        // 지역 배열의 원소가 선택 범위에 있는지 DB별 JSON 연산자로 확인한다.
        where.push(
          postgres
            ? "EXISTS (SELECT 1 FROM jsonb_array_elements_text(public.g2b_search_json(fields) -> 'regions') WHERE value IN (SELECT value FROM jsonb_array_elements_text(?::jsonb)))"
            : "EXISTS (SELECT 1 FROM json_each(fields, '$.regions') WHERE value IN (SELECT value FROM json_each(?)))",
        );
        // 확장된 지역명 집합을 하나의 조건값으로 전달한다.
        values.push(JSON.stringify(regionValues));
      }
      // URL과 UI에서 선택한 업무구분 값으로 저장소에 전달할 코드 목록을 준비한다.
      const selectedBusinesses = query.filters.business;
      // 민간을 선택한 요청에만 세 코드를 펼치고 기존 업무구분과 합친다.
      const business = Array.isArray(selectedBusinesses) && selectedBusinesses.includes(privateBusinessOption.value)
        ? [...new Set(selectedBusinesses.flatMap((value) => value === privateBusinessOption.value ? privateNoticeFilterCodes : [value]))]
        : selectedBusinesses;
      // 후보 탐색과 최종 목록 및 건수 조회에 같은 업무구분 값을 전달한다.
      if (Array.isArray(business) && business.length) {
        where.push(postgres ? "(public.g2b_search_json(fields) ->> 'business') IN (SELECT value FROM jsonb_array_elements_text(?::jsonb))"
          : "+json_extract(fields, '$.business') IN (SELECT value FROM json_each(?))");
        values.push(JSON.stringify(business));
      }
      // 직접 조회에서 통화 없이 금액순이 전달된 경우에도 기본 정렬을 적용한다.
      const sort = postgres ? noticeSortForCurrency(query.sort, currency) : query.sort;
      // 검증한 정렬에서 목록의 열과 정렬 방향을 얻는다.
      const [field, direction] = sort.split("-");
      const order = sortColumns.get(field) ?? "posted";
      // 선택한 통화는 금액 조건 없이도 집계와 페이지의 같은 조회 범위로 적용한다.
      if (postgres && currency) {
        // 외화는 저장 공고에서만 가능하며 원화에서는 기존 미수집 행의 빈 금액 정렬을 유지한다.
        where.push(currency === defaultNoticeCurrency
          ? `COALESCE(${currencyValue}, 'KRW') = ?`
          : `${foreignCurrencyScope} AND ${currencyValue} = ?`);
        // 같은 통화 기준을 집계와 페이지 쿼리에 바인딩한다.
        values.push(currency);
      }
      // 지원하는 검색에만 공통 후보 탐색을 적용한다.
      const pageOptions = { where, values, order, ascending: direction === "asc", excludeMockNotices, publicView };
      // 날짜 범위가 활성화되면 기존 날짜 인덱스가 후보를 좁히도록 한다.
      const dateFiltered = Boolean(query.filters.posted || query.filters.submission);
      return withListSearch(db, "notices", query.search, (grams) => {
        /**
         * 검색·지역·날짜 우선 경로를 사용하고 남은 경우 업무구분 후보를 탐색한다.
         * @param regionalKeys 지역 범위가 좁을 때 찾은 복합 키.
         * @returns 같은 스냅샷의 상태별 집계와 페이지.
         */
        const page = (regionalKeys?: string) => withBusinessKeys(
          db, "notices", business, Boolean(grams.length || dateFiltered || regionalKeys !== undefined),
          // 탐색 결과가 없거나 상한에 걸리면 기존 SQL로 페이지를 조회한다.
          (businessKeys) => queryNoticePage(db, query, { ...pageOptions, grams, candidateKeys: regionalKeys ?? businessKeys }),
        );
        // 지역 후보가 있으면 기존 지역 매핑을 먼저 사용한다.
        if (regionValues.length && !dateFiltered && !grams.length) {
          // 일반 조회와 같은 지역명으로 후보를 줄인 뒤 최종 목록을 실행한다.
          return withNoticeRegionKeys(db, regionValues, page);
        }
        // 지역 후보 없이 검색·날짜 또는 업무구분 경로를 평가한다.
        return page();
      });
    },
  };
}

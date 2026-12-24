import {
  resolveOpeningResultEndpoint,
  type OpeningResultEndpoint,
  type OpeningResultKey,
  type OpeningResultQuery,
  type OpeningResultNotice,
  type OpeningResultPrice,
} from "@/entities/opening-result/model/opening-result";
import { collectionError, collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { privateNoticeBusinessCodes } from "@/shared/lib/g2b/g2b-business";

// 민간 상세 제출과 응답 검증에 같은 전용 API 이름을 사용한다.
export const privateOpeningEndpoint = "selectOobsRsltDetl";

// 민간 개찰 API의 기본 페이지 크기를 모든 목록 제출에서 고정한다.
export const privateOpeningPageSize = 10;

// 공통 상세의 원본 기본 목록 크기다.
export const commonOpeningPageSize = 10;

/**
 * 상세 API가 페이지별로 반환하는 결과 배열을 찾는다.
 * @param endpoint 실제 개찰 상세를 조회하는 API.
 * @returns 목록 필드 이름 또는 페이지 조회가 없는 API의 경우 undefined.
 */
export function openingResultListField(endpoint: OpeningResultEndpoint | typeof privateOpeningEndpoint | undefined) {
  // 유찰·입찰취소와 미지원 유형에는 목록 요청을 추가하지 않는다.
  if (!endpoint || endpoint === "selectOnbsRsltFbid") return undefined;
  // 민간과 재입찰은 각각 전용 응답 배열을 사용한다.
  if (endpoint === privateOpeningEndpoint) return "oobsRsltList";
  if (endpoint === "selectOnbsRsltRbid") return "reBidInfo";
  // 나머지 개찰완료 API는 같은 결과 배열 이름을 사용한다.
  return "successBidInfo";
}

/**
 * 민간 개찰의 최초 상세 또는 번호가 있는 목록 제출을 구성한다.
 * @param query 공고·공고차수·개찰차수와 분류가 일치하는 조회 조건.
 * @param page 생략하면 최초 상세, 지정하면 1부터 시작하는 목록 페이지.
 * @returns 같은 민간 경로와 제출 종류에 맞는 조회 본문.
 */
export function privateOpeningRequest(query: OpeningResultQuery, page?: number) {
  // 번호를 지정한 경우에만 목록 전용 제출 식별자와 페이지를 전달한다.
  return {
    endpoint: privateOpeningEndpoint as typeof privateOpeningEndpoint,
    path: "/nn/nnb/nnbd/selectOobsRsltDetl.do",
    submission: `FIUA027_01_wframe_popupCnts_onbsRsltWfrm_selectOobsRsltDetl${page === undefined ? "" : "Lst"}`,
    input: { dlSrchCndtM: {
      bidPbancNo: query.number, bidPbancOrd: query.revision,
      bidClsfNo: query.classification, bidPrgrsOrd: query.openingRevision,
      bidPbancPgstCd: "", kbrdrId: "", etpsUntyGrpNo: "", prcrId: "", prcsRsn: "",
      cvlnOrbySeCd: "", cvlnEtpsSrngPgstCd: "", myBdonLisMovYn: "",
      currentPage: page ?? "", recordCountPerPage: String(privateOpeningPageSize),
    } },
  };
}

const prefix = "/pb/pbo/pboc/OnbsRslt/";
const submissionPrefix =
  "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_onbsDtlInfo_wframe_popupCnts_";

/** API 응답에서 객체 형태만 허용해 이후 필드 검증의 기준을 통일한다. */
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * API 응답의 숫자형 차수와 요청의 원본 차수를 세 자리 형식으로 맞춰 비교한다.
 * @param value API가 반환한 차수. 숫자 또는 숫자 문자열을 허용한다.
 * @param expected 요청한 공고 또는 개찰차수.
 * @returns 응답이 1~3자리 숫자이고 요청 차수와 일치하면 참.
 */
function sameRevision(value: unknown, expected: string) {
  // 연계기관 요청의 원본 차수도 세 자리 비교 형식에 맞춘다.
  return (
    /^\d{1,3}$/.test(String(value ?? "")) &&
    String(value).padStart(3, "0") === expected.padStart(3, "0")
  );
}

/**
 * 조회 조건과 공고 식별자의 일치를 확인한 뒤 업무 유형별 상세 조회 요청을 구성한다.
 * 지원하지 않는 유형이나 식별자 불일치는 다른 공고의 데이터가 연결되지 않도록 오류로 처리한다.
 * @param key 조회 대상 공고·공고차수·개찰차수 식별자.
 * @param query 화면에서 선택한 개찰결과 조회 조건.
 * @param page 번호형 공통 API의 요청 페이지. 최초 조회는 1이다.
 * @returns API 경로, 제출 식별자 및 요청 입력 데이터.
 * @throws 조회 조건 불일치 또는 미지원 API 유형.
 */
export function openingResultRequest(
  key: OpeningResultKey,
  query: OpeningResultQuery,
  page = 1,
) {
  // 현재 저장 작업이 맡은 공고와 조회 조건이 다르면 외부 요청을 중단한다.
  if (
    query.number !== key.number ||
    query.revision !== key.revision ||
    query.openingRevision !== key.openingRevision
  ) {
    throw new Error("개찰결과 조회 조건과 공고 식별자가 일치하지 않습니다.");
  }
  // 저장 키와 작업 키가 일치한 뒤 연계기관 요청에만 자체번호와 원본 차수를 적용한다.
  const source = query.linkedSource ?? key;
  // 민간은 기존 상태별 표시 구분과 관계없이 같은 상세 API로 요청한다.
  if (privateNoticeBusinessCodes.has(query.businessCode)) {
    // 원본 첫 상세 요청의 조회 조건을 그대로 전달한다.
    return privateOpeningRequest(query);
  }
  const endpoint = resolveOpeningResultEndpoint(query);
  if (!endpoint) throw new Error("지원하지 않는 개찰결과 API 유형입니다.");
  const status = query.status ?? "유찰"; // 기존 저장 자료는 유찰만 존재한다.
  // 유찰·입찰취소는 페이지 입력 없이 호출하며 번호형 API는 지정된 페이지를 요청한다.
  const paged = endpoint !== "selectOnbsRsltFbid";
  return {
    endpoint,
    path: `${prefix}${endpoint}.do`,
    submission: `${submissionPrefix}${endpoint}`,
    input: {
      dlSrchOnbsRsltBidInM: {
        bidPbancNo: source.number,
        bidPbancOrd: source.revision,
        bidClsfNo: query.classification,
        bidPrgrsOrd: key.openingRevision,
        prcmBsneSeCd: query.businessCode,
        bidPgstCd: status,
        bzmnRegNo: "",
        reOpenPbancYN: "",
        ...(paged ? { currentPage: page, recordCountPerPage: String(commonOpeningPageSize) } : {}),
      },
    },
  };
}

/**
 * 개찰 상태별 응답 구조와 공고 식별자를 검증해 상세 데이터를 반환한다.
 * 공통 조회는 기존 상태별 자료를 반환하고 민간 조회는 공고 식별자와 원본 목록을 함께 보존한다.
 * @param endpoint 호출한 개찰결과 API 유형.
 * @param response API 원본 응답.
 * @param key 조회 대상 공고 식별자.
 * @param query 조회 시 사용한 분류 등 조건.
 * @returns 상태별 화면이 소비하는 검증된 상세 데이터.
 * @throws 필수 응답 누락 또는 요청 식별자 불일치.
 */
export function openingResultDetail(
  endpoint: OpeningResultEndpoint | typeof privateOpeningEndpoint,
  response: unknown,
  key: OpeningResultKey,
  query: OpeningResultQuery,
): Record<string, unknown> {
  // 외부 API에 전달한 연계기관 자체번호와 원본 차수를 응답 검증에도 사용한다.
  const lookupKey = query.linkedSource ? { ...key, ...query.linkedSource } : key;
  // 공통 및 민간 상세 검증에서 사용할 응답 객체를 확보한다.
  const result = object(object(response)?.result);
  if (!result) throw collectionValidationError(`${endpoint}: result 객체가 없습니다.`, "result");
  // 민간 전용 응답은 공고 맵과 두 필수 목록을 독립적으로 검증한다.
  if (endpoint === privateOpeningEndpoint) {
    // 요청한 공고·개찰차수와 분류에 해당하는지 공고 맵에서 확인한다.
    const detail = object(result.pbancMap);
    if (
      !detail ||
      detail.bidPbancNo !== key.number ||
      !sameRevision(detail.bidPbancOrd, key.revision) ||
      !sameRevision(detail.bidPrgrsOrd, key.openingRevision) ||
      String(detail.bidClsfNo) !== query.classification
    ) {
      // 식별자 불일치 시 기존 검증 이력에 요청값과 응답값을 남긴다.
      throw openingKeyError(`${endpoint}: 요청한 민간 개찰결과가 아닙니다.`, "result.pbancMap", key, query, detail);
    }
    // 공통 개찰 응답과 같이 배열 형식만 요구하며 빈 배열도 허용한다.
    for (const field of ["grdLisList", "oobsRsltList"] as const) {
      if (!Array.isArray(result[field])) {
        // 누락되거나 배열이 아닌 필드를 검증 오류에 기록한다.
        throw collectionValidationError(`${endpoint}: ${field} 배열이 올바르지 않습니다.`, `result.${field}`);
      }
    }
    // 기존 유찰·재입찰 사유 필드에 값을 전달하면서 원본 응답 맵과 목록도 보존한다.
    return { ...result, prcsRsn: detail.prcsRsn };
  }
  if (endpoint === "selectOnbsRsltFbid") {
    const detail = object(result.bidPrgrs);
    if (
      !detail ||
      detail.bidPbancNo !== lookupKey.number ||
      !sameRevision(detail.bidPbancOrd, lookupKey.revision) ||
      !sameRevision(detail.bidPrgrsOrd, key.openingRevision) ||
      String(detail.bidClsfNo) !== query.classification
    ) {
      throw openingKeyError(`${endpoint}: 요청한 유찰·입찰취소 결과가 아닙니다.`, "result.bidPrgrs", lookupKey, query, detail);
    }
    return detail; // 구형 유찰 화면의 detail.prcsRsn 접근을 유지한다.
  }
  if (endpoint === "selectOnbsRsltRbid") {
    const bidPrgrs = object(result.bidPrgrs);
    if (
      !bidPrgrs ||
      !Array.isArray(result.reBidInfo) ||
      bidPrgrs.bidPbancNo !== lookupKey.number ||
      !sameRevision(bidPrgrs.bidPbancOrd, lookupKey.revision) ||
      !sameRevision(bidPrgrs.bidPrgrsOrd, key.openingRevision) ||
      String(bidPrgrs.bidClsfNo) !== query.classification
    ) {
      const message = `${endpoint}: 요청한 재입찰 결과가 아닙니다.`;
      if (!Array.isArray(result.reBidInfo)) throw collectionValidationError(message, "result.reBidInfo");
      throw openingKeyError(message, "result.bidPrgrs", lookupKey, query, bidPrgrs);
    }
    return result;
  }
  const bidInfo = object(result.bidInfo);
  if (
    !bidInfo ||
    !object(result.etcData) ||
    !Array.isArray(result.successBidInfo) ||
    bidInfo.bidPbancNo !== lookupKey.number ||
    !sameRevision(bidInfo.bidPbancOrd, lookupKey.revision)
  ) {
    const message = `${endpoint}: 개찰완료 결과의 식별자 또는 필수 응답이 올바르지 않습니다.`;
    if (!object(result.etcData)) throw collectionValidationError(message, "result.etcData");
    if (!Array.isArray(result.successBidInfo)) throw collectionValidationError(message, "result.successBidInfo");
    throw collectionValidationError(message, "result.bidInfo", lookupKey, {
      number: bidInfo?.bidPbancNo, revision: bidInfo?.bidPbancOrd,
    });
  }
  // 개찰완료 API는 bidInfo에 개찰차수/분류번호가 없을 수 있다.
  // 요청 조건(query)을 결과와 함께 보존하며, 다른 차수로 단정하지 않는다.
  return result;
}

function openingKeyError(
  message: string,
  field: string,
  key: OpeningResultKey,
  query: OpeningResultQuery,
  actual: Record<string, unknown> | undefined,
) {
  const details = {
    "응답 필드": field,
    "기대한 번호": key.number,
    "기대한 차수": key.revision,
    "기대한 개찰차수": key.openingRevision,
    "기대한 분류": query.classification,
    "응답 번호": identifier(actual?.bidPbancNo),
    "응답 차수": identifier(actual?.bidPbancOrd),
    "응답 개찰차수": identifier(actual?.bidPrgrsOrd),
    "응답 분류": identifier(actual?.bidClsfNo),
  };
  return collectionError(new Error(message), { step: "응답 검증", details });
}

function identifier(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? value : "없음";
}

const openingNoticeBoardNo = "R23AB00000204";
const openingNoticePath = "/pn/pnp/pnpe/commBidPbac/selectNtcPstList.do";

/**
 * 공고 단위 연기공고와 분류별 개찰 공지 조회 요청을 구성한다.
 * 분류번호를 중복 제거해 동일 공지 조회를 반복하지 않는다.
 * @param key 공고번호 및 공고차수.
 * @param classifications 조회할 입찰분류번호 목록.
 * @returns 연기공고 1건과 고유 분류별 개찰 공지 요청.
 */
export function openingResultNoticeRequests(
  key: Pick<OpeningResultKey, "number" | "revision">,
  classifications: string[],
) {
  const base = {
    bbsNo: openingNoticeBoardNo,
    odn1ColCn: key.number,
    odn2ColCn: key.revision,
  };
  return [
    {
      kind: "postponement" as const,
      path: openingNoticePath,
      submission: "sbmSrchNtcPstList",
      input: { dlPstM: { ...base, clsfPritmSqno: "1182" } },
    },
    ...[...new Set(classifications)].map((classification) => ({
      kind: "opening" as const,
      classification,
      path: openingNoticePath,
      submission: "sbmSrchNtcPstList",
      input: {
        dlPstM: {
          ...base,
          clsfPritmSqno: "1727",
          odn3ColCn: classification,
        },
      },
    })),
  ];
}

/**
 * 공지사항 목록 응답에서 화면에 사용할 첫 게시글을 추출한다.
 * 빈 목록은 공지가 없는 정상 상태로 처리하고, 목록 구조나 필수 값 오류는 구분한다.
 * @param response 공지사항 조회 API 응답.
 * @returns 첫 게시글 또는 게시글이 없을 때 null.
 * @throws 목록 형식 또는 첫 게시글의 필수 필드 오류.
 */
export function openingResultNoticeFromResponse(
  response: unknown,
): OpeningResultNotice | null {
  const rows = object(response)?.dlPstL;
  if (!Array.isArray(rows)) {
    throw collectionValidationError("개찰결과 공지사항 응답에 dlPstL 배열이 없습니다.", "dlPstL");
  }
  if (!rows.length) return null;
  const row = object(rows[0]);
  if (
    !row ||
    (typeof row.pstNo !== "string" && typeof row.pstNo !== "number") ||
    typeof row.inptDt !== "string" ||
    typeof row.pstNm !== "string"
  ) {
    const field = !row ? "dlPstL[0]" : [
      typeof row.pstNo !== "string" && typeof row.pstNo !== "number" ? "dlPstL[0].pstNo" : "",
      typeof row.inptDt !== "string" ? "dlPstL[0].inptDt" : "",
      typeof row.pstNm !== "string" ? "dlPstL[0].pstNm" : "",
    ].filter(Boolean).join(", ");
    throw collectionValidationError("개찰결과 공지사항 게시글의 필수 필드가 올바르지 않습니다.", field);
  }
  return {
    bbsNo: openingNoticeBoardNo,
    pstNo: String(row.pstNo),
    inptDt: row.inptDt,
    pstNm: row.pstNm,
  };
}

/**
 * 연기공고와 개찰 공지 중 화면에 표시할 한 건을 선택한다.
 * 개찰 공지가 연기공고보다 최신일 때만 개찰 공지를 우선한다.
 * @param postponement 연기공고.
 * @param opening 개찰 공지.
 * @returns 우선순위에 따라 선택한 공지 또는 null.
 */
export function selectOpeningResultNotice(
  postponement: OpeningResultNotice | null,
  opening: OpeningResultNotice | null,
): OpeningResultNotice | null {
  return opening && (!postponement || opening.inptDt > postponement.inptDt)
    ? opening
    : postponement;
}

/**
 * 공고정보의 복수예비가격 및 예정가격 필드에 연결할 상세 조회 요청을 구성한다.
 * 개찰차수까지 일치하는지 확인해 다른 개찰결과의 가격 정보가 섞이지 않게 한다.
 * @param key 조회 대상 공고 식별자.
 * @param query 가격 정보에 대응하는 조회 조건.
 * @returns 가격 정보 API 경로, 제출 식별자 및 입력 데이터.
 * @throws 조회 조건과 공고 식별자가 일치하지 않을 때.
 */
export function openingResultPriceRequest(
  key: OpeningResultKey,
  query: OpeningResultQuery,
) {
  if (
    query.number !== key.number ||
    query.revision !== key.revision ||
    query.openingRevision !== key.openingRevision
  ) {
    throw new Error("예정가격 조회 조건과 공고 식별자가 일치하지 않습니다.");
  }
  // 예정가격도 외부 상세 조회와 같은 자체번호·차수를 사용한다.
  const source = query.linkedSource ?? key;
  return {
    path: `${prefix}selectRsvePrceInfo.do`,
    submission: `${submissionPrefix}RsvePrceCmpuRsltPL_wframe_popupCnts_selectRsvePrceInfo`,
    input: {
      dlSrchPbancInfoInM: {
        bidPbancNo: source.number,
        bidPbancOrd: source.revision,
        bidClsfNo: query.classification,
        bidPrgrsOrd: key.openingRevision,
        prcmBsneSeCd: query.businessCode,
        blffVrfcYn: "",
      },
    },
  };
}

/**
 * 복수예비가격 및 예정가격 응답의 식별자·목록·선택 객체 형식을 검증한다.
 * 가격 관련 선택 객체의 null과 빈 예비가격 목록은 정상 응답으로 유지한다.
 * @param response 가격 정보 API 원본 응답.
 * @param key 조회 대상 공고 식별자.
 * @param query 가격 정보 조회 조건.
 * @returns 화면 표시 모델에 전달할 가격 정보 묶음.
 * @throws 필수 응답 형식이나 식별자가 올바르지 않을 때.
 */
export function openingResultPriceFromResponse(
  response: unknown,
  key: OpeningResultKey,
  query: OpeningResultQuery,
): OpeningResultPrice {
  // 예정가격 검증에 실제 요청 번호와 차수를 전달한다.
  const lookupKey = query.linkedSource ? { ...key, ...query.linkedSource } : key;
  const data = object(response);
  const pbancInfo = object(data?.pbancInfo);
  const rsvePrceList = data?.rsvePrceList;
  if (
    !pbancInfo ||
    !Array.isArray(rsvePrceList) ||
    !rsvePrceList.every((row) => object(row)) ||
    pbancInfo.bidPbancNo !== lookupKey.number ||
    !sameRevision(pbancInfo.bidPbancOrd, lookupKey.revision) ||
    !sameRevision(pbancInfo.bidPrgrsOrd, key.openingRevision) ||
    String(pbancInfo.bidClsfNo) !== query.classification
  ) {
    const message = "복수예비가격 및 예정가격 응답의 식별자 또는 목록이 올바르지 않습니다.";
    if (!Array.isArray(rsvePrceList) || !rsvePrceList.every((row) => object(row)))
      throw collectionValidationError(message, "rsvePrceList");
    throw openingKeyError(message, "pbancInfo", lookupKey, query, pbancInfo);
  }
  for (const field of [
    "bsisAmtInfo",
    "pcspInfo",
    "plrlRsvePrceCalcInfo",
  ] as const) {
    if (data?.[field] != null && !object(data[field])) {
      throw collectionValidationError(`복수예비가격 및 예정가격 응답의 ${field} 형식이 올바르지 않습니다.`, field);
    }
  }
  return {
    pbancInfo,
    bsisAmtInfo: object(data?.bsisAmtInfo) ?? null,
    pcspInfo: object(data?.pcspInfo) ?? null,
    plrlRsvePrceCalcInfo: object(data?.plrlRsvePrceCalcInfo) ?? null,
    rsvePrceList: rsvePrceList as Record<string, unknown>[],
  };
}

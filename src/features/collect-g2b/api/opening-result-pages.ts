import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import type { OpeningResultEndpoint, OpeningResultKey, OpeningResultQuery } from "@/entities/opening-result/model/opening-result";
import {
  commonOpeningPageSize, openingResultDetail, openingResultListField, openingResultRequest,
  privateOpeningEndpoint, privateOpeningPageSize, privateOpeningRequest,
} from "@/entities/opening-result/model/opening-result-api";
import { postG2b, type G2bRequest } from "./request";

// 실제 HTTP 조회의 공통 및 민간 API 이름을 모두 포함한다.
type DetailEndpoint = OpeningResultEndpoint | typeof privateOpeningEndpoint;

/**
 * 목록 메타데이터에서 안전하게 비교할 수 있는 숫자를 얻는다.
 * @param value API 숫자 또는 숫자 문자열.
 * @returns 유효한 음이 아닌 정수 또는 값이 없으면 undefined.
 */
function count(value: unknown) {
  // 공란과 0을 구별한다.
  const text = String(value ?? "");
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) ? number : undefined;
}

/**
 * 최초 응답이나 저장된 목록에 후속 페이지가 남아 있는지 확인한다.
 * @param rows 상세에 저장된 결과 배열.
 * @returns 보고된 전체 건수에 미달하거나 다음 행 표시가 있으면 참.
 */
export function openingResultHasMore(rows: unknown): boolean {
  // 항목이 없는 목록이나 페이징 근거가 없는 저장본은 미완료로 단정하지 않는다.
  if (!Array.isArray(rows) || !rows.length) return false;
  const total = count(rows[0]?.totCnt);
  return (total !== undefined && total > rows.length) || rows.at(-1)?.nextRowYn === "Y";
}

/**
 * 쪽 번호나 전체 건수 변경과 관계없이 반복된 응답 목록을 식별한다.
 * @param rows 한 페이지에서 반환한 배열.
 * @param privateNotice 민간 분류이면 기존 반복 판정 열을 사용한다.
 * @returns 반복 여부 확인에 사용하는 행 고유값 묶음.
 */
function pageSignature(rows: Record<string, unknown>[], privateNotice: boolean) {
  // 민간의 기존 비교 열과 원본 목록의 비교 동작을 유지한다.
  if (privateNotice) {
    return JSON.stringify(rows, ["rowNum", "ibxOnbsRnkg", "etpsUntyGrpNo", "ibxBzmnRegNo", "ibxGrpNm", "ibxBdngAmt", "ibxSlprRcptnDt"]);
  }
  // 공통 API는 업무별 열이 다르므로 페이지 메타데이터만 제거한다.
  return JSON.stringify(rows,
    /**
     * 같은 업체 목록의 반복만 비교할 수 있게 페이지별 메타데이터를 뺀다.
     * @param key 응답 객체에서 직렬화할 필드 이름.
     * @param value 비교용으로 저장할 원본 값.
     * @returns 업체 데이터의 값 또는 생략할 페이징 필드의 undefined.
     */
    function omitPaging(key, value) {
      // 행의 실제 값은 보존하며 페이지를 바꾸면 달라지는 정보만 제거한다.
      return key === "currentPage" || key === "recordCountPerPage" || key === "totCnt" ||
        key === "nextRowYn" || key === "rowNum" ? undefined : value;
    });
}

/**
 * 검증된 상세와 후속 응답의 목록을 모아 전 페이지가 확인된 경우에만 반환한다.
 * @param detail 최초 상세 요청에서 검증을 통과한 응답.
 * @param key 현재 저장 작업의 공고·차수 키.
 * @param query 요청 분류와 연계기관의 경우 외부 식별자를 담은 조회 조건.
 * @param endpoint 최초 상세의 실제 API.
 * @param request 최초 상세에서 확보한 세션.
 * @param menu 공통 조회에서 기존에 사용하는 메뉴 정보.
 * @returns 목록 필드만 전체 배열로 교체한 상세 또는 페이지 조회 대상이 아닌 최초 상세.
 * @throws 응답 형식, 식별자, 페이지 진행 조건이나 HTTP 요청이 올바르지 않을 때.
 */
export async function collectOpeningPages(
  detail: Record<string, unknown>,
  key: OpeningResultKey,
  query: OpeningResultQuery,
  endpoint: DetailEndpoint,
  request: G2bRequest,
  menu?: string,
) {
  // 상태·업무 유형에 따라 실제 페이지 배열만 수집한다.
  const field = openingResultListField(endpoint);
  if (!field) return detail;
  const responseField = `result.${field}`;
  const initial = detail[field];
  const privateNotice = endpoint === privateOpeningEndpoint;
  const pageSize = privateNotice ? privateOpeningPageSize : commonOpeningPageSize;
  // 정상 빈 배열과 민간의 완료된 최초 상세는 기존 수집 동작을 유지한다.
  if (!Array.isArray(initial) || initial.length === 0 || (privateNotice && !openingResultHasMore(initial))) return detail;

  // 저장 키와 다른 연계기관 원본번호가 있으면 실제 조회 식별자를 사용한다.
  const source = query.linkedSource ?? key;
  const name = privateNotice ? "민간 개찰결과" : "개찰결과";
  // 민간은 별도 목록 제출로 1페이지부터, 공통은 이미 받은 1페이지 다음부터 요청한다.
  let total = count(initial[0]?.totCnt);
  const rows: Record<string, unknown>[] = [];
  const seenPages = new Set<string>();
  for (let page = 1; ; page++) {
    let pageRows: unknown = initial;
    if (privateNotice || page > 1) {
      // 요청 경로와 제출 ID를 각 API에서 유지하며 페이지 번호만 바꾼다.
      const config = privateNotice ? privateOpeningRequest(query, page) : openingResultRequest(key, query, page);
      const response = await postG2b(config.path, config.submission, config.input, request, privateNotice ? undefined : menu);
      // 민간 목록 응답은 배열만 받고 공통 응답은 기존 상세 검증을 다시 적용한다.
      pageRows = privateNotice
        ? response.result?.[field]
        : openingResultDetail(endpoint, response, key, query)[field];
    }
    // 배열과 개별 행을 확인하고 완료 전 빈 페이지를 실패 처리한다.
    if (!Array.isArray(pageRows) || !pageRows.length || pageRows.length > pageSize) {
      throw collectionValidationError(`${name} 목록 페이지가 올바르지 않습니다.`, responseField);
    }
    // 원본이 제공한 공고·분류·페이지 식별자와 전체 건수의 일관성을 검증한다.
    for (const row of pageRows) {
      // 재입찰 목록은 이력 행에 다른 진행차수를 포함할 수 있어 상세 맵의 진행차수를 검증 기준으로 쓴다.
      if (!row || typeof row !== "object" || Array.isArray(row) ||
        (row.bidPbancNo != null && row.bidPbancNo !== source.number) ||
        (row.bidPbancOrd != null && count(row.bidPbancOrd) !== count(source.revision)) ||
        (field !== "reBidInfo" && row.bidPrgrsOrd != null && count(row.bidPrgrsOrd) !== count(key.openingRevision)) ||
        (row.bidClsfNo != null && String(row.bidClsfNo) !== query.classification) ||
        (count(row.currentPage) !== undefined && count(row.currentPage) !== page)) {
        throw collectionValidationError(`${name} 목록이 요청한 페이지 또는 공고와 다릅니다.`, responseField);
      }
      const reported = count(row.totCnt);
      if (total !== undefined && reported !== undefined && reported !== total) {
        throw collectionValidationError(`${name} 총 건수가 변경되었습니다.`, `${responseField}.totCnt`);
      }
      total ??= reported;
    }
    // 다른 페이지 번호로 같은 목록을 반환하면 중복 저장을 방지한다.
    const signature = pageSignature(pageRows, privateNotice);
    if (seenPages.has(signature)) {
      throw collectionValidationError(`${name} 목록 페이지가 반복되었습니다.`, responseField);
    }
    seenPages.add(signature);
    // 마지막 행의 다음 여부와 누적 건수가 모두 원본의 종료 정보를 만족해야 한다.
    rows.push(...pageRows);
    const next = pageRows.at(-1)?.nextRowYn;
    if ((total !== undefined && (rows.length > total ||
      (rows.length === total && next === "Y") || (rows.length < total && next === "N"))) ||
      (total === undefined && next !== "Y" && next !== "N" &&
        (privateNotice || page > 1 || pageRows.length === pageSize))) {
      throw collectionValidationError(`${name} 목록의 종료 정보가 일치하지 않습니다.`, responseField);
    }
    // 전체 수신이 확인되면 최초 상세의 나머지 응답을 그대로 보존한다.
    if (rows.length === total || next === "N" || (total === undefined && next !== "Y")) {
      return { ...detail, [field]: rows };
    }
  }
}

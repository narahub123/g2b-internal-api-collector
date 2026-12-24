import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import type { OpeningResultQuery } from "@/entities/opening-result/model/opening-result";
import { privateOpeningPageSize, privateOpeningRequest } from "@/entities/opening-result/model/opening-result-api";
import { postG2b, type G2bRequest } from "./request";

/**
 * 목록 메타데이터에서 안전하게 비교할 수 있는 숫자를 얻는다.
 * @param value 나라장터가 숫자 또는 숫자 문자열로 반환하는 값.
 * @returns 유효한 음이 아닌 정수 또는 값이 없는 경우 undefined.
 */
function count(value: unknown) {
  // 공란을 0으로 오인하지 않도록 숫자 형식을 먼저 확인한다.
  const text = String(value ?? "");
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) ? number : undefined;
}

/**
 * 저장된 민간 목록이 추가 페이지를 필요로 하는지 판정한다.
 * @param detail 최초 민간 상세 또는 이전에 저장한 전체 상세.
 * @returns 전체 건수 미달이나 후속 페이지 표시가 있으면 참.
 */
export function privateOpeningHasMore(detail: Record<string, unknown>): boolean {
  // 기존 빈 목록과 숫자로 판정할 수 있는 최근 일부 목록을 구별한다.
  const rows = detail.oobsRsltList;
  if (!Array.isArray(rows) || rows.length === 0) return false;
  const total = count(rows[0]?.totCnt);
  return (total !== undefined && total > rows.length) || rows.at(-1)?.nextRowYn === "Y";
}

/**
 * 민간 상세의 목록이 일부면 전용 목록 제출로 1페이지부터 순서대로 조회한다.
 * 수집이 끝난 뒤에만 기존 상세 구조의 목록을 교체한다.
 * @param detail 최초 요청에서 식별자와 필수 배열을 검증한 상세.
 * @param query 동일 공고·차수·분류의 조회 조건.
 * @param request 최초 상세에 사용한 익명 세션.
 * @returns 전체 목록을 담은 개찰 상세.
 * @throws 목록 응답, 식별자 또는 종료 조건이 올바르지 않거나 요청이 실패할 때.
 */
export async function collectPrivateOpeningPages(
  detail: Record<string, unknown>,
  query: OpeningResultQuery,
  request: G2bRequest,
) {
  // 최초 응답으로 전체가 확보된 경우 추가 요청 없이 저장한다.
  if (!privateOpeningHasMore(detail)) return detail;
  // 최초 응답과 이후 페이지의 건수를 비교하고 페이지 순서대로 결과를 모은다.
  const initial = detail.oobsRsltList as Record<string, unknown>[];
  let total = count(initial[0]?.totCnt);
  const rows: Record<string, unknown>[] = [];
  const seenPages = new Set<string>();
  // 번호가 있는 목록 제출을 1페이지부터 진행한다.
  for (let page = 1; ; page++) {
    // 최초 상세와 같은 공고·분류를 전용 목록 제출로 요청한다.
    const config = privateOpeningRequest(query, page);
    const payload = await postG2b(config.path, config.submission, config.input, request);
    // 완료 전에 빈 목록을 반환하거나 잘못된 행이 있으면 부분 결과를 폐기한다.
    const pageRows = payload.result?.oobsRsltList;
    if (!Array.isArray(pageRows) || !pageRows.length || pageRows.length > privateOpeningPageSize) {
      throw collectionValidationError("민간 개찰결과 목록 페이지가 올바르지 않습니다.", "result.oobsRsltList");
    }
    // 페이지별로 바뀌는 메타데이터를 제외하고 같은 목록의 반복 반환을 검출한다.
    const signature = JSON.stringify(pageRows, ["rowNum", "ibxOnbsRnkg", "etpsUntyGrpNo", "ibxBzmnRegNo", "ibxGrpNm", "ibxBdngAmt", "ibxSlprRcptnDt"]);
    if (seenPages.has(signature)) {
      throw collectionValidationError("민간 개찰결과 목록 페이지가 반복되었습니다.", "result.oobsRsltList");
    }
    seenPages.add(signature);
    // 목록 응답에서 제공하는 식별자·페이지 번호·총 건수가 현재 요청과 일치하는지 확인한다.
    for (const row of pageRows) {
      if (!row || typeof row !== "object" || Array.isArray(row) ||
        (row.bidPbancNo != null && row.bidPbancNo !== query.number) ||
        (row.bidPbancOrd != null && count(row.bidPbancOrd) !== count(query.revision)) ||
        (row.bidPrgrsOrd != null && count(row.bidPrgrsOrd) !== count(query.openingRevision)) ||
        (row.bidClsfNo != null && String(row.bidClsfNo) !== query.classification) ||
        (count(row.currentPage) !== undefined && count(row.currentPage) !== page)) {
        throw collectionValidationError("민간 개찰결과 목록이 요청한 페이지 또는 공고와 다릅니다.", "result.oobsRsltList");
      }
      const reported = count(row.totCnt);
      if (total !== undefined && reported !== undefined && reported !== total) {
        throw collectionValidationError("민간 개찰결과 총 건수가 변경되었습니다.", "result.oobsRsltList.totCnt");
      }
      total ??= reported;
    }
    // 모든 행을 원본 순서대로 붙이고 마지막 행의 후속 페이지 표시를 확인한다.
    rows.push(...pageRows);
    const next = pageRows.at(-1)?.nextRowYn;
    if ((total !== undefined && (rows.length > total ||
      (rows.length === total && next === "Y") || (rows.length < total && next === "N"))) ||
      (total === undefined && next !== "Y" && next !== "N")) {
      throw collectionValidationError("민간 개찰결과 목록의 종료 정보가 일치하지 않습니다.", "result.oobsRsltList");
    }
    // 전체 수신을 확인한 뒤 최초 상세의 다른 영역과 병합한다.
    if (rows.length === total || next === "N") return { ...detail, oobsRsltList: rows };
  }
}

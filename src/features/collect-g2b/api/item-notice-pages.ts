import type { NoticeKey } from "@/entities/notice";
import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { collectPages } from "./collect-pages";
import { postG2b } from "./request";

// 일반·경쟁적대화 원본의 공통 페이징 기본 행 수다.
const itemPageSize = 10;

/**
 * 공고 상세가 반환하는 페이지 번호, 건수 및 품목 순번을 비교할 수 있게 변환한다.
 * @param value 원본의 숫자 또는 숫자 문자열.
 * @returns 안전한 음이 아닌 정수 또는 유효한 수가 없는 경우 undefined.
 */
function itemPageNumber(value: unknown) {
  // 비어 있는 문자열은 숫자 0과 구분한다.
  const text = String(value ?? "").trim();
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) ? number : undefined;
}

/**
 * 공통 품목 상세의 첫 응답과 후속 구매대상물품을 조회하고 기존 응답 배열에 병합한다.
 * @param key 공고번호와 정규화한 공고차수.
 * @param methodCode 기존 상세 요청이 보내는 낙찰방법 코드.
 * @param submission 기존 상세 요청이 사용하는 제출 식별자.
 * @returns 첫 응답의 본문과 페이지·행 순서를 유지한 구매대상물품.
 * @throws API 요청이 실패하거나 전체 물품 목록을 검증할 수 없는 경우.
 */
export async function fetchItemNoticePages(key: NoticeKey, methodCode: string, submission: string) {
  // 원본 WebSquare 요청은 기본 페이지 크기를 선택할 때 행 수 필드를 공란으로 보낸다.
  const request = { bidPbancNo: key.number, bidPbancOrd: key.revision, scsbdMthdCd: methodCode, recordCountPerPage: "" };
  // 첫 페이지의 표 유형을 후속 페이지에도 적용한다.
  let internalItems = false;
  // 한 번 확인한 건수는 이후 페이지에 메타데이터가 없을 때도 사용한다.
  let expectedTotal: number | undefined;
  // 다음 요청이 명시적으로 예고된 경우 빈 응답을 오류로 구분한다.
  let expectedNext = false;
  // 현재 표시하는 품목 배열에서 다른 페이지에 반복되는 품목을 찾는다.
  const itemNumbers = new Set<number>();

  // 공통 순회에 품목 상세 전용 요청과 검증을 전달한다.
  const pages = await collectPages({
    /**
     * 첫 페이지와 동일한 제출 조건으로 현재 페이지의 품목 상세를 조회한다.
     * @param number 요청할 페이지 번호.
     * @returns 공고 상세 API 원본 응답.
     * @throws 나라장터 상세 조회가 실패한 경우.
     */
    fetchPage: (number) => postG2b("/pn/pnp/pnpe/ItemBidPbac/selectItemAnncMngV.do", submission, {
      dmItemMap: { ...request, currentPage: number },
    }),
    /**
     * 최초 공고 유형에 맞는 원본 물품 배열을 읽는다.
     * @param response 공고 상세 API 원본.
     * @param number 요청할 페이지 번호.
     * @returns 표시할 실제 물품 배열 또는 물품이 없는 첫 응답의 빈 배열.
     * @throws 후속 응답에 배열이 없거나 목록 형식이 잘못된 경우.
     */
    readRows(response, number): Record<string, unknown>[] {
      // 일반공고의 내부 물품표는 원본 JS에서 일반 배열을 같은 테이블의 데이터로 매핑할 수 있다.
      if (number === 1) internalItems = response.dmItemMap?.iritemClsfNoUseYn === "Y" && response.dmItemMap?.scsbdMthdCd !== "낙030008";
      const rows = internalItems ? response.dmItrlItemItemList ?? response.dmItemItemList : response.dmItemItemList;
      // 물품이 없는 공고의 이전 응답 형식은 허용하되 후속 응답에 목록이 빠지면 실패로 기록한다.
      if (rows == null && number === 1) return [];
      if (!Array.isArray(rows)) throw collectionValidationError("구매대상물품 페이지 배열이 올바르지 않습니다.", "dmItemItemList", key);
      return rows;
    },
    /**
     * 공고차수, 페이지 정보 및 이전에 읽은 품목을 대조한다.
     * @param page 검증할 응답과 물품 배열.
     * @param previous 복수 페이지가 확인된 시점에 검증할 최초 페이지.
     * @throws 요청과 응답의 식별자가 다르거나 누락·반복 페이지가 확인된 경우.
     */
    validatePage({ response, rows, number, received }, previous) {
      // 같은 공고번호, 차수 및 제목이 확인된 응답만 사용한다.
      const detail = response.dmItemMap;
      const revision = String(detail?.bidPbancOrd);
      if (detail?.bidPbancNo !== key.number || !/^\d{1,3}$/.test(revision) ||
          revision.padStart(3, "0") !== key.revision || typeof detail.bidPbancNm !== "string" || !detail.bidPbancNm.trim()) {
        throw collectionValidationError("요청한 공고의 상세 응답을 받지 못했습니다.", "dmItemMap", key, { number: detail?.bidPbancNo, revision });
      }
      // 응답의 명시적 페이지 번호와 건수 정보를 원본 상세와 마지막 물품에서 읽는다.
      const last = rows.at(-1);
      const responsePage = last?.currentPage ?? detail.currentPage;
      const total = itemPageNumber(rows[0]?.totCnt) ?? itemPageNumber(detail.totCnt) ?? itemPageNumber(response.totCnt);
      // 현재 응답이 전체 건수를 생략하면 앞서 확인한 값을 사용한다.
      const knownTotal = total ?? expectedTotal;
      // 후속 응답에서 물품과 상세가 모두 페이지 번호를 제공하면 두 위치가 모두 요청과 일치해야 한다.
      const detailPageMismatch = number > 1 && detail.currentPage != null &&
        String(detail.currentPage).trim() !== "" && itemPageNumber(detail.currentPage) !== number;
      // 예고된 후속 페이지가 비거나 페이지 번호·전체 건수가 서로 어긋나면 저장하지 않는다.
      if (detailPageMismatch || (responsePage != null && String(responsePage).trim() && itemPageNumber(responsePage) !== number) ||
          (!rows.length && (expectedNext || (knownTotal !== undefined && received < knownTotal))) ||
          (total !== undefined && expectedTotal !== undefined && total !== expectedTotal) ||
          (knownTotal !== undefined && received > knownTotal)) {
        throw collectionValidationError("구매대상물품의 페이지 번호 또는 건수가 일치하지 않습니다.", "dmItemItemList", key);
      }
      // 앞에서 확인한 전체 건수는 이후 페이지에 값이 없는 경우에도 유지한다.
      expectedTotal ??= total;
      // 확인용 다음 페이지가 비면 단일 페이지의 기존 순번 허용 규칙을 유지한다.
      if (number === 1 || !rows.length) return;
      // 두 번째 페이지에 물품이 있으면 복수 페이지가 확정되므로 최초 페이지부터 순번을 검사한다.
      const rowsToValidate = number === 2 && previous ? [...previous.rows, ...rows] : rows;
      for (const row of rowsToValidate) {
        // 숫자와 숫자 문자열을 동일 순번으로 비교한다.
        const sequence = itemPageNumber(row?.bidPbancItemSqno);
        // 잘못된 후속 응답을 기존 상세에 병합하지 않는다.
        if (!sequence || itemNumbers.has(sequence)) {
          throw collectionValidationError("복수 페이지 구매대상물품의 순번이 누락되거나 반복됐습니다.", "dmItemItemList", key);
        }
        // 이후 페이지의 순번 중복 검사에서 현재 행을 비교할 수 있게 기록한다.
        itemNumbers.add(sequence);
      }
    },
    /**
     * 전체 건수나 다음 페이지 정보, 기본 행 수 순으로 조회를 계속할지 판단한다.
     * @param page 현재 페이지 및 누적 품목 정보.
     * @returns 다음 페이지 요청이 필요하면 참.
     */
    hasNextPage({ rows, received }) {
      // 원본 P 페이징의 전체 건수와 응답의 후속 페이지 힌트를 우선 사용한다.
      const next = rows.at(-1)?.nextRowYn;
      expectedNext = expectedTotal !== undefined ? received < expectedTotal : next === "Y";
      // 명시적인 정보가 없을 때는 10행이 가득 찬 경우에만 다음 페이지를 확인한다.
      return expectedNext || (expectedTotal === undefined && next !== "N" && rows.length >= itemPageSize);
    },
  });

  // 첫 페이지의 다른 데이터는 유지하고 기존 물품 배열만 원본 순서로 병합한다.
  const first = pages[0].response;
  const regular = pages.flatMap(({ response }) => Array.isArray(response.dmItemItemList) ? response.dmItemItemList : []);
  // 내부 물품표는 원본이 별도 배열을 제공하면 그 값을 보존하고 없으면 일반 배열을 사용한다.
  const internal = pages.flatMap(({ response }) => Array.isArray(response.dmItrlItemItemList)
    ? response.dmItrlItemItemList : internalItems && Array.isArray(response.dmItemItemList) ? response.dmItemItemList : []);
  // 추가 조회에서 실제 물품이 없고 내부 표 별칭이 필요하지 않으면 첫 응답 구조를 그대로 사용한다.
  if (pages.every(({ number, rows }) => number === 1 || !rows.length) &&
      (!internalItems || Array.isArray(first.dmItrlItemItemList) || !internal.length)) return first;
  return {
    ...first,
    ...(Array.isArray(first.dmItemItemList) || regular.length ? { dmItemItemList: regular } : {}),
    ...(internalItems || Array.isArray(first.dmItrlItemItemList) ? { dmItrlItemItemList: internal } : {}),
  };
}

import { attachmentGroup } from "@/shared/model/g2b/g2b-attachments";
import { decodeHTMLStrict } from "entities";
import type { Notice, NoticeKey } from "./types";

// 통합검색에서 기타 입찰공고를 식별하는 조달업무구분 코드.
export const etcNoticeBusinessCode = "09";

/**
 * 나라장터 공개 입찰공고 상세로 연결할 주소를 구성한다.
 * @param key 수집 자료 또는 연관 공고의 번호와 차수.
 * @param businessCode 확인된 공고의 조달업무구분 코드.
 * @returns 공고 식별자와 확인된 업무구분을 포함한 나라장터 원본 상세 주소.
 */
export function originalNoticeHref({ number, revision }: NoticeKey, businessCode?: string) {
  // 관련공고와 일반 공고가 같은 공개 상세 메뉴를 사용한다.
  return buildOriginalNoticeHref("PNPE027_01", { number, revision }, businessCode);
}

/**
 * 민간 관련공고를 내부에서 열 수 없을 때 원래 공개 메뉴로 연결한다.
 * @param key 민간 응답에 들어 있는 원본 공고번호와 차수.
 * @returns 원본 식별자를 쿼리에 전달하는 나라장터 상세 주소.
 */
export function originalPrivateRelatedNoticeHref(key: NoticeKey) {
  // 민간 관련공고 원본 링크는 조달업무구분 없이 번호와 차수만 전달한다.
  return buildOriginalNoticeHref("NNBB002_01", key);
}

/**
 * 공고 유형에 맞는 공개 메뉴에 공고번호와 차수, 확인된 업무구분을 전달한다.
 * @param menu 공개 입찰 상세 또는 민간 공고 상세 메뉴 식별자.
 * @param key 원본에서 조회할 공고번호와 차수.
 * @param businessCode 확인된 조달업무구분 코드.
 * @returns 식별 값이 쿼리에 인코딩된 나라장터 원본 상세 주소.
 */
function buildOriginalNoticeHref(menu: "PNPE027_01" | "NNBB002_01", key: NoticeKey, businessCode?: string) {
  // 번호와 차수는 공개 메뉴 유형과 관계없이 필수 쿼리 값으로 전달한다.
  const params = new URLSearchParams({
    bidPbancNo: key.number,
    bidPbancOrd: key.revision,
  });

  // 업무구분이 확인된 공고만 원본 상세에 해당 값을 전달한다.
  if (businessCode) {
    params.set("prcmBsneSeCd", businessCode);
  }

  // 선택한 공개 메뉴와 인코딩한 쿼리를 합쳐 이동 주소를 반환한다.
  return `https://www.g2b.go.kr/link/${menu}/single/?${params}`;
}

/**
 * 저장된 원본 상세의 업무구분을 우선하고, 원본에서 누락된 경우 전용 수집 유형으로 보완한다.
 * @param notice 원본 상세와 전용 수집 표시를 가진 저장 공고.
 * @returns 확인한 업무구분 코드. 원본과 수집 출처에서 확인할 수 없으면 undefined.
 */
function originalNoticeBusinessCode(notice: Notice) {
  // 유형별 원본 상세에서 저장된 업무구분을 읽는다.
  const code = noticeDetail(notice.payload).prcmBsneSeCd;
  // 공백을 제거한 원본 코드가 있으면 그대로 사용한다.
  const businessCode = typeof code === "string" ? code.trim() : "";
  if (businessCode) return businessCode;

  // 전용 수집 표시가 확인된 경우에만 응답에서 생략될 수 있는 업무구분을 복원한다.
  if (notice.documents?.technicalService) return "05";
  if (notice.documents?.foreignGoods) return "02";
  // 업무구분을 알 수 없는 공고는 번호와 차수만으로 연결한다.
  return undefined;
}

/**
 * 저장 공고의 원본 이동 주소를 유형에 맞게 준비한다.
 * @param notice 원본 응답, 저장 식별자와 수집 출처를 가진 공고.
 * @returns 일반 또는 민간 공고의 원본 주소. 연계기관은 공고서 링크를 제공하므로 undefined.
 */
export function getNoticeOriginalHref(notice: Notice) {
  // 연계기관의 외부 이동은 상세 본문의 공고서 필드에서 제공한다.
  if (notice.documents?.linkedInstitution === true) return undefined;

  // 민간 공고는 전용 공개 메뉴로 연결하고 그 외 공고는 공통 공개 메뉴로 연결한다.
  const menu = privateNoticeResult(notice.payload) ? "NNBB002_01" : "PNPE027_01";
  // 메뉴와 별도로 확인한 업무구분을 공통 쿼리 생성에 사용한다.
  return buildOriginalNoticeHref(menu, notice, originalNoticeBusinessCode(notice));
}

/**
 * 저장된 상세 응답에서 기타 공고의 데이터 맵을 읽는다.
 * @returns 기타 공고의 원본 필드 또는 일반 공고인 경우 undefined.
 */
export function etcNoticeDetail(payload: Record<string, unknown>) {
  const detail = payload.dlUntyBidPbancM;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    return detail as Record<string, unknown>;
  }
}

/**
 * 누리장터 전용 API로 수집한 공고의 원본 result 맵을 읽는다.
 * 이전 상세 응답은 기존 표시 경로에서 읽을 수 있도록 undefined를 반환한다.
 */
export function privateNoticeResult(payload: Record<string, unknown>) {
  const result = payload.result;
  if (result && typeof result === "object" && !Array.isArray(result) && "bidPbancMap" in result) {
    return result as Record<string, unknown>;
  }
}

/**
 * 업무별 상세 데이터 맵에서 원본 공고 필드를 읽는다.
 * @param payload 저장된 공고 상세 API 응답.
 * @returns 일반·외자·리스·비축·기타 상세 필드. 맵이 없으면 빈 객체.
 */
export function noticeDetail(payload: Record<string, unknown>) {
  // 일반 상세 구조를 우선 유지하고 외자·리스·비축 전용 맵은 별도 원본 경로에서 읽는다.
  return etcNoticeDetail(payload) ??
    (payload.dmItemMap as Record<string, unknown> | undefined) ??
    (payload.dlBidPbancM as Record<string, unknown> | undefined) ?? {};
}

/**
 * 공고일반과 상단 제목이 공유하는 상태 강조 문구를 원본 표시 조건으로 결정한다.
 * @param notice 공고 유형과 상태 플래그를 제공하는 저장 공고.
 * @returns 긴급공고와 최종공고 안내 중 표시할 문구를 나열한 배열.
 */
export function getNoticeTitleHighlights({ payload, documents }: Notice): string[] {
  // 연계기관과 민간은 제목 상태 강조 대상에서 제외한다.
  if (documents?.linkedInstitution || privateNoticeResult(payload)) return [];
  // 기타와 외자 전용 응답은 각각 기존 표시 모델이 선택하는 상세 맵을 우선 사용한다.
  const etc = etcNoticeDetail(payload);
  const foreign = documents?.foreignGoods && payload.dlBidPbancM !== undefined
    ? payload.dlBidPbancM as Record<string, unknown> : undefined;
  const detail = etc ?? foreign ?? noticeDetail(payload);
  // 이전 외자 저장본도 업무구분으로 식별하고 기타에는 긴급 표시를 적용하지 않는다.
  const isForeign = Boolean(foreign) || detail.prcmBsneSeCd === "02";
  const urgent = !etc && detail.emrgPbancYn === "Y";
  // 리스와 비축은 최종 상태가 아니면 표시하고, 외자와 기타는 값이 있는 비최종 상태에 표시한다.
  const last = detail.lastPbancYn;
  // 이전 일반 저장본은 명시적인 N을 쓰는 기존 표시 조건을 유지한다.
  const nonFinal = documents?.lease || documents?.reserve ? last !== "Y" : etc || isForeign
    ? typeof last === "string" && last.trim().length > 0 && last !== "Y"
    : last === "N";
  // 두 상태가 해당하면 긴급공고 문구를 먼저 전달한다.
  return [
    ...(urgent ? ["(긴급공고)"] : []),
    ...(nonFinal ? ["(최종 공고가 아닙니다.)"] : []),
  ];
}

/**
 * 민간공고의 공고종류를 공통코드 이름, 상세의 이름, 원본 코드 순으로 읽는다.
 * 공통코드 응답이 없는 저장본에서도 상세에 표시할 이름을 얻을 수 있다.
 */
export function privateNoticeKind(detail: Record<string, unknown>, codeNames: Notice["privateCodeNames"]) {
  const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "";
  const code = text(detail.pbancKndCd);
  return codeNames?.["공44PN000"]?.[code] ?? (text(detail.pbancKndCdNm) || code);
}

/**
 * 저장된 공고종류로 사용자 화면에서 제외할 모의공고를 판별한다.
 * 원본의 괄호는 HTML 엔티티로 저장될 수 있으며, 괄호 안 상태는 공고종류에 영향을 주지 않는다.
 */
export function isMockNotice(notice: Pick<Notice, "payload" | "privateCodeNames">) {
  const payload = notice.payload ?? {};
  const privateDetail = privateNoticeResult(payload)?.bidPbancMap;
  const kind = privateDetail && typeof privateDetail === "object" && !Array.isArray(privateDetail)
    ? privateNoticeKind(privateDetail as Record<string, unknown>, notice.privateCodeNames)
    : noticeDetail(payload).pbancKndNm;
  if (typeof kind !== "string") return false;
  const label = decodeHTMLStrict(kind).trim();
  return label === "모의공고" || /^모의공고\(\s*[^\s()][^()]*\)$/.test(label);
}

/**
 * 저장한 공고 원본에서 파일첨부 목록을 소유하는 그룹을 확인한다.
 * @returns 유효한 첨부 그룹 식별자 또는 undefined.
 */
export function noticeAttachmentGroup(payload: Record<string, unknown>) {
  const privateDetail = privateNoticeResult(payload)?.bidPbancMap;
  if (privateDetail && typeof privateDetail === "object" && "untyAtchFileNo" in privateDetail) {
    return attachmentGroup(privateDetail.untyAtchFileNo);
  }
  return attachmentGroup(etcNoticeDetail(payload)?.untyAtchFileNo ??
    noticeDetail(payload).itemPbancUntyAtchFileNo);
}

/**
 * 수집, 표시, 다운로드가 모두 현재 경쟁적대화 교부본의 첨부 그룹을 사용하도록 확인한다.
 * @param payload 저장 또는 수집 중인 공고 상세 API 원본.
 * @returns 교부일시와 유효한 파일 그룹이 있는 경쟁적대화 공고의 첨부 그룹.
 */
export function finalRfpAttachmentGroup(payload: Record<string, unknown>) {
  // 일반 공고 및 다른 상세의 데이터는 교부 첨부로 취급하지 않는다.
  if (noticeDetail(payload).scsbdMthdCd !== "낙030008" || etcNoticeDetail(payload) || privateNoticeResult(payload)) return undefined;
  // 경쟁적대화 응답에서 현재 교부 차수의 원본 맵을 읽는다.
  const issuance = payload.dmLastRfpDtbn;
  // 미교부 또는 교부 정보가 없는 과거 저장본에는 첨부를 연결하지 않는다.
  if (!issuance || typeof issuance !== "object" || !("rfpDtbnDt" in issuance) ||
      typeof issuance.rfpDtbnDt !== "string" || !issuance.rfpDtbnDt.trim()) return undefined;
  // 나라장터가 현재 교부본에 연결한 유효한 통합첨부번호만 사용한다.
  return attachmentGroup("untyAtchFileNo" in issuance ? issuance.untyAtchFileNo : undefined);
}

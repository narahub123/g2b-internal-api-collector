import { decodeHTMLStrict } from "entities";

// 민간 상세와 개찰 수집이 같은 네 가지 업무 코드를 사용한다.
export const privateNoticeBusinessCodes: ReadonlySet<unknown> = new Set(["21", "22", "23", "24"]);

/**
 * 업무 코드가 같은 전용 상세와 개찰 경로를 사용하는 리스 업무인지 판별한다.
 * @param code 나라장터의 원본 조달업무구분 코드.
 * @returns 내자·외자·일반용역 리스 코드면 참.
 */
export function isLeaseBusinessCode(code: unknown): code is "10" | "11" | "14" {
  // 원본에서 구분하는 세 업무에만 리스 전용 처리를 적용한다.
  return code === "10" || code === "11" || code === "14";
}

// MainBidPbancM.js의 입찰공고 상세 분류를 사용한다. 물품은 수집 응답의 명칭으로 표시한다.
const businessLabels = {
  "01": "물품(내자)",
  "02": "물품(외자)",
  "03": "일반용역",
  "04": "일반용역(외자)",
  "05": "기술용역",
  "07": "공사",
  "09": "기타",
  "10": "리스(내자)",
  "11": "리스(외자)",
  "12": "비축(내자)",
  "13": "비축(외자)",
  "14": "리스(일반용역)",
} as const;

// 민간공고의 저장 코드별 배지 문구를 정의한다.
const privateNoticeBadgeLabels = {
  "21": "민간물품",
  "22": "민간일반용역",
  "24": "민간공사",
} as const;

// 입찰공고 목록에서 민간 선택지를 조회할 때 배지와 같은 업무 코드를 사용한다.
export const privateNoticeFilterCodes: readonly string[] = Object.keys(privateNoticeBadgeLabels);

/** 업무구분 배지에 표시할 문구와 선택적인 색상 키다. */
export type G2bBusiness = {
  // 배지에 표시하는 업무구분 명칭이다.
  label: string;
  // 등록된 업무에만 적용하는 배지 색상 키다.
  code?: keyof typeof businessLabels | keyof typeof privateNoticeBadgeLabels;
};

/**
 * 원본 업무구분 코드가 배지와 공고 목록 조회에서 지원하는 민간 업무인지 확인한다.
 * @param rawCode 문자열 또는 숫자로 저장된 공고의 원본 업무구분 코드.
 * @returns 지원하는 민간 업무 코드. 그 외 값에는 undefined를 반환한다.
 */
export function resolvePrivateNoticeBusinessCode(rawCode: unknown): keyof typeof privateNoticeBadgeLabels | undefined {
  // 문자열과 숫자로 저장된 코드를 같은 키로 비교한다.
  const code = typeof rawCode === "string" || typeof rawCode === "number" ? String(rawCode).trim() : "";
  // 등록된 민간 코드만 반환해 다른 업무의 해석을 호출부에 맡긴다.
  return Object.hasOwn(privateNoticeBadgeLabels, code) ? code as keyof typeof privateNoticeBadgeLabels : undefined;
}

/**
 * 민간공고의 저장 코드로 배지 문구와 색상 키를 결정하고, 나머지는 기존 업무구분 해석을 따른다.
 * @param rawCode 수집 또는 목록 조회에서 읽은 업무구분 코드.
 * @param rawLabel 기존 해석에 사용할 수집 원본의 업무구분 명칭.
 * @returns 표시할 업무구분과 색상 키. 표시할 명칭이 없으면 undefined.
 */
export function resolveG2bBusinessBadge(rawCode: unknown, rawLabel: unknown): G2bBusiness | undefined {
  // 공고 목록 조회와 같은 민간 업무 코드로 배지 문구를 선택한다.
  const code = resolvePrivateNoticeBusinessCode(rawCode);
  // 등록된 민간 코드는 원본 명칭이 비어 있어도 배지 문구를 제공한다.
  if (code) {
    // 민간 코드에 연결된 문구와 색상 키를 배지에 전달한다.
    return { code, label: privateNoticeBadgeLabels[code] };
  }

  // 다른 업무는 기존 코드와 원본 명칭에 따라 배지를 표시하거나 생략한다.
  return resolveG2bBusiness(rawCode, rawLabel);
}

/**
 * 수집 원본을 변경하지 않고 업무구분 배지의 문구와 색상 키를 결정한다.
 * 등록 코드가 우선이며, 명칭만 있는 경우 같은 명칭에 등록된 색상을 사용한다.
 *
 * @returns 표시할 명칭이 없으면 undefined. 미등록 명칭에는 색상 키가 없다.
 */
export function resolveG2bBusiness(
  rawCode: unknown,
  rawLabel: unknown,
): G2bBusiness | undefined {
  const value = typeof rawCode === "string" || typeof rawCode === "number"
    ? String(rawCode).trim()
    : "";
  // 개찰 조회는 앞자리 0이 생략된 외자 코드도 저장할 수 있다.
  const code = value === "2" ? "02" : value;
  if (Object.hasOwn(businessLabels, code)) {
    const registeredCode = code as keyof typeof businessLabels;
    return { code: registeredCode, label: businessLabels[registeredCode] };
  }

  const label = typeof rawLabel === "string" ? decodeHTMLStrict(rawLabel).trim() : "";
  if (!label) return undefined;
  if (label === "내자") return { code: "01", label: businessLabels["01"] };
  if (label === "외자") return { code: "02", label: businessLabels["02"] };
  const match = (Object.keys(businessLabels) as (keyof typeof businessLabels)[])
    .find((key) => businessLabels[key] === label);
  return { label, code: match };
}

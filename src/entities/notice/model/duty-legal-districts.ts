import type { Notice } from "./types";

/** 공고의 누락 지역을 보완하기 위한 조회표 입력 행이다. */
type LegalDistrictLookupRow = {
  /** 선행 0을 포함해 보존하는 지역코드. */
  code: string;
  /** 상위 지역을 포함하는 전체 지역명. */
  name: string;
  /** 존재하는 지역만 조회표에 포함하기 위한 상태. */
  status: "존재" | "폐지";
};

/** 지역의무공동도급에 포함된 한 지역의 가공값. */
export type DutyLgdng = {
  /** 선행 0을 보존한 지역코드. 확인할 수 없으면 null이다. */
  code: string | null;
  /** 원본 또는 사전에서 확인한 지역명. 확인할 수 없으면 null이다. */
  name: string | null;
};

/** 전체 지역명의 순서를 기준으로 정렬한 지역 목록. */
export type OdnDutyLgdngList = DutyLgdng[];

/** 한 워커 또는 일회성 보완 실행에서 공유하는 법정동 조회표. */
export type LegalDistrictLookup = {
  /** 존재하는 법정동코드로 전체 지역명을 찾는다. */
  codeToName: ReadonlyMap<string, string>;
  /** 존재하는 전체 지역명으로 법정동코드를 찾는다. */
  nameToCode: ReadonlyMap<string, string>;
};

/**
 * 법정동 목록을 한 번 읽어 존재하는 지역을 양방향으로 조회할 수 있게 한다.
 * @param rows 지역 조회에서 확인한 코드, 이름, 상태를 담은 목록.
 * @returns 코드와 이름으로 각각 조회할 수 있는 두 맵.
 */
export function buildLegalDistrictLookup(rows: readonly LegalDistrictLookupRow[]): LegalDistrictLookup {
  // 존재하는 코드를 정확히 일치하는 이름으로 보완할 조회표다.
  const codeToName = new Map<string, string>();
  // 존재하는 이름을 정확히 일치하는 코드로 보완할 조회표다.
  const nameToCode = new Map<string, string>();
  // 폐지 행을 건너뛰고 존재하는 행을 두 방향에 등록한다.
  for (const { code, name, status } of rows) {
    // 과거의 폐지 코드가 현재 지역을 보완하는 데 쓰이지 않게 한다.
    if (status !== "존재") continue;
    // 원본 순서에서 먼저 확인한 값으로 같은 키의 조회 결과를 고정한다.
    if (!codeToName.has(code)) codeToName.set(code, name);
    if (!nameToCode.has(name)) nameToCode.set(name, code);
  }
  // 호출자가 수집 또는 보완 작업 전체에서 재사용할 맵을 전달한다.
  return { codeToName, nameToCode };
}

/**
 * 지역 필드를 정리해 원본 비교와 사전 조회에 쓸 값을 만든다.
 * @param value 상세 응답의 지역코드 또는 지역명.
 * @returns 앞뒤 공백이 제거된 값. 문자열이 아니거나 비어 있으면 null이다.
 */
function cleanRegion(value: unknown): string | null {
  // 코드의 선행 0을 보존하고 지역의 내부 공백은 유지한다.
  return typeof value === "string" ? value.trim() || null : null;
}

/**
 * 공사 상세의 개별 지역과 전체 이름을 합쳐 정렬하고 사전으로 누락값을 보완한다.
 * @param notice 원본 공고 상세를 담은 저장 단위.
 * @param lookup 한 수집 실행에서 공유하는 선택 법정동 조회표.
 * @returns 대상 공고의 지역 배열. 지역이 없으면 빈 배열, 대상 외 공고면 undefined다.
 */
export function buildOdnDutyLgdngList(notice: Notice, lookup?: LegalDistrictLookup): OdnDutyLgdngList | undefined {
  // 공사 수집이 저장하는 일반 상세 맵에서 적용 조건과 지역 원본을 읽는다.
  const detail = notice.payload?.dmItemMap as Record<string, unknown> | undefined;
  // 공사이면서 지역의무공동도급이 명시된 경우에만 조회값을 추가한다.
  if (detail?.prcmBsneSeCd !== "07" || detail.rgnDutyJintSyddYn !== "Y") return undefined;

  // 번호별로 코드와 이름을 묶고 두 값이 모두 비어 있는 슬롯은 건너뛴다.
  const individual: OdnDutyLgdngList = [];
  for (const slot of [1, 2, 3]) {
    // 같은 번호의 코드와 이름은 하나의 원본 지역을 가리킨다.
    const code = cleanRegion(detail[`odn${slot}DutyLgdngCd`]);
    const name = cleanRegion(detail[`odn${slot}DutyLgdngNm`]);
    // 값이 하나라도 있어야 전체 이름과 통합할 후보로 보관한다.
    if (code !== null || name !== null) individual.push({ code, name });
  }

  // 표시용 전체 문자열에서 대괄호 안의 이름만 원본 순서대로 읽는다.
  const fullNames = cleanRegion(detail.odnDutyLgdngNm) ?? "";
  // 전체 이름에 대응한 번호별 항목을 기억해 나머지만 뒤에 붙인다.
  const matched = new Set<DutyLgdng>();
  // 전체 이름 순서를 중심으로 통합한 지역 목록이다.
  const merged: OdnDutyLgdngList = [];
  for (const [, rawName] of fullNames.matchAll(/\[([^\[\]]*)\]/g)) {
    // 빈 대괄호는 지역으로 저장하지 않는다.
    const name = cleanRegion(rawName);
    if (name === null) continue;
    // 같은 이름이거나 이름 없이 코드만 있는 항목을 정확히 일치하는 사전 값으로 연결한다.
    let hasMatch = false;
    for (const entry of individual) {
      // 원본 이름이 있으면 사전 이름보다 우선한다.
      const entryName = entry.name ?? (entry.code === null ? undefined : lookup?.codeToName.get(entry.code));
      if (entryName !== name) continue;
      // 명시된 코드를 보존하면서 같은 이름의 원본 지역을 현재 위치에 배치한다.
      matched.add(entry);
      merged.push({ code: entry.code, name });
      hasMatch = true;
    }
    // 번호별 필드에 없던 이름도 전체 목록의 해당 위치에 남긴다.
    if (!hasMatch) merged.push({ code: null, name });
  }
  // 전체 문자열에서 연결되지 않은 항목을 필드 번호순으로 이어 붙인다.
  for (const entry of individual) {
    if (!matched.has(entry)) merged.push(entry);
  }

  // 사전 보완 이후 코드와 이름이 같은 항목을 한 번만 저장한다.
  const seen = new Set<string>();
  const result: OdnDutyLgdngList = [];
  for (const entry of merged) {
    // 원본 값을 먼저 사용하고 비어 있는 값만 사전에서 찾는다.
    const code = entry.code ?? (entry.name === null ? null : lookup?.nameToCode.get(entry.name) ?? null);
    const name = entry.name ?? (entry.code === null ? null : lookup?.codeToName.get(entry.code) ?? null);
    // 두 값을 함께 비교해 처음 나온 지역의 위치를 보존한다.
    const identity = JSON.stringify([code, name]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push({ code, name });
  }
  // 대상인데 지역이 없을 때도 가공을 완료한 빈 배열을 반환한다.
  return result;
}

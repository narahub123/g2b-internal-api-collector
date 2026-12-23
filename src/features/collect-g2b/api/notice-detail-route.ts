import type { NoticeKey } from "@/entities/notice";
import { collectionError } from "@/shared/api/g2b/collection-diagnostic";
import { postG2b } from "./request";
import { unifiedSearchMenu } from "./work-progress";

/**
 * 내자와 일반용역에서 원본 상세 화면이 공유하는 하위 유형 우선순위를 적용한다.
 * @param criteria 조회에서 확인한 낙찰방법 세부기준번호.
 * @param method 조회에서 확인한 낙찰방법 코드.
 * @param catalog 해당 업무구분에서 카탈로그 화면을 여는 기준번호.
 * @param excellent 해당 업무구분에서 우수제품 화면을 여는 기준번호.
 * @returns 일치하는 하위 유형 또는 업무별 기본 상세를 선택할 수 있는 undefined.
 */
function classifyItemSubtype(criteria: string, method: string, catalog: readonly string[], excellent: readonly string[]) {
  // 카탈로그 기준번호가 맞으면 낙찰방법과 관계없이 카탈로그 화면을 우선한다.
  if (catalog.includes(criteria)) return "catalog";
  // 우수제품은 낙찰방법과 해당 업무의 기준번호가 모두 맞아야 한다.
  if (method === "낙030009" && excellent.includes(criteria)) return "excellent-product";
  // 앞 조건에 해당하지 않는 경쟁적대화 공고는 별도 화면으로 분류한다.
  if (method === "낙030008") return "competitive-dialogue";
  // 하위 조건이 없으면 호출자가 업무별 기본 상세를 선택한다.
  return undefined;
}

/**
 * MainBidPbancM.js의 업무구분과 하위 조건으로 일반 상세 유형을 선택한다.
 * 유형별 수집 API 적용 여부는 호출자가 결정한다.
 * @param business 목록 또는 동일 공고의 업무진행으로 확인한 업무구분.
 * @param method 하위 화면을 선택하는 낙찰방법 코드.
 * @param criteria 하위 화면을 선택하는 낙찰방법 세부기준번호.
 * @returns 원본 본문 유형 또는 알려지지 않은 업무의 기존 일반 상세 유형.
 */
export function classifyMainNoticeDetail(business: string | undefined, method: string, criteria: string) {
  // 원본 본문의 업무구분 순서를 유지하고 각 분기에서 최종 유형을 확정한다.
  switch (business) {
    // 내자는 하위 기준이 없으면 기본 물품 상세를 선택한다.
    case "01": return classifyItemSubtype(criteria, method, ["00298", "00299"], ["00448", "00537", "00539"]) ?? "domestic-goods";
    // 물품 외자는 전용 외자 상세를 사용한다.
    case "02": return "foreign-goods";
    // 일반용역은 내자와 다른 하위 기준번호를 사용한다.
    case "03": return classifyItemSubtype(criteria, method, ["00449", "00450"], ["00451", "00538", "00540"]) ?? "general-service";
    // 일반용역 외자는 원본에서 외자 화면을 공유하는 독립 업무구분이다.
    case "04": return "foreign-service";
    // 기술용역은 기술용역 상세를 사용한다.
    case "05": return "technical-service";
    // 공사는 공사 상세를 사용한다.
    case "07": return "construction";
    // 일반 상세에서 직접 진입한 기타 공고의 원본 유형을 나타낸다.
    case "09": return "etc";
    // 내자·외자 리스는 같은 상세 형식을 사용한다.
    case "10":
    case "11": return "lease";
    // 내자·외자 비축은 같은 상세 형식을 사용한다.
    case "12":
    case "13": return "reserve";
    // 일반용역 리스도 리스 상세를 사용한다.
    case "14": return "lease";
    // 업무구분을 확인할 수 없으면 기존 일반 상세 경로를 사용한다.
    default: return "item";
  }
}

/**
 * 목록 기준번호가 없는 내자·일반용역 공고의 하위 유형 판정값을 보완한다.
 * 통합검색 기본정보 제출을 사용하고 빈 기준번호는 이후 조건을 판정할 수 있도록 그대로 표현한다.
 * @param key 기본정보를 조회할 공고번호와 차수.
 * @returns 낙찰방법과 세부기준번호. 정상 응답에서 값이 비어 있으면 빈 문자열.
 * @throws 통신·업무 오류 또는 기본정보 객체가 없는 응답을 받은 경우. 점검 오류는 호출자에게 전달한다.
 */
export async function fetchNoticeClassificationInfo(key: NoticeKey) {
  // 원본 기본정보 제출과 같은 메뉴에서 번호와 차수를 보내고 응답 검증이 끝날 때까지 기다린다.
  const raw = await postG2b("/pn/pnp/pnpe/commBidPbac/selectBidPbacNoCnt.do", "selectCodeL", {
    dmParam: { bidPbancNo: key.number, bidPbancOrd: key.revision },
  }, fetch, unifiedSearchMenu);
  // 기본정보 객체 전체가 누락된 경우는 정상적인 기준번호 공란과 구분해 수집 실패 이력에 전달한다.
  if (!raw.result || typeof raw.result !== "object" || Array.isArray(raw.result)) {
    throw collectionError(new Error("공고 기본정보 응답을 받지 못했습니다."), { step: "공고 상세 유형 판정" });
  }
  // 응답의 낙찰방법과 기준번호만 읽어 이미 선택한 업무구분과 진입 경로를 유지한다.
  return {
    method: typeof raw.result.scsbdMthdCd === "string" ? raw.result.scsbdMthdCd.trim() : "",
    criteria: typeof raw.result.scsbdMthdDtlsCrtrNo === "string" ? raw.result.scsbdMthdDtlsCrtrNo.trim() : "",
  };
}

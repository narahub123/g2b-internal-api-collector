import type { NoticeKey } from "@/entities/notice";
import { throwIfMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { postG2b } from "./request";

// 통합검색의 MAS 상세 프레임에서 사용하는 제출 식별자 접두사다.
const prefix = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_";
// MAS 본문과 품목에서 공유하는 나라장터 업무 경로다.
const path = "/pn/pnp/pnpn/masPrchPbanc";

/**
 * 원본 화면의 품목 프레임별 심사 구분을 보내고 결과 배열을 확인한다.
 * @param identity 검증을 마친 공고번호, 차수와 게시 여부.
 * @param detail 품목 조회에 전달할 본문의 게시일시 및 업무구분.
 * @param tab 원본 프레임과 심사 구분을 선택하는 탭.
 * @returns 품목과 차기 품목 배열을 포함하는 원본 응답.
 * @throws 요청이 실패하거나 목록 구조가 올바르지 않은 경우.
 */
async function fetchMasItems(
  identity: { bidPbancNo: string; bidPbancOrd: string; pbancPstgYn: string },
  detail: { pbancPstgDt: string; prcmBsneSeCd: string },
  tab: "MAS" | "MSC",
) {
  // 두 탭은 같은 API를 사용하지만 각 프레임의 심사 구분으로 조회한다.
  const result = await postG2b(path + "/selectMasPbancDtlItemLst.do",
    prefix + `tabCont_contents_itemTabs${tab}_body_sbmSrch`, {
      dlParamM: {
        ...identity,
        masSrngPrcsSeCd: tab === "MAS" ? "마170001" : "마170002",
        pbancPstgDt: detail.pbancPstgDt,
        prcmBsneSeCd: detail.prcmBsneSeCd,
      },
    });
  // 두 목록의 빈 배열도 정상 결과로 보존한다.
  if (!Array.isArray(result.dlPbancItemL) || !Array.isArray(result.dlMasItemNxtmL)) {
    // 잘못된 응답을 빈 탭으로 저장하지 않고 수집 실패로 전달한다.
    throw collectionValidationError("MAS 품목 응답 형식이 올바르지 않습니다.", "dlPbancItemL");
  }
  // 후속 저장 및 표 변환에서 사용할 전체 응답을 반환한다.
  return result;
}

/**
 * MAS 본문을 받아 공고 식별자를 검증한 뒤 두 품목 탭과 관련공고를 수집한다.
 * @param key 현재 큐에서 요청한 공고번호와 차수.
 * @returns 원본 본문, 탭별 품목 응답, 관련공고와 공통 상세용 맵.
 * @throws 본문 식별자가 다르거나 필수 상세 요청이 실패한 경우.
 */
export async function fetchMasNotice(key: NoticeKey) {
  // 원본은 공개 상세에서 검색용 필드를 비워 공고번호와 차수로 조회한다.
  const identity = { bidPbancNo: key.number, bidPbancOrd: key.revision, pbancPstgYn: "Y" };
  // 본문을 먼저 받아 품목 조회에 필요한 게시일시와 업무구분을 확보한다.
  const raw = await postG2b(path + "/selectMasPbancInfoList.do", prefix + "sbmSrch", {
    dlParamM: { ...identity, masSrngPrcsSeCd: "", srchDivCd: "", prcmBsneSeCd: "" },
  });
  // 원본 본문은 단일 공고 객체로 반환되므로 객체 형식을 먼저 확인한다.
  const detail = raw.result1 && typeof raw.result1 === "object" && !Array.isArray(raw.result1)
    ? raw.result1 : undefined;
  // 다른 공고나 차수에 대한 부가 요청과 저장을 방지한다.
  if (!detail || detail.bidPbancNo !== key.number || detail.bidPbancOrd !== key.revision ||
      typeof detail.bidPbancNm !== "string" || !detail.bidPbancNm.trim()) {
    // 기존 검증 오류 경로에 원본 응답 맵과 식별자를 남긴다.
    throw collectionValidationError("요청한 MAS 공고의 상세 응답을 받지 못했습니다.", "result1", key);
  }
  // 독립적인 탭 조회와 관련공고 조회를 함께 수행하고 모두 끝날 때까지 기다린다.
  const [mas, msc, related] = await Promise.allSettled([
    fetchMasItems(identity, detail, "MAS"),
    fetchMasItems(identity, detail, "MSC"),
    postG2b("/pn/pnp/pnpe/commBidPbac/selectRelaPbancList.do", prefix + "selectRelaPbancList", {
      dmParamMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, befBidPbancNo: "", relaPbancList: "" },
    }),
  ]);
  // 일반 오류와 함께 점검이 감지되면 기존 큐가 작업을 보류할 수 있도록 점검부터 전달한다.
  throwIfMaintenance(mas, msc, related);
  // 시작한 요청이 모두 종료된 후 기존 실패 처리 경로로 전달한다.
  if (mas.status === "rejected") throw mas.reason;
  if (msc.status === "rejected") throw msc.reason;
  if (related.status === "rejected") throw related.reason;
  // 각 탭의 원본 응답을 별도 키에 저장하고 기존 공용 상세 맵도 제공한다.
  return { ...raw, dmItemMap: detail, masItems: mas.value, mscItems: msc.value, masRelated: related.value };
}

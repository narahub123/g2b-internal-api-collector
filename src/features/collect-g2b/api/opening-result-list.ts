import type { OpeningListEntry } from "@/entities/opening-result/model/opening-result";
import type { NoticeKey } from "@/entities/notice/model/types";
import { postG2b, type G2bRequest } from "./request";

// 공고 상세에서 분류별 결과 목록을 열 때 사용하는 화면 식별자다.
const listMenu = '{"menuNo":"01522","menuCangVal":"PBOC006_01","bsneClsfCd":"%EC%97%85130028","scrnNo":"02117"}';
// 공고 상세에서 분류 목록의 상태를 선택할 때 사용하는 개찰 화면 식별자다.
const detailMenu = '{"menuNo":"01523","menuCangVal":"PBOC007_01","bsneClsfCd":"%EC%97%85130028","scrnNo":"02128"}';
// 공고 상세의 개찰 목록에서 공통으로 쓰는 강원랜드 제출 식별자 접두어다.
const gangwonSubmission = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_onbsDtlInfo_wframe_popupCnts_";
// 원본 목록 화면은 한 번에 열 행씩 더 요청한다.
const pageSize = 10;
// 끊임없이 새로운 행을 반환하는 비정상 응답으로 작업이 지속되지 않도록 한다.
const pageLimit = 1000;

/**
 * 공고의 분류별 개찰결과를 마지막 빈 페이지까지 순서대로 수집한다.
 * @param key 나라장터 조회에 사용하는 공고번호와 원본 차수.
 * @param request 전체 페이지에 공유할 익명 세션 요청 함수.
 * @returns 검증이 끝난 전체 목록. 정상 빈 결과는 빈 배열이다.
 * @throws 요청 실패, 다른 공고 응답, 반복 페이지 또는 비정상 종료가 확인된 경우.
 */
export async function fetchOpeningResultList(key: NoticeKey, request: G2bRequest): Promise<OpeningListEntry[]> {
  // 후속 페이지에 중복 행이 포함되는지 공고 내 차수와 분류를 기준으로 검증한다.
  const seen = new Set<string>();
  // 모든 페이지가 완료될 때까지 보존할 나라장터 원본 순서다.
  const entries: OpeningListEntry[] = [];
  // 원본 화면과 동일하게 마지막 빈 페이지를 확인할 때까지 조회 구간을 전진시킨다.
  for (let page = 0; page < pageLimit; page++) {
    // 현재 공고의 개찰 분류 목록에서 다음 열 행을 요청한다.
    const raw = await postG2b("/pb/pbo/pboc/OnbsRslt/selectOnbsRsltClsfList.do",
      "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_onbsDtlInfo_wframe_popupCnts_selectOnbsRsltClsfList", {
        dlSrchOnbsRsltClsfListInM: {
          bidPbancNo: key.number, bidPbancOrd: key.revision, bidPbancNm: "", onbsYmdStr: "", onbsYmdEnd: "",
          prcmBsneSeCd: "", frcpYn: "N", rsrvYn: "N", laseYn: "N", chkBsneAllYn: "",
          firstIndex: page * pageSize + 1, lastIndex: (page + 1) * pageSize,
          inqEnd: page === 0 ? "" : "N", stepBarYn: "Y", pbancKndCd: "",
        },
      }, request, listMenu);
    // 성공 응답에서도 목록 필드가 누락되면 빈 페이지로 판단하지 않는다.
    const rows = raw.result?.onbsRsltClsfList;
    // 응답 형식이 바뀌거나 요청 범위를 무시하면 완성본을 갱신하지 않는다.
    if (!Array.isArray(rows) || rows.length > pageSize) throw new Error("개찰결과 목록 형식이 올바르지 않습니다.");
    // 원본 화면의 종료 조건인 빈 응답에서만 전체 목록을 반환한다.
    if (!rows.length) return entries;
    // 표시 순서를 유지하면서 공고와 결과 식별자를 검증한다.
    for (const row of rows) {
      // 타 공고의 행이나 식별할 수 없는 행은 저장하지 않는다.
      if (row?.bidPbancNo !== key.number || !/^\d{1,3}$/.test(String(row.bidPbancOrd)) ||
          String(row.bidPbancOrd).padStart(3, "0") !== key.revision.padStart(3, "0") ||
          !/^\d{1,3}$/.test(String(row.bidPrgrsOrd)) || !/^\d+$/.test(String(row.bidClsfNo)))
        throw new Error("개찰결과 목록의 공고 또는 분류 식별자가 올바르지 않습니다.");
      // 같은 차수와 분류가 다시 나타나면 목록이 정상적으로 전진하지 않은 것으로 처리한다.
      const id = `${String(row.bidPrgrsOrd).padStart(3, "0")}/${row.bidClsfNo}`;
      // 일부 목록으로 이전 완성본을 덮어쓰지 않도록 오류를 전달한다.
      if (seen.has(id)) throw new Error("개찰결과 목록에 같은 분류가 반복되었습니다.");
      // 이후 페이지 검증과 원본 저장에 현재 행을 반영한다.
      seen.add(id);
      entries.push({ raw: row });
    }
  }
  // 응답 한도까지도 빈 페이지가 없으면 수집을 실패로 마친다.
  throw new Error("개찰결과 목록의 끝을 확인하지 못했습니다.");
}

/**
 * 대상 기관의 식자재 공고에 대해 상세 조회용 분류번호를 원본 화면 규칙으로 보정한다.
 * @param entries 전체 목록과 아직 보정되지 않은 조회용 분류.
 * @param request 목록과 공유하는 익명 세션 요청 함수.
 * @returns 상세 조회 보류 사유. 목록 원본은 그대로 유지한다.
 */
export async function resolveGangwonOpeningClassifications(entries: OpeningListEntry[], request: G2bRequest) {
  // 원본 화면은 이 수요기관에서만 식자재 공고 여부를 확인한다.
  const candidates = entries.filter(({ raw }) => raw.dmstUntyGrpNo === "IN0100000059188");
  // 대상 기관이 없으면 추가 요청 없이 상세 수집을 진행한다.
  if (!candidates.length) return [];
  // 한 행의 보정 오류가 다른 행이나 목록 저장을 막지 않도록 오류를 모은다.
  const failures: { revision: string; error: unknown }[] = [];
  // 동일 공고의 식자재 여부를 최초 대상 행으로 한 번 조회한다.
  const first = candidates[0].raw;
  // 공고 단위 판정에 실패하면 대상 기관 행의 상세 조회를 보류한다.
  try {
    // 원본 화면이 보내는 공고와 분류, 개찰 상태 및 상세 페이지 초기값이다.
    const input = {
      bidPbancNo: first.bidPbancNo, bidPbancOrd: first.bidPbancOrd, bidClsfNo: first.bidClsfNo,
      bidPrgrsOrd: first.bidPrgrsOrd, prcmBsneSeCd: first.prcmBsneSeCd, bidPgstCd: first.bidPgstCd,
      bzmnRegNo: "", reOpenPbancYN: "", currentPage: 1, recordCountPerPage: "10",
    };
    // 식자재 공고 여부를 확인하고 응답의 판정값으로만 분기한다.
    const result = await postG2b("/pb/pbp/pbpa/slprSbmsnGangwon/selectPbancFdmtItemGangwonYn.do",
      gangwonSubmission + "sbmfnGwFdmtItemYn", { dlPbancInfoM: input }, request, detailMenu);
    // 식자재 공고가 아니면 원본 분류번호를 계속 사용한다.
    if (result.dlPbancInfoM?.gangwonFdmtItemYn === "N") return failures;
    // 미확인 응답은 일반 공고로 간주하지 않는다.
    if (result.dlPbancInfoM?.gangwonFdmtItemYn !== "Y") throw new Error("강원랜드 식자재 공고 여부를 확인하지 못했습니다.");
    // 개찰완료의 요청 키는 개찰차수와 분류마다 다를 수 있어 행별로 확인한다.
    for (const entry of candidates) {
      // 개찰완료 외 상태에는 원본 화면의 고정 분류번호를 사용한다.
      if (entry.raw.bidPgstCd !== "개찰완료") {
        // 표시할 원본 분류와 상세 요청에 사용할 값을 분리한다.
        entry.detailClassification = "1";
        continue;
      }
      // 개찰완료의 보정 요청이 실패한 행만 보류한다.
      try {
        // 대상 행의 차수, 분류 및 상태를 판정 응답과 함께 전달한다.
        const response = await postG2b("/pb/pbp/pbpa/slprSbmsnGangwon/selectPbancFdmtItemGangwonBidClsfNo.do",
          gangwonSubmission + "sbmfnGwFdmtItemBidClsfNo", {
            dlPbancInfoM: {
              ...input, gangwonFdmtItemYn: "Y", etpsUntyGrpNo: result.dlPbancInfoM.etpsUntyGrpNo ?? "",
              bidPrgrsOrd: entry.raw.bidPrgrsOrd, bidClsfNo: entry.raw.bidClsfNo, bidPgstCd: entry.raw.bidPgstCd,
            },
          }, request, detailMenu);
        // 숫자 분류번호가 있어야 해당 상세를 호출할 수 있다.
        const classification = String(response.dlPbancInfoM?.bidClsfNo ?? "");
        // 비어 있거나 유효하지 않으면 원본 분류로 상세를 요청하지 않는다.
        if (!/^\d+$/.test(classification)) throw new Error("강원랜드 식자재 개찰 분류번호를 확인하지 못했습니다.");
        // 목록은 그대로 표시하고 상세에만 전용 분류번호를 연결한다.
        entry.detailClassification = classification;
      } catch (error) {
        // 오류가 발생한 분류를 기록하고 다른 분류의 보정을 계속한다.
        entry.detailUnavailable = true;
        failures.push({ revision: String(entry.raw.bidPrgrsOrd).padStart(3, "0"), error });
      }
    }
  } catch (error) {
    // 공고 단위 판정에 실패했으므로 해당 기관의 모든 후보 상세를 보류한다.
    for (const entry of candidates) entry.detailUnavailable = true;
    // 목록은 저장할 수 있도록 오류를 호출자의 부분 실패 처리에 전달한다.
    failures.push({ revision: String(first.bidPrgrsOrd).padStart(3, "0"), error });
  }
  // 저장과 재시도에 사용할 보정 오류를 반환한다.
  return failures;
}

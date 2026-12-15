import { etcNoticeDetail, isMockNotice, privateNoticeResult } from "./notice-detail";
import type { Notice } from "./types";

/**
 * 저장된 공고의 유형을 확인한 뒤 원본 현장설명일시로 조회 가능 여부를 판단한다.
 * @param notice 업무 코드, 수집 출처와 원본 상세를 보관한 공고.
 * @returns 사용자 상세와 조회 API에서 참가조회를 허용하면 true.
 */
export function canLookUpBriefingParticipation(notice: Notice): boolean {
  // 별도 상세 유형과 사용자 상세에서 제외하는 모의공고를 먼저 걸러낸다.
  const { payload, documents, businessCode } = notice;
  if (etcNoticeDetail(payload) || privateNoticeResult(payload) || payload.dlBidPbancM ||
      documents?.foreignGoods || documents?.linkedInstitution || isMockNotice(notice)) return false;

  // 세 대상 유형 모두 원본 공고 상세 맵에 현장설명일시가 있어야 한다.
  const raw = payload.dmItemMap;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  // 원본 코드, 조달구분과 날짜를 표시용 변환 전에 읽는다.
  const { prcmBsneSeCd, prcmMthoSeCd, pbancBfssDt } = raw as Record<string, unknown>;
  if (typeof pbancBfssDt !== "string" || pbancBfssDt === "") return false;

  // 거짓 수집 표식은 출처 정보가 없다는 뜻이므로 유형 충돌 판정에서 제외한다.
  const codes = new Set([
    prcmBsneSeCd, businessCode, documents?.construction && "07", documents?.technicalService && "05",
  ].filter((code) => code != null && code !== "" && code !== false));
  // 남은 출처와 업무 코드가 한 가지 유형으로 일치할 때만 적용한다.
  if (codes.size !== 1) return false;

  // 공사와 기술용역은 원본 날짜 존재만 확인하고, 일반용역은 자체조달과 공백 제거 조건도 적용한다.
  return codes.has("07") || codes.has("05") ||
    (prcmBsneSeCd === "03" && prcmMthoSeCd === "조020002" && pbancBfssDt.trim() !== "");
}

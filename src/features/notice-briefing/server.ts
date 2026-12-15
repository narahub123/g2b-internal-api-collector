import type { NoticeKey } from "@/entities/notice";
import { postG2b } from "@/features/collect-g2b/api/request";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { toBriefingResult } from "./model";

/**
 * 나라장터 익명 세션에서 현재 공고와 업체의 참가 정보를 조회해 표시용으로 변환한다.
 * @param key 저장 공고의 공고번호와 차수.
 * @param businessNumber 서버에서 검증한 10자리 사업자등록번호.
 * @returns 등록 상태와 화면에 표시할 업체신청정보.
 * @throws 익명 세션 발급, 시스템 점검, 통신, 응답 검증 또는 업무 오류가 발생한 경우.
 */
export async function lookUpBriefingParticipation(key: NoticeKey, businessNumber: string) {
  // 공통 세션의 쿠키를 확보한 뒤 참가조회 요청에 사용한다.
  const request = await createG2bSession();
  // 업체 통합번호는 생략 시 결과가 달라지므로 빈 문자열을 명시한다.
  const response = await postG2b(
    "/pb/pba/pbab/FildBfssPrcpAply/selectFildBfssPtcpEtps.do",
    "sbmSrch",
    {
      dlBfssPtcpEtpsInfoM: {
        bidPbancNo: key.number,
        bidPbancOrd: key.revision,
        etpsUntyGrpNo: "",
        bzmnRegNo: businessNumber,
      },
    },
    request,
  );
  // 성공 응답은 원본을 저장하지 않고 필요한 표시값으로 반환한다.
  return toBriefingResult(response.dlPtcpEtpsInqRsltM);
}

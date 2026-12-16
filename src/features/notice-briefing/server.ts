import type { NoticeKey } from "@/entities/notice";
import { lookUpBusinessGroupNumber } from "@/shared/api/g2b/g2b-business-lookup";
import { postG2b } from "@/features/collect-g2b/api/request";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { getG2bDatabase } from "@/server/g2b/repository";
import { openBusinessInformation } from "@/server/g2b/repository/business-information";
import { toBriefingResult } from "./model";

/**
 * 나라장터 익명 세션에서 업체를 특정한 뒤 현재 공고의 참가 정보를 조회해 표시용으로 변환한다.
 * @param key 저장 공고의 공고번호와 차수.
 * @param userId 선택 업체의 등록 관계를 확인할 인증 사용자 ID.
 * @param businessNumber 서버에서 검증한 10자리 사업자등록번호.
 * @returns 등록 상태와 화면에 표시할 업체신청정보.
 * @throws 익명 세션 발급, 시스템 점검, 통신, 응답 검증 또는 업무 오류가 발생하거나 업체를 특정할 수 없는 경우.
 */
export async function lookUpBriefingParticipation(key: NoticeKey, userId: string, businessNumber: string) {
  // 사용자에게 등록된 사업자의 통합단체번호만 서버에서 읽는다.
  const store = openBusinessInformation(getG2bDatabase());
  const registered = await store.registeredBusinessGroup(userId, businessNumber);
  // 저장값이 비어 있으면 조달업체 조회와 참가조회가 같은 익명 세션을 사용한다.
  const request = await createG2bSession();
  let groupNumber = registered?.groupNumber;
  if (!groupNumber) {
    // 직접 입력한 번호도 조달업체 조회로 확인하되 등록 관계를 새로 만들지 않는다.
    const verified = await lookUpBusinessGroupNumber(businessNumber, request);
    // 동시 요청이 먼저 저장한 값이 있으면 그 번호를 사용한다.
    groupNumber = registered
      ? await store.saveBusinessGroup(userId, registered.id, businessNumber, verified) ?? verified
      : verified;
  }

  // 업체를 특정한 경우에만 실제 통합단체번호로 참가 상태를 조회한다.
  const response = await postG2b(
    "/pb/pba/pbab/FildBfssPrcpAply/selectFildBfssPtcpEtps.do",
    "sbmSrch",
    {
      dlBfssPtcpEtpsInfoM: {
        bidPbancNo: key.number,
        bidPbancOrd: key.revision,
        etpsUntyGrpNo: groupNumber,
        bzmnRegNo: businessNumber,
      },
    },
    request,
  );
  // 성공 응답은 원본을 저장하지 않고 필요한 표시값으로 반환한다.
  return toBriefingResult(response.dlPtcpEtpsInqRsltM, { ...key, groupNumber });
}

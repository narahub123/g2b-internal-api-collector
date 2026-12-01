import { etcNoticeBusinessCode } from "@/entities/notice/model/notice-detail";
import type { NoticeKey } from "@/entities/notice";
import { postG2b } from "./request";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";

/**
 * XML연계등록 공고의 통합번호와 원본 차수로 연계기관 상세를 요청한다.
 * @param key 목록 응답의 나라장터 통합번호와 원본 통합 차수.
 * @returns 연계기관 상세 API 원본.
 * @throws 세션 생성이나 나라장터 요청 및 응답 확인에 실패한 경우.
 */
export async function fetchLinkedInstitutionNotice(key: NoticeKey) {
  // 원본 화면 상세 제출에 필요한 나라장터 세션을 준비한다.
  const request = await createG2bSession();
  // HAR의 제출 ID와 통합번호 두 필드만 보내고 부가 조회에 사용할 상세 원본을 반환한다.
  return postG2b(
    "/pn/pnp/pnpe/UntyBidPbanc/selectLinkInstBidPbancDtl.do",
    "FIUA027_01_wframe_popupCnts_bukWfrm_sbmSrch",
    { dlUntyBidPbancSrchM: { untyBidPbancNo: key.number, untyBidPbancOrd: key.revision } },
    request,
  );
}

/**
 * 기타 공고 상세 화면의 데이터 맵을 재현해 원본 응답을 조회한다.
 * @param key 통합검색에서 사용한 공고번호와 차수.
 * @param businessCode 목록에서 확인한 통합공고 업무구분. 생략하면 기존 기타 공고를 조회한다.
 * @throws 나라장터 통신, 점검 또는 업무 응답 오류가 발생한 경우.
 */
export async function fetchEtcNotice(key: NoticeKey, businessCode?: string) {
  const request = businessCode === undefined ? fetch : await createG2bSession();
  return postG2b(
    "/pn/pnp/pnpe/UntyBidPbanc/selectUntyBidPbancDtlInfo.do",
    "FIUA027_01_wframe_popupCnts_bidPbancWfrm_sbmBidPbacRqdc",
    {
      // WebSquare가 전송하는 초기 데이터 맵의 빈 필드도 함께 전달한다.
      dlUntyBidPbancM: {
        untyBidPbancNo: "",
        untyBidPbancOrd: "",
        bidPbancUntyNo: key.number,
        bidPbancUntyOrd: key.revision,
        bidPbancUntyNoOrd: "",
        bidPbancInfoSysCd: "",
        oderInstUntyGrpNo: "",
        oderInstUntyGrpNm: "",
        dmstNm: "",
        ldocNoVal: "",
        bidPbancNm: "",
        engPbancNm: "",
        pbancSttsCd: "",
        emrgPbancYn: "",
        rbidPrmsYn: "",
        bidCtrtMthdCd: "",
        prcmBsneSeCd: businessCode ?? etcNoticeBusinessCode,
        bgtAmt: "",
        bidPrspPrce: "",
        vatAmt: "",
        concstGvspAmt: "",
        govcstGvspAmt: "",
        bidEtcAmt: "",
        slprRcptBgngDt: "",
        slprRcptDdlnDt: "",
        pbancPstgDt: "",
        bidMthdCd: "",
        scsbdMthdCd: "",
        scsbdMthdDtlsCd: "",
        scsbdMthdNm: "",
        onbsPrnmntDt: "",
        onbsPlacNm: "",
        bulkBidQlfcCn: "",
        wholIntpNm: "",
        cntstNm: "",
        odn1LmtLgdngCd: "",
        odn2LmtLgdngCd: "",
        odn3LmtLgdngCd: "",
        jintSyddYn: "",
        fildDscrDt: "",
        fildDscrPlacNm: "",
        bidFee: "",
        depoElctPayTrgtYn: "",
        untyBidPbancRegTyCd: "",
        pbancKndCd: "",
        pbancKndNm: "",
        linkInstPbancLnkUrl: "",
        linkInstPbncUrl: "",
        linkInstPbncOdn2Url: "",
        linkInstPbncOdn3Url: "",
        linkInstPbncOdn4Url: "",
        linkInstPbncOdn5Url: "",
        engPbncUrl: "",
        bidFeePayMthdCd: "",
        rsdsBzmnSeCd: "",
        bzmnRegNo: "",
        crdrNm: "",
        bfssPicId: "",
        dmstcOvrsSeCd: "",
        intbidDtlsCd: "",
        ngtnCtrtBizClsfCd: "",
        fpntRegnYn: "",
        rmrkCn: "",
        atchFilePathNm: "",
        rgnDutyJintSyddYn: "",
        exlInfoSysCd: "",
        linkSysNoVal: "",
        pblcInstUntyOderPlanNo: "",
        oderPlanUntyNo: "",
        bfSpecRegNo: "",
        linkBfSpecNoVal: "",
        edocNo: "",
        bidDepoPayTermDt: "",
        pbancInstPicEml: "",
        dmstPicEml: "",
        bidPrqfRegDdlnDt: "",
        pnprDcsnMthoNm: "",
        ctrtSeNm: "",
        intpLmtYn: "",
        jintSyddCmnMthoNm: "",
        jsagrSbmsnDdlnDt: "",
        scsbdLwlmRat: "",
        ctrtDmndRcptNo: "",
        ctrtDmndRcptOrd: "",
        kbrdrId: "",
        inptDt: "",
        onbsPrnmntDtTime: "",
        depoElctPayTrgtYnNm: "",
        jintSyddYnNm: "",
        bidMthdNm: "",
        rbidPrmsYnNm: "",
        onbsPrnmntDtStr: "",
        untyAtchFileNo: "",
        untyBidPbancNoOrd: "",
        relaPbancList: "",
        pbancSttsNm: "",
        lastPbancYn: "",
        bidPbancNo: key.number,
        bidPbancOrd: key.revision,
      },
    },
    request,
  );
}

import { postG2b, type G2bRequest } from "./request";

// 공고 상세 안에서 자료실 게시글을 표시하는 원본 프레임과 메뉴다.
const prefix = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_PNPE031_01_wframe_popupCnts_";
const menu = '{"menuNo":"12568","menuCangVal":"PNPE031_01","bsneClsfCd":"%EC%97%85130026","scrnNo":"07883"}';

/**
 * 자료실에서 게시글의 첨부 그룹을 포함한 상세를 읽는다.
 * @param bbsNo 게시판 식별자.
 * @param pstNo 게시글 식별자.
 * @param request 같은 게시글에 사용할 익명 세션 요청 함수.
 * @returns 원본 게시글 상세 응답.
 * @throws HTTP 요청이나 나라장터 업무 응답이 실패한 경우.
 */
export function requestNoticePost(bbsNo: string, pstNo: string, request?: G2bRequest) {
  // 자료실 화면과 동일한 상세 데이터맵의 빈 필드를 포함한다.
  return postG2b("/fm/fma/fmaa/Pst/selectPst.do", prefix + "sbmSrchNtcPst",
    { dlPstM: {
      bbsNo, pstNo, pstNm: "", bbsClsfPritmNm: "", inptEdDt: "", inptStDt: "",
      clsfPritmSqno: "", untyAtchFileNo: "", pstRlsYn: "", tmprStrgYn: "",
      kbrdrId: "", odn1ColCn: "", odn2ColCn: "", odn3ColCn: "", pstTy: "",
      ntcBgngDt: "", ntcEndDt: "", popupBgngDt: "", popupEndDt: "", atrzNo: "",
      atrzSttsCd: "", prslAuthrtUsrTyCd: "", inptDt: "", chgDt: "",
    } }, request, menu);
}

/**
 * 같은 익명 세션에서 자료실 게시글의 본문을 읽는다.
 * @param bbsNo 게시판 식별자.
 * @param pstNo 게시글 식별자.
 * @param request 상세를 조회한 익명 세션 요청 함수.
 * @returns 인코딩된 HTML을 담은 원본 본문 응답.
 * @throws HTTP 요청이나 나라장터 업무 응답이 실패한 경우.
 */
export function requestNoticePostBody(bbsNo: string, pstNo: string, request?: G2bRequest) {
  // 본문 데이터맵의 식별자로 해당 글의 본문만 요청한다.
  return postG2b("/fm/fma/fmaa/PstCn/selectPstCn.do", prefix + "sbmSrchNtcPstDtl",
    { dlPstCnM: { pstNo, bbsNo, bulkPstCn: "" } }, request, menu);
}

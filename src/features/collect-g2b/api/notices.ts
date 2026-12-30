import { requestNoticePost, requestNoticePostBody } from "./notice-post-request";
import { contractRequestKeys } from "@/entities/contract-request/model/contract-request";
import { contractKeys } from "@/entities/contract/model/contract";
import { baseAmountAdjustmentFile, noticeBaseAmountRows, type NoticeBaseAmount } from "@/entities/notice/model/base-amount";
import { baseAmountMenu, baseAmountSubmissionPrefix, fetchBaseAmountDetail } from "./base-amount";
import type { Notice, NoticeKey } from "@/entities/notice";
import { etcNoticeBusinessCode, etcNoticeDetail, finalRfpAttachmentGroup, noticeAttachmentGroup } from "@/entities/notice/model/notice-detail";
import { fetchPrivateNotice, fetchPrivateNoticeCodeNames, fetchPrivateNoticePosts, privateNoticeBusinessCodes } from "./private-notice";
import { noticePostRecord, noticePostRows, type NoticePost } from "@/entities/notice/model/notice-posts";
import { getNoticeOrderPlanNumber } from "@/entities/order-plan/model/order-plan";
import { getNoticePriorSpecNumber } from "@/entities/prior-spec/model/prior-spec";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { findMaintenance, throwIfMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { attachmentGroup } from "@/shared/model/g2b/g2b-attachments";
import { bidNoticeDetailMenu, bidNoticeDetailSubmissionPrefix, postG2b, G2bAccessDenied } from "./request";
import { collectNoticeEvaluation, collectEvaluationSheet } from "./notice-evaluation";
import { collectNoticeGuidance } from "./notice-guidance";
import { collectDocumentList, collectAttachments } from "./attachments";
import { fetchWorkProgress } from "./work-progress";
import { collectNoticeOpeningResults, type OpeningCollectionReport } from "./opening-results";
import { collectContractRequest } from "./contract-requests";
import { collectContract } from "./contracts";
import { collectOrderPlan } from "./order-plans";
import { collectPriorSpec } from "./prior-specs";
import { fetchEtcNotice, fetchLinkedInstitutionNotice } from "./etc-notice";
import { fetchMasNotice } from "./mas-notice";
import { classifyMainNoticeDetail, fetchNoticeClassificationInfo } from "./notice-detail-route";
import { fetchReserveAttachmentNotice, fetchReserveNotice } from "./reserve-notice";
import { fetchCatalogNotice } from "./catalog-notice";
import { fetchItemNoticePages } from "./item-notice-pages";
import { assignmentResultKey, proposalEvaluationVisibility, proposalRfp } from "@/entities/notice/model/proposal-evaluation";
import { collectionError, collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { findNoticeLookup } from "./notice-period";
import { prepareNoticeLookupConnection } from "@/server/g2b/repository";
import { constructionBusinessCode, constructionSpecificationKinds } from "@/entities/notice/model/construction-specifications";
import type { NoticeLookup } from "../model/input";
import { createNoticeAttachmentProgress, type NoticeAttachmentPart, type NoticeAttachmentProgress } from "./notice-attachment-progress";
import type { AttachmentRegistrationCandidate } from "@/server/g2b/repository/attachment-auto-registration";

// 공고 상세 화면의 submission 식별자 접두사.
const submissionPrefix = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_";

// 외자 상세 제출에서 웹스퀘어가 빈 문자열로 보내는 요청 맵의 필드다.
const foreignGoodsEmptyRequestFields = [
  "prcmMthoSeCd", "pbancSttsNm", "bidPbancPgstCd", "pbancKndNm", "emrgPbancYn", "lastPbancYn",
  "pbancPstgDt", "bidPbancNoOrd", "ctrtDmndRcptNo", "ctrtDmndRcptNoOrd", "bidPbancNm",
  "pbancInstUntyGrpNm", "dmstUntyGrpNm", "specRlsDt", "bfSpecRegNo", "bidMthdCd", "bidMthdNm",
  "lcrtTyCd", "scsbdMthdCd", "scsbdMthdNm", "stdCtrtMthdCd", "stdCtrtMthdNm", "oderPlanUntyNo",
  "bidDepoPayTermDt", "athmDocSbmsnDdlnDt", "dmstcOvrsSeNm", "usrDocNoVal", "frstAtmgNm",
  "bidBlffNm", "pbancPicNm", "pbancPicDeptNm", "pbancPicTlphNo", "slprRcptBgngDt", "slprRcptDdlnDt",
  "onbsPrnmntDt", "onbsPlacNm", "rbidPrmsYn", "bidQlfcRegDt", "rschDvlpItemYn", "itemPbancUntyAtchFileNo",
  "bidDepoPayYn", "rfpNo", "rfpOrd", "relaPbancList", "ctrtTyCdNm", "pbancNdcsYn", "evlMaagSeCd",
  "evlMaagSeNm", "evlSysUtztnYn", "evlSysUtztnYnNm", "evlDocSbmsnElctHdwrSeCd", "evlDocSbmsnElctHdwrSeNm",
  "evlDocSbmsnBgngDt", "evlDocSbmsnDdlnDt", "evlPrgrsOnofSeCd", "evlPrgrsOnofSeNm", "techAbltEvlRt",
  "bidPrceEvlRt", "stbltCrtrScr", "rfpSbmsnDocTyNm", "evlPlacNm", "evlTyEachCnt01", "scsbdMthdDtlsNm",
  "blndEvlAplcnYn", "blndEvlAplcnNm",
] as const;

// 리스 원본 화면이 공고 식별값과 함께 빈 문자열로 제출하는 필드다.
const leaseEmptyRequestFields = [
  "pbancKndNm", "pbancSttsNm", "emrgPbancYn", "lastPbancYn", "pbancPstgDt",
  "prcmMthoSeCd", "bidPbancNoOrd", "usrDocNoVal", "bidPbancNm", "dmstUntyGrpNm",
  "pbancInstUntyGrpNm", "bidMthdNm", "scsbdMthdNm", "bidCtrtMthdNm", "dmstcOvrsSeNm",
  "ctrtTyCdNm", "frstAtmgNm", "bidBlffNm", "pbancPicNm", "pbancPicTlphNo",
  "slprRcptBgngDt", "slprRcptDdlnDt", "onbsPrnmntDt", "onbsPlacNm", "rbidPrmsYn",
  "pnprDcsnMthoNm", "laseMtnb", "laseWncrItrt", "laseDolrItrt", "dolrExrt", "exrtAplcnDt",
  "crnyCd", "acqsPmcs", "sumItemPymtAmt", "sumItemCtrtFee", "sumLaseCtrtFee",
  "premGiveMthdCn", "laseAfendDspsCndtCn", "feePayMthdDtlCn", "laseChrgCrnySeNm",
  "frcpItdcAnRt", "wncrAntcAcqsPmcs", "dolrPrchsAntcAmt", "liboItrt", "lasePbncSeNm",
  "laseAplcnItrtCndtNm", "laseIntrCndtNm", "lasePremCndtNm", "laseFeePayMthdNm", "crtrItrt",
  "laseChrgPayeMthdNm", "rmngValuCn", "pbancEtcCn", "itemPbancUntyAtchFileNo", "bulkBidQlfcCn",
  "scsbdMthdDtlsNm",
] as const;

/**
 * 제안요청 상세와 공개된 평가표 및 평가위원 배정요청을 조회한다.
 *
 * @param key 공고번호와 공고차수.
 * @param rfpNo 제안요청 번호.
 * @param rfpOrd 제안요청 차수.
 * @param prcmBsneSeCd 조달 업무 구분 코드.
 * @param collectAssignment 평가위원 배정요청을 추가 조회할지 나타낸다.
 * @param collectEvaluation 일반공고의 제안요청정보 평가표를 추가 조회할지 나타낸다.
 * @param recordWarning 추가 조회 실패 원인을 기존 시도 기록에 전달한다.
 * @returns 제안요청 원본과 평가위원 배정요청의 실패 여부.
 */
async function collectProposal(
  key: NoticeKey,
  rfpNo: string,
  rfpOrd: string | number,
  prcmBsneSeCd: string,
  collectAssignment: boolean,
  collectEvaluation: boolean,
  recordWarning?: (error: unknown) => void,
) {
  const request = await createG2bSession();
  let proposal = await collectDocumentList(
    "/pr/prp/prpc/Rfp/selectRfpDtl.do",
    submissionPrefix + "sbmRfp",
    {
      dlRfpM: { rfpNo, rfpOrd, prcmBsneSeCd, ctrtImplPicYn: "Y" },
    },
    request,
  );
  // 제안요청 원본의 공개 조건에 따라 평가표와 평가위원 배정요청을 각각 조회한다.
  const rfp = proposalRfp(proposal);
  const visibility = proposalEvaluationVisibility(rfp);

  if (collectEvaluation && visibility.evaluationTable) {
    // 제안요청 상세 응답의 등록 건수를 사용하며 별도의 건수 조회는 하지 않는다.
    const kinds = [
      { code: "평010002", count: proposal.qlteEvstCnt },
      { code: "평010001", count: proposal.qnfcEvstCnt },
    ];

    const sheets = await Promise.all(
      kinds.map(async ({ code, count: rawCount }) => {
        const count = Number(rawCount);

        // 등록된 평가표가 있는 경우에만 상세를 조회한다.
        if (!Number.isSafeInteger(count) || count <= 0) {
          return { code, count: 0 };
        }

        try {
          const detail = await collectEvaluationSheet(
            key,
            code,
            "1",
            submissionPrefix.slice(0, -1),
            request,
          );

          return { code, count, detail };
        } catch (error) {
          // 개별 평가표 조회 실패가 제안요청 원본과 다른 평가표 수집을 중단하지 않도록 한다.
          recordWarning?.(
            collectionError(error, {
              step: `제안요청정보 평가표 조회 (${code})`,
            }),
          );

          return { code, count, failed: true as const };
        }
      }),
    );

    // 기존 독립 평가표와 구분하여 제안요청정보 내부에 저장한다.
    proposal = {
      ...proposal,
      evaluationSheets: sheets,
    };
  }

  if (!collectAssignment || !visibility.assignment) return { proposal };

  // 팝업 원본과 동일한 submission과 응답의 제안요청 식별자를 사용한다.
  const path = "/pr/prp/prpc/PrpsEvlAlotHopeSpfl/selectPrpsEvlAlotHopeSpflListTab.do";
  // 배정요청 팝업의 화면 식별자를 두 헤더에 함께 전달해야 나라장터가 공개 조회를 처리한다.
  const submissionId = submissionPrefix + "ElmbAlotPV_wframe_popupCnts_sbmPrpsEvlAlotHopeSpfl";
  const menuInfo = '{"menuNo":"01051","menuCangVal":"PRPC006_01","bsneClsfCd":"%EC%97%85130025","scrnNo":"06146"}';
  try {
    if (typeof rfp.rfpNo !== "string" || !rfp.rfpNo.trim() ||
        !/^\d{1,3}$/.test(String(rfp.rfpOrd))) {
      throw collectionValidationError("평가위원 배정요청에 필요한 제안요청 식별자가 없습니다.", "dlRfpM");
    }
    const result = await postG2b(path, submissionId, {
      dlPrpsEvlAlotHopeSpflM: {
        rfpNo: rfp.rfpNo, rfpOrd: rfp.rfpOrd,
        elmbSpflCd: "", elmbSpflNm: "", elmbSpflClsfCd: "", upElmbSpflCd: "",
        elmbAlotDmndScrnIndtOdr: "", elmbAlotDmndNbpsCnt: "", searchType: "",
      },
    }, request, menuInfo);
    // 빈 배열도 성공으로 저장해 이전 결과를 갱신할 수 있게 한다.
    if (!Array.isArray(result.result)) {
      throw collectionValidationError("평가위원 배정요청 응답에 결과 배열이 없습니다.", "result");
    }
    return { proposal: { ...proposal, [assignmentResultKey]: result.result } };
  } catch (error) {
    // 이 API의 실패는 진단에 남기고, 점검 응답도 공고 전체의 중단으로 전파하지 않는다.
    recordWarning?.(collectionError(error, { step: "평가위원 배정요청 조회", request: { path, submissionId } }));
    return { proposal, assignmentFailed: true };
  }
}

/**
 * 공고 유형 판별에 사용한 업무 진행 내역에서 연결된 미수집 계약요청·계약 상세를 수집한다.
 * 일반 조회 실패가 있어도 확인된 연결을 반환해 개별 재수집에 사용할 수 있게 한다.
 *
 * @param key 공고번호와 공고차수.
 * @returns 계약요청 및 계약 식별자 목록.
 * @throws 연결된 상세 수집에서 점검을 확인한 경우.
 */
async function collectNoticeContractLinks(key: NoticeKey, rows: Record<string, unknown>[], recordFailure?: (error: unknown) => void) {
  const requests = contractRequestKeys(rows, key);
  const contracts = contractKeys(rows, key);
  const outcomes = await Promise.allSettled([
    ...requests.map((request) => collectContractRequest(request)),
    ...contracts.map((contract) => collectContract(contract)),
  ]);
  throwIfMaintenance(...outcomes);
  for (const outcome of outcomes) {
    if (outcome.status === "rejected") recordFailure?.(outcome.reason);
  }
  return { contractRequests: requests, contracts };
}

/**
 * 공고의 공지 목록과 각 게시글의 상세·본문·첨부 응답을 수집한다.
 * 게시글의 일반 오류는 허용하되 점검을 확인하면 다음 게시글을 조회하지 않는다.
 * @param key 공지 목록과 게시글 조회에 사용할 공고 키.
 * @param recordFailure 수집을 계속할 수 있는 공지 오류 기록 함수.
 * @param baseAmount 기초금액 전용 게시판을 조회할지 여부.
 * @param progress 게시글별 목록이 확보될 때 조기 등록에 전달하는 상태.
 * @returns 공지 목록과 기존 순서대로 상세·본문·첨부를 보존한 게시글.
 * @throws 공지 목록 조회가 실패하거나 목록 또는 개별 게시글 조회에서 점검을 확인한 경우.
 */
async function collectNoticePosts(key: NoticeKey, recordFailure?: (error: unknown) => void, baseAmount = false,
  progress?: NoticeAttachmentProgress): Promise<NonNullable<Notice["posts"]>> {
  const prefix = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_";
  const list = await postG2b(
    "/pn/pnp/pnpe/commBidPbac/selectNtcPstList.do",
    (baseAmount ? baseAmountSubmissionPrefix : prefix) + "sbmSrchNtcPstList",
    { dlPstM: {
      ...(baseAmount && { bbsNo: "R23AB00000204", clsfPritmSqno: "1721" }),
      odn1ColCn: key.number, odn2ColCn: key.revision,
    } },
    undefined,
    baseAmount ? baseAmountMenu : undefined,
  );
  const entries: NoticePost[] = [];
  const rows = noticePostRows(list);
  if (baseAmount && rows.some(({ bbsNo }) => bbsNo !== "R23AB00000204")) {
    throw collectionValidationError("기초금액 공지의 게시판이 일치하지 않습니다.", "dlPstL");
  }
  // 목록은 공개 요청으로 조회되지만 게시글 상세 API는 익명 세션을 요구한다.
  const request = rows.length ? createG2bSession() : undefined;
  // 본문이 남아 있어도 마지막 첨부 목록이 확보되면 출처를 완료한다.
  const part = baseAmount ? "base-posts" : "posts";
  let remaining = rows.length;
  let attachmentsComplete = true;
  /** @param complete 해당 게시글의 첨부 목록을 확인했는지 여부. */
  function finishEntry(complete: boolean) {
    attachmentsComplete &&= complete;
    if (--remaining === 0) progress?.finish(part, attachmentsComplete);
  }
  for (const { bbsNo, pstNo } of rows) {
    const entry: NoticePost = { bbsNo, pstNo };
    entries.push(entry);
    // 본문 오류 처리와 첨부 목록 실패를 따로 기록한다.
    let attachmentReported = false;
    try {
      const session = await request;
      // 기존 공지 상세 요청으로 글과 첨부 그룹을 조회한다.
      const detail = await requestNoticePost(bbsNo, pstNo, session);
      const metadata = noticePostRecord(detail.dlPstM);
      if (metadata.bbsNo !== bbsNo || String(metadata.pstNo) !== pstNo)
        throw collectionValidationError("공지사항 상세 키가 일치하지 않습니다.", "dlPstM",
          { number: bbsNo, revision: pstNo }, { number: metadata.bbsNo, revision: metadata.pstNo });
      entry.detail = detail;
      const group = attachmentGroup(metadata.untyAtchFileNo);
      const [body, attachments] = await Promise.allSettled([
        requestNoticePostBody(bbsNo, pstNo, session).then((response) => {
          const data = noticePostRecord(response.dlPstCnM);
          if (data.bbsNo !== bbsNo || String(data.pstNo) !== pstNo)
            throw collectionValidationError("공지사항 본문 키가 일치하지 않습니다.", "dlPstCnM",
              { number: bbsNo, revision: pstNo }, { number: data.bbsNo, revision: data.pstNo });
          return response;
        }),
        Promise.resolve(group ? collectAttachments(group, "notice-post") : undefined).then((value) => {
          // 현재 게시글 한 건을 기존 원본 구조로 전달해 PDF를 바로 등록한다.
          if (value && progress) {
            const data = { list, entries: [{ ...entry, attachments: value }] };
            progress.report(baseAmount ? { baseAmount: { posts: data } } : { posts: data });
          }
          attachmentReported = true;
          finishEntry(true);
          return value;
        }, (error: unknown) => {
          // 목록 실패는 비PDF 판정에 영향을 주고 기존 수집 오류 처리도 유지한다.
          attachmentReported = true;
          finishEntry(false);
          throw error;
        }),
      ]);
      throwIfMaintenance(body, attachments);
      if (body.status === "fulfilled") entry.body = body.value;
      else recordFailure?.(body.reason);
      if (attachments.status === "fulfilled") entry.attachments = attachments.value;
      else recordFailure?.(attachments.reason);
    } catch (error) {
      // 상세 조회부터 실패하면 해당 게시글의 첨부 존재 여부도 알 수 없다.
      if (!attachmentReported) finishEntry(false);
      const maintenance = findMaintenance(error);
      if (maintenance) throw maintenance;
      // 일반 상세 오류에서는 목록의 게시글 식별자를 보존하고 다음 게시글을 조회한다.
      recordFailure?.(error);
    }
  }
  return { list, entries };
}

/**
 * 기초금액 원본과 전용 공지는 독립적으로 수집한다. 파일 목록은 상세에 공개 대상이 있을 때 조회한다.
 * @param key 기초금액 상세와 전용 공지의 공고 키.
 * @param recordFailure 원본 저장을 계속할 수 있는 부가 자료 실패를 기록하는 함수.
 * @param progress 조정근거와 기초금액 전용 공지의 조기 등록 진행 상태.
 * @returns 기초금액 상세, 공개 조정근거와 전용 공지의 수집 결과.
 * @throws 개별 조회가 점검으로 중단된 경우.
 */
async function collectNoticeBaseAmount(
  key: NoticeKey,
  recordFailure?: (error: unknown) => void,
  progress?: NoticeAttachmentProgress,
): Promise<NoticeBaseAmount> {
  const detailAndFile = async (): Promise<NoticeBaseAmount> => {
    const request = await createG2bSession();
    const detail = await fetchBaseAmountDetail(key, request);
    const target = baseAmountAdjustmentFile(detail);
    if (!target) return { detail };
    try {
      const response = await collectAttachments(target.group, "base-amount-adjustment", request);
      return { detail, adjustment: { ...target, response } };
    } catch (error) {
      if (findMaintenance(error)) throw error;
      recordFailure?.(error);
      return { detail, unavailable: ["adjustment"] };
    }
  };
  // 조정근거와 전용 공지는 서로를 기다리지 않고 첨부 목록을 게시한다.
  const detailRequest = detailAndFile();
  const postsRequest = collectNoticePosts(key, recordFailure, true, progress);
  const trackedDetail = progress ? detailRequest.then((value) => {
    if (value.adjustment) progress.report({ baseAmount: value });
    progress.finish("adjustment", !value.unavailable?.length);
    return value;
  }, (error: unknown) => {
    progress.finish("adjustment", false);
    throw error;
  }) : detailRequest;
  const [detail, posts] = await Promise.allSettled([
    trackedDetail,
    progress ? progress.observe("base-posts", postsRequest) : postsRequest,
  ]);
  throwIfMaintenance(detail, posts);
  const baseAmount: NoticeBaseAmount = {
    ...(detail.status === "fulfilled" ? detail.value : {}),
    posts: posts.status === "fulfilled" ? posts.value : undefined,
  };
  for (const [part, outcome] of [["detail", detail], ["posts", posts]] as const) {
    if (outcome.status === "rejected") {
      recordFailure?.(outcome.reason);
      (baseAmount.unavailable ??= []).push(part);
    }
  }
  return baseAmount;
}

/**
 * 통합검색 진입 유형을 먼저 선택하고 일반 상세에서 필요한 기준번호를 보완한 뒤 상세, 문서와 계약 연결을 수집한다.
 * 일반 공고의 부가 자료를 수집하고 카탈로그·민간·연계기관은 업무진행 응답에서 개찰 조회 대상을 찾는다.
 * 일반 부가 조회 오류는 허용하며, 점검을 확인하면 공고 행을 저장할 호출자에게 오류를 전달한다.
 * 사전규격 상세 조회 불가 응답은 공고의 표시 상태로 반환한다.
 * 독립적으로 완료된 관련 자료는 저장될 수 있다.
 * @param key 공고번호와 차수.
 * @param methodCode 상세 요청의 낙찰방법 코드이자 동일 업무진행 행에 코드가 없을 때의 판정값.
 * @param recordFailure 본문 저장을 계속할 수 있는 부가 조회 실패를 이력에 남기는 콜백.
 * @param lookup 기간 목록에서 확보한 원본 차수와 상세 경로 선택 정보.
 * @param publishAttachments 현재 공고 워커 실행권으로 조기 후보를 등록하는 선택 함수.
 * @param recordWarning 전체 수집을 계속하는 배정요청 조회 실패를 기록한다.
 * @param forceOpening 저장된 개찰 상세도 갱신하는 수동 개찰 수집 여부.
 * @returns 공고 원본, 개찰차수별 결과와 배정요청 실패 여부.
 * @throws 공고 상세 조회 또는 식별자 검증에 실패하거나 상세·부가 조회에서 점검을 확인한 경우.
 */
export async function collectNotice(
  key: NoticeKey,
  methodCode: string,
  recordFailure?: (error: unknown) => void,
  lookup?: NoticeLookup,
  publishAttachments?: (files: readonly AttachmentRegistrationCandidate[]) => Promise<void>,
  recordWarning?: (error: unknown) => void,
  forceOpening = false,
): Promise<{ notice: Notice; openingReport: OpeningCollectionReport; assignmentFailed?: boolean }> {
  const collectedAt = new Date().toISOString();
  // 이전 큐에 저장된 연계 행은 전용 요청에 필요한 통합번호를 목록에서 한 번 복원한다.
  const metadata = lookup?.registrationType === "통050001" && !lookup.linkedInstitutionKey
    ? (await findNoticeLookup(key)) ?? lookup : lookup ?? await findNoticeLookup(key);
  const unified = metadata?.registrationType === "통050001" ? metadata : undefined;
  // 통합 상세 요청과 업무진행에 사용하는 연계기관 번호를 각각 확보한다.
  const linkedInstitutionKey = unified?.linkedInstitutionKey;
  const requestKey = unified ? {
    number: unified.linkedInstitutionSourceNumber || key.number, revision: unified.rawRevision,
  } : key;
  // 일반 상세 경로는 업무진행 HTTP 요청과 보조 연결 준비를 겹친다.
  if (!unified && metadata?.businessCode !== etcNoticeBusinessCode) prepareNoticeLookupConnection();
  const workProgress = await fetchWorkProgress(requestKey).catch((error) => {
    const maintenance = findMaintenance(error);
    if (maintenance) throw maintenance;
    // 일반 오류에서는 업무구분을 알 수 없어 기존 상세 조회를 시도한다.
    recordFailure?.(error);
    return undefined;
  });
  // 같은 번호와 차수의 업무진행 행만 전용 상세 유형과 낙찰방법을 보완하는 데 사용한다.
  const matchingProgress = workProgress?.find((row) => row?.bidPbancNo === key.number &&
    /^\d{1,3}$/.test(String(row.bidPbancOrd)) && String(row.bidPbancOrd).padStart(3, "0") === key.revision);
  // 목록 또는 정확한 업무진행 행의 코드가 있으면 다른 차수의 값으로 덮어쓰지 않는다.
  const knownCode = metadata?.businessCode || matchingProgress?.prcmBsneSeCd;
  // BK 번호가 없는 기타 공고는 기존 업무진행 응답에서 유형을 보완한다.
  const fallbackEtc = !knownCode && workProgress?.some((row) => row?.prcmBsneSeCd === etcNoticeBusinessCode);
  // 이전 민간 응답의 유형 보완 규칙은 정확한 업무구분이 없을 때 적용한다.
  const businessCode = knownCode || workProgress?.find(
    (row) => privateNoticeBusinessCodes.has(row?.prcmBsneSeCd),
  )?.prcmBsneSeCd;
  // 통합·연계기관은 전용 경로를 유지하고 일반 공고는 원본 순서에 따라 민간을 기타보다 먼저 판정한다.
  const isPrivate = !unified && privateNoticeBusinessCodes.has(businessCode);
  // 이전 업무진행 응답에 BK 번호 없이 들어온 기타 행은 민간 유형이 확인되지 않은 경우에만 사용한다.
  const isEtc = Boolean(unified) || (!isPrivate && (knownCode === etcNoticeBusinessCode || Boolean(fallbackEtc)));
  // 동일 공고의 업무진행 낙찰방법을 우선하고 목록·수동 입력으로 전달된 값은 보완용으로 사용한다.
  const routingMethod = (typeof matchingProgress?.scsbdMthdCd === "string" && matchingProgress.scsbdMthdCd.trim()) ||
    metadata?.methodCode || methodCode.trim();
  // 연계기관·민간·기타를 먼저 판별한 뒤 다수공급자계약과 카탈로그계약을 MAS 상세로 보낸다.
  const mas = !isPrivate && !isEtc && (routingMethod === "낙030004" || routingMethod === "낙030031");
  // 민간 공고는 전용 응답과 후속 게시글·첨부에서 사용할 세션을 함께 확보한다.
  const privateSource = isPrivate
    ? await fetchPrivateNotice({ ...key, revision: metadata?.rawRevision ?? key.revision })
    : undefined;
  // 일반 상세에 진입한 공고에서만 MainBidPbancM 본문 유형을 판정한다.
  const usesMainDetail = !isPrivate && !isEtc && !mas;
  // 목록의 기준번호는 원본 코드의 선행 0을 보존하고 공란만 조회 보완 대상으로 삼는다.
  const criteria = metadata?.scsbdMthdDtlsCrtrNo?.trim() ?? "";
  // 내자와 일반용역의 하위 분기에 기준번호가 필요한 경우에만 기본정보의 응답을 기다린다.
  const classificationInfo = usesMainDetail && (knownCode === "01" || knownCode === "03") && !criteria
    ? await fetchNoticeClassificationInfo(key).catch(
      /**
       * 보완 조회가 실패하면 원인을 기록하고 확보한 판정값을 사용하도록 전달한다.
       * @param error 기본정보 조회 중 발생한 오류.
       * @returns 기존 값으로 판정할 수 있도록 반환하는 undefined.
       * @throws 점검으로 수집을 중단할 때 점검 오류를 전달한다.
       */
      function handleClassificationFailure(error: unknown) {
        // 점검이면 후속 상세 요청을 시작하지 않고 공고 수집을 중단한다.
        const maintenance = findMaintenance(error);
        if (maintenance) throw maintenance;
        // 일반 오류는 정상 공란과 구분해 이력에 남긴 뒤 상세 수집을 진행한다.
        recordFailure?.(error);
        return undefined;
      },
    ) : undefined;
  // 조회에 성공하면 확인된 낙찰방법을 사용하고, 기준번호가 비어 있어도 후속 분기를 계속 판정한다.
  const mainDetail = usesMainDetail
    ? classifyMainNoticeDetail(knownCode, classificationInfo?.method || routingMethod, classificationInfo?.criteria ?? criteria)
    : undefined;
  // 실제 전용 API를 사용하는 유형만 전용 응답 검증과 부가 조회에 참여시킨다.
  const construction = mainDetail === "construction";
  // 기술용역 전용 제출과 응답 검증에 사용한다.
  const technicalService = mainDetail === "technical-service";
  // 기존 분류 결과를 카탈로그 전용 요청과 저장본 표시에 사용한다.
  const catalog = mainDetail === "catalog";
  // 04 일반용역 외자는 전용 제출 구현 전까지 품목 상세 응답 형식을 사용한다.
  const foreignGoods = mainDetail === "foreign-goods";
  // 리스 세 업무구분의 공통 전용 제출과 부가 조회에 사용한다.
  const lease = mainDetail === "lease";
  // 비축 전용 제출과 후속 품목 요청에 원래 업무구분을 전달한다.
  const reserveCode = mainDetail === "reserve" && (knownCode === "12" || knownCode === "13") ? knownCode : undefined;
  // 일반·경쟁적대화·우수제품이 사용하는 품목 상세에서만 구매대상물품 후속 페이지를 수집한다.
  const pagedItems = mainDetail === "item" || mainDetail === "domestic-goods" || mainDetail === "general-service" ||
    mainDetail === "competitive-dialogue" || mainDetail === "excellent-product";
  // 카탈로그·외자·리스·비축 응답에서 공통으로 사용하는 전용 상세 맵을 선택한다.
  const dedicatedDetail = catalog || foreignGoods || lease || Boolean(reserveCode);
  // 기준번호를 기록하기 전에 큐에 들어간 외자 공고만 같은 번호와 차수의 목록 행을 다시 확인한다.
  const foreignGoodsCriteria = foreignGoods
    ? metadata?.scsbdMthdDtlsCrtrNo ??
      (lookup ? (await findNoticeLookup(key))?.scsbdMthdDtlsCrtrNo : undefined) ?? ""
    : "";
  // 공사 상세의 개발 화면과 일반 상세는 같은 제출 ID를 사용한다.
  // 통합 키가 확인된 연계기관 공고는 기존 통합 상세보다 전용 조회를 우선한다.
  const raw = linkedInstitutionKey ? await fetchLinkedInstitutionNotice(linkedInstitutionKey) :
    unified ? await fetchEtcNotice(requestKey, unified.businessCode) :
    isEtc ? await fetchEtcNotice(key) : privateSource ? privateSource.raw :
    // 통합검색에서 선택한 MAS는 일반 상세의 업무별 제출을 실행하지 않는다.
    mas ? await fetchMasNotice(key) :
    // 카탈로그는 구매대상물품의 후속 페이지까지 검증한 원본으로 상세 처리를 진행한다.
    catalog && knownCode ? await fetchCatalogNotice(key, knownCode, submissionPrefix + "selectCtglBidPbac") :
    // 비축 품목의 후속 페이지까지 검증한 뒤 기존 문서와 연관 자료 수집으로 넘어간다.
    reserveCode ? await fetchReserveNotice(key, reserveCode, submissionPrefix + "sbmBidPbacRqdc") :
    // 리스 본문·품목·진행현황은 원본 제출 형식으로 요청하고 오류는 공통 수집 처리에 전달한다.
    lease ? await postG2b(
      "/pn/pnp/pnpe/BidPbac/selectLaseBidPbacDtlInfo.do",
      submissionPrefix + "sbmBidPbacRqdc",
      {
        dlBidPbancM: {
          ...Object.fromEntries(leaseEmptyRequestFields.map((field) => [field, ""])),
          bidPbancNo: key.number,
          bidPbancOrd: key.revision,
          prcmBsneSeCd: knownCode,
        },
      },
    ) :
    // 자체·중앙조달 HAR 공통 제출의 식별값을 전달하고 응답은 원본 구조로 보존한다.
    foreignGoods ? await postG2b(
      "/pn/pnp/pnpe/BidPbac/selectFrcpBidPbacDtlInfo.do",
      submissionPrefix + "sbmBidPbacRqdc",
      {
        dlBidPbancM: {
          ...Object.fromEntries(foreignGoodsEmptyRequestFields.map((field) => [field, ""])),
          bidPbancNo: key.number,
          bidPbancOrd: key.revision,
          prcmBsneSeCd: "02",
          scsbdMthdDtlsCrtrNo: foreignGoodsCriteria,
        },
      },
    ) :
    // 기술용역 기본 상세는 익명 세션과 입찰공고 헤더로 설계공모 평가결과 공개 여부를 받는다.
    technicalService ? await postG2b(
      "/pn/pnp/pnpe/TechBidPbac/selectTechAnncMngV.do",
      bidNoticeDetailSubmissionPrefix + "selectTechAnncMngV",
      { dmItemMap: { bidPbancNo: key.number, bidPbancOrd: key.revision } },
      await createG2bSession(),
      bidNoticeDetailMenu,
    ) : pagedItems ? await fetchItemNoticePages(key, methodCode, submissionPrefix + "selectItemAnncMngV") : await postG2b(
    // 공사 외의 기본 상세와 전용 제출을 구현하기 전인 하위 유형은 품목 상세를 사용한다.
    construction ? "/pn/pnp/pnpe/facilBidPbac/selectFacilAnncMngV.do" :
      "/pn/pnp/pnpe/ItemBidPbac/selectItemAnncMngV.do",
    submissionPrefix + "selectItemAnncMngV",
    {
      dmItemMap: {
        bidPbancNo: key.number,
        bidPbancOrd: key.revision,
        scsbdMthdCd: construction ? methodCode || matchingProgress?.scsbdMthdCd || "" : methodCode,
        currentPage: 1,
        // 공사 화면은 요청 본문에도 업무구분을 명시한다.
        ...(construction ? { prcmBsneSeCd: constructionBusinessCode } : {}),
      },
    },
  );
  const privateDetail = privateSource ? raw.result?.bidPbancMap : undefined;
  // 민간과 비축은 전용 원본을 보존하고 기존 목록 집계가 참조하는 공통 맵도 제공한다.
  const payload = privateSource ? {
    ...raw,
    dmItemMap: {
      ...raw.result?.dmItemMap, ...privateDetail,
      prcmBsneSeCd: businessCode,
      dmstUntyGrpNm: privateDetail?.grpNm,
    },
  } : reserveCode ? { ...raw, dmItemMap: raw.dlBidPbancM } : raw;
  // 전용 응답은 일반 상세와 다른 맵에 공고 식별자 및 부가 조회 키를 제공한다.
  const detail = isEtc ? etcNoticeDetail(payload) : privateSource ? privateDetail :
    dedicatedDetail ? payload.dlBidPbancM : payload.dmItemMap;
  // 기타 상세의 별도 BM 번호는 BK 번호로 요청한 공고의 저장 키와 다르다.
  const number = linkedInstitutionKey ? detail?.untyBidPbancNo : isEtc ? detail?.bidPbancUntyNo : detail?.bidPbancNo;
  const revision = linkedInstitutionKey ? detail?.untyBidPbancOrd : isEtc ? detail?.bidPbancUntyOrd : detail?.bidPbancOrd;
  // 전용 상세의 통합 키는 원본 차수까지 비교하고 연계기관 번호로 저장할 때는 응답의 별칭도 확인한다.
  const invalidIdentity = linkedInstitutionKey
    ? number !== linkedInstitutionKey.number || revision !== linkedInstitutionKey.revision ||
      (key.number === linkedInstitutionKey.number
        ? linkedInstitutionKey.revision.padStart(3, "0") !== key.revision
        : detail?.bidPbancUntyNo !== key.number || unified?.rawRevision.padStart(3, "0") !== key.revision)
    : number !== key.number || !/^\d{1,3}$/.test(String(revision)) ||
      String(revision).padStart(3, "0") !== key.revision || (unified && String(revision) !== unified.rawRevision);
  if (
    invalidIdentity ||
    (isEtc && detail?.prcmBsneSeCd !== (unified?.businessCode ?? etcNoticeBusinessCode)) ||
    (construction && detail?.prcmBsneSeCd !== constructionBusinessCode) ||
    // 기술용역 응답에 업무구분이 있으면 요청 유형과 일치해야 한다.
    (technicalService && detail?.prcmBsneSeCd != null && detail.prcmBsneSeCd !== "" && detail.prcmBsneSeCd !== "05") ||
    // 외자 응답에 업무구분이 제공되면 전용 요청의 업무구분과 일치해야 한다.
    (foreignGoods && detail?.prcmBsneSeCd != null && detail.prcmBsneSeCd !== "" && detail.prcmBsneSeCd !== "02") ||
    // 리스 3종의 공통 응답이므로 요청한 업무 코드와 일치할 때만 저장한다.
    (lease && detail?.prcmBsneSeCd !== knownCode) ||
    typeof detail?.bidPbancNm !== "string" ||
    !detail.bidPbancNm.trim()
  ) {
    // 실패 이력에서 실제 검증한 응답 맵을 확인할 수 있도록 경로를 선택한다.
    const detailField = isEtc ? "dlUntyBidPbancM" : privateSource ? "result.bidPbancMap" : dedicatedDetail ? "dlBidPbancM" : "dmItemMap";
    const field = typeof detail?.bidPbancNm !== "string" || !detail.bidPbancNm.trim()
      ? `${detailField}.bidPbancNm` : detailField;
    throw collectionValidationError("요청한 공고의 상세 응답을 받지 못했습니다.", field, key, { number, revision });
  }
  // 첨부 목록은 공고의 첨부 그룹만 조회하고, 제안요청은 상세 JS와 같이 협상계약에만 적용한다.
  const orderPlanLookupNumber = isEtc ? undefined : getNoticeOrderPlanNumber(payload);
  const priorSpecNumber = isEtc ? undefined : getNoticePriorSpecNumber(payload);
  const group = privateSource ? attachmentGroup(detail.untyAtchFileNo) :
    isEtc ? noticeAttachmentGroup(payload) : detail.itemPbancUntyAtchFileNo?.trim();
  // 규격서 첨부는 일반 공고 첨부와 별도 그룹으로 조회한다.
  const specificationGroup = construction ? attachmentGroup(detail.pbancSpecUntyAtchFileNo) : undefined;
  // MAS 규격 첨부는 품목공고 파일과 독립된 공개 그룹에서 조회한다.
  const masSpecificationGroup = mas ? attachmentGroup(detail.pbancSpecUntyAtchFileNo) : undefined;
  // 나라장터는 국가계약법 적격심사 대상 중 전문 유지보수공사에만 별도의 적용 기준을 조회한다.
  const checkMainTradeRate = construction && detail.lcrtTyCd === "계040001" &&
    detail.scsbdMthdCd === "낙030001" && detail.cbsarSeCd === "건060002" &&
    detail.csrtCstrnTyCd === "건130002" && detail.scsbdMthdDtlsCrtrNo !== "00805";
  const linkedRows = isEtc ? workProgress?.map((row) => {
    // 기타 업무진행 행은 BK 번호 없이 상세의 BM 번호만 반환할 수 있다.
    if (row && !row.bidPbancNo && typeof detail.untyBidPbancNo === "string" &&
        detail.untyBidPbancNo && row.untyBidPbancNo === detail.untyBidPbancNo &&
        /^\d{1,3}$/.test(String(row.untyBidPbancOrd)) &&
        String(row.untyBidPbancOrd).padStart(3, "0") === String(detail.untyBidPbancOrd).padStart(3, "0")) {
      return { ...row, bidPbancNo: key.number, bidPbancOrd: key.revision };
    }
    return row;
  }) : workProgress;
  // 연계기관 전용 상세의 자체번호와 목록의 원본 차수를 조회 키로 사용하고 현재 공고의 저장 키를 보존한다.
  const linkedOpeningIdentity = linkedInstitutionKey && typeof detail.bidPbancUntyNo === "string" &&
    detail.bidPbancUntyNo.trim() &&
    (!unified?.linkedInstitutionSourceNumber || unified.linkedInstitutionSourceNumber === detail.bidPbancUntyNo)
    ? { source: { ...requestKey, number: detail.bidPbancUntyNo }, storage: key } : undefined;
  // 기존 큐 후보에 참여하는 출처만 기다리고 규격서 전용 다운로드와 개찰·계약 조회는 별도로 진행한다.
  const baseAmountApplies = !isEtc && !privateSource && noticeBaseAmountRows(payload).length > 0;
  const parts: NoticeAttachmentPart[] = ["body", "proposal", "posts", "private-posts"];
  if (baseAmountApplies) parts.push("base-posts", "adjustment");
  const progress = publishAttachments ? createNoticeAttachmentProgress({
    ...key, title: detail.bidPbancNm, collectedAt, payload,
    // 조기 등록도 MAS 품목 첨부의 원본 경로를 선택한다.
    documents: { linkedInstitution: linkedInstitutionKey ? true : undefined, mas: mas ? true : undefined },
  }, parts, publishAttachments) : undefined;
  // 본문 첨부와 제안요청을 각각 시작하고 성공한 원본을 즉시 넘긴다.
  const attachmentRequest = group
    ? collectAttachments(group, privateSource ? "private-notice" : isEtc ? "etc-notice" : mas ? "mas-notice" : "notice", privateSource?.request)
    : undefined;
  const proposalRequest = !mas && !isEtc && !privateSource && detail.scsbdMthdCd === "낙030005" &&
  detail.rfpNo?.trim() &&
  /^\d{1,3}$/.test(String(detail.rfpOrd))
  ? collectProposal(
    key,
    detail.rfpNo,
    detail.rfpOrd,
    detail.prcmBsneSeCd,
    // 기존 평가위원 배정요청 적용 범위를 유지한다.
    !catalog && !construction && !technicalService && !foreignGoods && !lease && !reserveCode && !linkedInstitutionKey,
    // 내부 평가표는 일반공고 물품 내자·일반용역에만 적용한다.
    ["01", "03"].includes(detail.prcmBsneSeCd) &&
      !catalog && !construction && !technicalService && !foreignGoods && !lease && !reserveCode && !linkedInstitutionKey,
    recordWarning,
  )
  : undefined;
  // 교부 첨부는 현재 교부일시와 유효한 그룹이 확인된 경쟁적대화 공고에서만 조회한다.
  const finalRfpGroup = !mas && !catalog && !linkedInstitutionKey ? finalRfpAttachmentGroup(payload) : undefined;
  // 일반·민간 게시글은 각각 해당하는 공고 유형에서만 조회한다.
  const postsRequest = mas || isEtc || privateSource ? undefined : collectNoticePosts(key, recordFailure, false, progress);
  const privatePostsRequest = privateSource
    ? fetchPrivateNoticePosts(key, detail.pbancSttsCd, privateSource.request, recordFailure, progress) : undefined;
  // 검증된 상세가 적용 유형이면 이번 수집에서만 조건부 안내를 판정한다.
  const guidanceType = catalog || mas || isEtc || privateSource || linkedInstitutionKey ? undefined
    : construction ? "construction" : technicalService ? "technical" : foreignGoods ? "foreign"
    : detail.prcmBsneSeCd === "01" ? "goods" : undefined;
  // 공사·별도 업무 상세를 제외하고 일반·외자·기술용역·경쟁적대화 평가 조회를 연결한다.
  const evaluationKind = isEtc || privateSource || linkedInstitutionKey || mas ? undefined
    : technicalService ? "technical" : foreignGoods || mainDetail === "foreign-service" ? "foreign"
    : pagedItems && detail.scsbdMthdCd === "낙030008" ? "competitive-dialogue"
    : mainDetail === "domestic-goods" || mainDetail === "general-service" ||
      (mainDetail === "item" && ["01", "03"].includes(detail.prcmBsneSeCd)) ? "general" : undefined;
  // 단계별 원본 맵과 원본 공고차수를 전달하고 부가 조회 실패를 이력에 남긴다.
  const evaluationRequest = evaluationKind ? collectNoticeEvaluation(
    { number: key.number, revision: String(revision) }, evaluationKind, detail,
    noticePostRecord(technicalService ? payload.dmItemSubMap2 : foreignGoods ? detail : payload.dmEvlStepMap),
    recordFailure,
    evaluationKind === "competitive-dialogue" ? noticePostRecord(payload.dmLastRfpDtbn) : undefined,
  ) : undefined;
  // 일반 부가 조회 오류는 공고 저장을 허용하지만 점검이 있으면 공고 저장을 보류한다.
  const outcomes = await Promise.allSettled([
    progress ? progress.observe("body", attachmentRequest, (attachments) => ({ documents: { attachments } })) : attachmentRequest,
    // 조회 대상이 아니어도 출처를 정상 완료해 다른 출처의 비PDF 등록 대기를 해제한다.
    progress && proposalRequest
      ? progress.observe("proposal", proposalRequest,
        /**
         * 조회를 마친 제안요청 문서를 조기 첨부 후보 구성기에 전달한다.
         * @param result 제안요청 조회가 반환한 문서와 배정요청 처리 결과.
         * @returns 첨부 후보 구성에 필요한 제안요청 문서 원본.
         */
        function proposalFragment(result) {
          // 조기 등록에 필요한 문서만 전달하고 배정요청 상태는 원래 결과에 남긴다.
          return { documents: { proposal: result.proposal } };
        })
      : progress ? progress.observe("proposal", undefined) : proposalRequest,
    linkedRows ? collectNoticeContractLinks(key, linkedRows, recordFailure) : undefined,
    // MAS와 일반 기타 공고는 기존 제외를 유지하고 카탈로그·민간·연계기관은 업무진행 결과를 재사용한다.
    mas || (isEtc && !linkedOpeningIdentity) ? { targetRevisions: [], succeededRevisions: [], failures: [], list: undefined, listFailed: undefined, listError: undefined, listSkipped: undefined }
      : collectNoticeOpeningResults(
        payload,
        key,
        catalog || privateSource || linkedOpeningIdentity ? workProgress ?? [] : undefined,
        linkedOpeningIdentity,
        forceOpening,
      ),
    progress ? progress.observe("posts", postsRequest) : postsRequest,
    orderPlanLookupNumber ? collectOrderPlan(orderPlanLookupNumber, false, { fromNotice: true }) : undefined,
    priorSpecNumber ? collectPriorSpec(priorSpecNumber) : undefined,
    progress ? progress.observe("private-posts", privatePostsRequest) : privatePostsRequest,
    privateSource ? fetchPrivateNoticeCodeNames(privateSource.request) : undefined,
    baseAmountApplies ? collectNoticeBaseAmount(key, recordFailure, progress) : undefined,
    // 원본 공사 화면이 조회하는 문서 종류만 요청하고 규격서 목록을 원본 키로 보존한다.
    specificationGroup ? collectDocumentList(
      "/pn/pnp/pnpg/bidInfoChg/selectPbancSpecUntyAtchFileList.do",
      submissionPrefix + "sbmSrch",
      { dlSpecUntyAtchFileDwnldM: { untyAtchFileNo: specificationGroup, atchFileKndCds: constructionSpecificationKinds } },
      undefined,
      "dlSpecUntyAtchFileL",
    ) : undefined,
    // 별도 심사 기준 조회는 공고 식별자와 나라장터 항목 코드를 사용한다.
    checkMainTradeRate ? postG2b(
      "/pn/pnp/pnpe/commBidPbac/getPbancAplcnPotm.do",
      submissionPrefix + "sbmPbancAplcnPotm",
      { dmParam: { bidPbancNo: key.number, bidPbancOrd: key.revision, ctrtCd: "PNPE221", pritmVal: "0001" } },
    ) : undefined,
    guidanceType ? collectNoticeGuidance(guidanceType, detail, payload.dmItemItemList, recordFailure) : undefined,
    // 리스와 비축은 같은 관련공고 제출을 사용하며 일반 오류가 나면 공통 부가 조회 정책을 따른다.
    lease || reserveCode ? postG2b(
      "/pn/pnp/pnpe/commBidPbac/selectRelaPbancList.do",
      submissionPrefix + "selectRelaPbancList",
      { dmParamMap: { bidPbancNo: key.number, bidPbancOrd: key.revision, relaPbancList: "" } },
    ) : undefined,
    // 비축의 첨부 표시 기준과 안내 조회는 파일 목록과 독립적으로 진행한다.
    reserveCode ? fetchReserveAttachmentNotice(key) : undefined,
    // MAS 규격 그룹이 있을 때만 공고규격 첨부 목록을 조회한다.
    masSpecificationGroup ? collectAttachments(masSpecificationGroup, "mas-specification") : undefined,
    // 평가 API가 종료되기 전까지 전체 저장 시점을 기다린다.
    evaluationRequest,
    // 본문 및 협상계약의 제안요청 목록과 별개로 현재 교부본의 첨부를 조회한다.
    finalRfpGroup ? collectAttachments(finalRfpGroup, "final-rfp") : undefined,
  ]);
  // 모든 분기가 종료되면 시작된 등록을 마쳐 실행권 밖에 쓰기를 남기지 않는다.
  await progress?.flush();
  // 부가 조회별 결과를 분리해 기존 저장 항목과 규격서 목록에 반영한다.
  const [attachments, proposal, contractLinks, openingResults, posts, orderPlan, priorSpec, privatePosts, privateCodeNames, baseAmount, specifications, mainTradeRate, guidance, related, reserveAttachmentNotice, masSpecifications, evaluation, finalRfpAttachments] = outcomes;
  const collectedOrderPlan = orderPlan.status === "fulfilled" ? orderPlan.value : undefined;
  if (recordFailure) {
    if (collectedOrderPlan?.attachmentFailure) recordFailure(collectedOrderPlan.attachmentFailure.reason);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected" && !findMaintenance(outcome.reason)) recordFailure(outcome.reason);
    }
  }
  if (openingResults.status === "rejected") throw openingResults.reason;
  const openingReport = openingResults.value;
  try {
    // 공고 단위 목록 오류와 차수별 상세 오류를 모두 점검 처리에 포함한다.
    throwIfMaintenance(...outcomes, { status: "rejected", reason: openingReport.listError }, ...openingReport.failures.map(({ error }) => ({
      status: "rejected", reason: error,
    })));
  } catch (error) {
    throw new NoticeCollectionDeferred(openingReport, error);
  }
  // 목록 실패는 개찰차수 실패와 분리하되 공고 수집 이력과 재시도에는 반영한다.
  if (openingReport.listFailed) recordFailure?.(openingReport.listError);
  if (openingReport.failures.length) {
    console.error("개찰결과 수집 실패:", openingReport.failures);
    for (const { error } of openingReport.failures) recordFailure?.(error);
  }
  // 문서 조회 오류가 공고 상세와 다른 문서의 저장을 막지 않도록 실패 종류를 따로 기록한다.
  const documents: NonNullable<Notice["documents"]> = {
    // 모든 페이지를 확인한 개찰 목록과 최근 갱신 실패를 별도로 저장한다.
    openingList: openingReport.list,
    openingListFailed: openingReport.listFailed,
    // 정상 조회와 일반 부분 실패를 구분한 평가 원본을 저장한다.
    evaluation: evaluation.status === "fulfilled" ? evaluation.value : undefined,
    attachments:
      attachments.status === "fulfilled" ? attachments.value : undefined,
    proposal: proposal.status === "fulfilled" ? proposal.value?.proposal : undefined,
    // 정상 빈 목록도 실패와 구분할 수 있도록 성공 응답을 그대로 보관한다.
    finalRfpAttachments: finalRfpAttachments.status === "fulfilled" ? finalRfpAttachments.value : undefined,
    unavailable: [],
    // 이전 일반 상세 자료와 전용 API 원본으로 수집한 기술용역 자료를 구별한다.
    technicalService: technicalService ? true : undefined,
    // 카탈로그 전용 원본으로 다시 수집한 공고에 전용 표시 모델을 적용한다.
    catalog: catalog ? true : undefined,
    // 외자 전용 상세를 수집한 저장본에만 전용 화면을 활성화한다.
    foreignGoods: foreignGoods ? true : undefined,
    // 전용 API로 수집한 리스 공고에서만 원본에 맞는 상세 화면을 활성화한다.
    lease: lease ? true : undefined,
    // MAS 전용 원본이 있는 저장본에는 구매공고 상세 탭을 표시한다.
    mas: mas ? true : undefined,
    // 첨부 순번이 두 그룹에서 겹칠 수 있으므로 규격 목록을 별도로 유지한다.
    masSpecifications: masSpecifications.status === "fulfilled" ? masSpecifications.value : undefined,
    // 저장된 파일이 없어도 관리자에게 규격 목록 조회 실패를 표시한다.
    masSpecificationFailed: masSpecifications.status === "rejected" ? true : undefined,
    // 이전 일반 상세 저장본과 구분해 비축 전용 표시 모델을 선택한다.
    reserve: reserveCode ? true : undefined,
    // 적용일 이후 비축 공고에서만 파일첨부 안내 원본과 치환 날짜를 보관한다.
    reserveAttachmentNotice: reserveAttachmentNotice.status === "fulfilled" ? reserveAttachmentNotice.value : undefined,
    // 같은 통합 맵을 쓰는 이전 상세와 구분하고 연계기관 별칭의 원본 차수를 검증용으로 저장한다.
    linkedInstitution: linkedInstitutionKey ? true : undefined,
    linkedInstitutionSourceRevision: linkedInstitutionKey ? unified?.rawRevision : undefined,
    // 이전에 일반 상세로 수집한 공사 공고의 화면을 구별할 수 있도록 수집 출처를 저장한다.
    construction: construction ? {
      specifications: specifications.status === "fulfilled" ? specifications.value : undefined,
      // 적용 기준 응답만 별도 보관해 상세 원본을 변경하지 않는다.
      mainTradeRateApplies: checkMainTradeRate && mainTradeRate.status === "fulfilled"
        ? [true, "Y", "true", 1, "1"].includes(mainTradeRate.value?.result) : undefined,
    } : undefined,
  };
  // 규격서 조회 실패도 다른 문서 실패와 같이 본문과 별도로 기록한다.
  if (specifications.status === "rejected") documents.unavailable?.push("construction-specifications");
  // 교부 목록 조회 실패 시 상세 화면과 재수집 단계에서 확인할 상태를 보관한다.
  if (finalRfpAttachments.status === "rejected") documents.unavailable?.push("finalRfpAttachments");
  if (attachments.status === "rejected")
    documents.unavailable?.push("attachments");
  if (proposal.status === "rejected") {
    documents.unavailable?.push("proposal");
    if (proposal.reason instanceof G2bAccessDenied)
      documents.proposalAccessDenied = true;
  }

  return {
    openingReport,
    // 저장 단계는 이 실패인 경우에만 동일 제안요청의 이전 결과를 보존한다.
    assignmentFailed: proposal.status === "fulfilled" ? proposal.value?.assignmentFailed : undefined,
    notice: {
      ...key,
      title: detail.bidPbancNm,
      collectedAt,
      // 전용 상세 본문을 그대로 두고 성공한 관련공고 맵만 별도 키에 보관한다.
      payload: related.status === "fulfilled" && related.value?.dmParamMap
        ? { ...payload, [reserveCode ? "reserveRelated" : "leaseRelated"]: related.value.dmParamMap } : payload,
      orderPlanNumber: collectedOrderPlan?.status === undefined ? collectedOrderPlan?.number : undefined,
      orderPlanStatus: collectedOrderPlan?.status,
      priorSpecStatus: priorSpec.status === "fulfilled" ? priorSpec.value?.status : undefined,
      privateCodeNames: privateCodeNames.status === "fulfilled" ? privateCodeNames.value : undefined,
      privatePosts: privatePosts.status === "fulfilled" ? privatePosts.value : undefined,
      posts: posts.status === "fulfilled" ? posts.value : undefined,
      documents,
      baseAmount: baseAmount.status === "fulfilled" ? baseAmount.value : undefined,
      // 새 수집에서 판정한 안내만 공고 JSON에 붙이고 기존 원본 맵은 유지한다.
      conditionalGuidance: guidance.status === "fulfilled" ? guidance.value : undefined,
      ...(contractLinks.status === "fulfilled" ? contractLinks.value : {}),
    },
  };
}

/** 점검으로 공고 저장을 보류할 때 이미 확인한 개찰 결과를 전달한다. */
export class NoticeCollectionDeferred extends Error {
  constructor(readonly openingReport: OpeningCollectionReport, cause: unknown) {
    super("나라장터 점검으로 공고 저장을 보류했습니다.", { cause });
  }
}

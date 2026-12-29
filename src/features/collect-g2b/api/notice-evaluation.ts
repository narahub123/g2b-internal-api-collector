import type { NoticeKey } from "@/entities/notice";
import { competitiveEvaluationEnabled, competitiveEvaluationKinds, noticeEvaluationKinds, type EvaluationRow, type NoticeEvaluation } from "@/entities/notice/model/notice-evaluation";
import { noticePostRecord as record } from "@/entities/notice/model/notice-posts";
import { collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { findMaintenance, throwIfMaintenance } from "@/shared/api/g2b/g2b-maintenance";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { bidNoticeDetailMenu, bidNoticeDetailSubmissionPrefix, postG2b } from "./request";
// 공통 평가표 상세 조회 메뉴다.
const sheetMenu = '{"menuNo":"13978","menuCangVal":"EEAZ001_01","bsneClsfCd":"%EC%97%85130033","scrnNo":"08243"}';
// 설계공모 공개 평가결과 조회 메뉴다.
const resultMenu = '{"menuNo":"23683","menuCangVal":"EEPH027_01","bsneClsfCd":"%EC%97%85130033","scrnNo":"09426"}';
// 일반·외자 상세 요청의 화면 식별자 접두사다.
const ordinaryFrame = "FIUA027_01_wframe_popupCnts_bidPbancWfrm_mainWframe_wframe1";
// 설계공모 단계별 요청의 화면 식별자 접두사다.
const technicalFrame = bidNoticeDetailSubmissionPrefix + "wframe";
// 등록 건수 검증과 실패 이력에 사용할 요청 경로다.
const countPath = "/pn/pnp/pnpe/commBidPbac/selectEvstInfo.do";
// 평가유형별 상세 원본을 조회하는 경로다.
const sheetPath = "/ee/eep/eepz/evlComm/selectPbancWrtEvstInfo.do";
// 공고 차수별 공개 평가결과를 조회하는 경로다.
const resultPath = "/ee/eep/eepe/designPbcs/selectDpcsEvlRsltPvLst.do";

/**
 * 공고번호·차수와 평가유형에 해당하는 평가표 원본을 조회한다.
 */
export async function collectEvaluationSheet(
  key: NoticeKey,
  code: string,
  step: "1" | "2",
  frame: string,
  request: Awaited<ReturnType<typeof createG2bSession>>,
): Promise<EvaluationRow> {
  const detail = await postG2b(
    sheetPath,
    `${frame}_EvstPV_wframe_popupCnts_sbmSrch`,
    {
      dlEvlCommM: {
        bidPbancNo: key.number,
        bidPbancOrd: key.revision,
        evlTyCd: code,
        evlStepVal: step,
      },
    },
    request,
    sheetMenu,
  );

  if (!Array.isArray(detail.dlEvstInfoL)) {
    throw collectionValidationError(
      "평가 조회 결과를 확인할 수 없습니다.",
      "dlEvstInfoL",
    );
  }

  return detail;
}

/**
 * 조회 대상 공고의 단계별 등록 건수와 상세, 공개 평가결과 원본을 수집한다.
 * 일반 오류는 해당 항목에 기록하고 성공한 다른 조회를 유지한다.
 * @param key 공고번호와 원본 차수.
 * @param kind 일반·외자·기술용역·경쟁적대화 중 현재 상세 화면 유형.
 * @param detail 낙찰방법과 공개 여부를 담은 원본 상세 맵.
 * @param evaluation 일반 또는 기술용역의 원본 평가단계 맵.
 * @param recordFailure 부가 조회 오류를 수집 이력에 추가하는 콜백.
 * @param finalRequest 경쟁적대화의 최종 평가시스템과 교부일시가 담긴 원본 맵.
 * @returns 조회 대상의 평가 원본 또는 적용 대상이 아니면 undefined.
 * @throws 나라장터 점검 응답이 확인된 경우.
 */
export async function collectNoticeEvaluation(
  key: NoticeKey, kind: "general" | "foreign" | "technical" | "competitive-dialogue",
  detail: EvaluationRow, evaluation: EvaluationRow, recordFailure?: (error: unknown) => void,
  finalRequest: EvaluationRow = {},
): Promise<NoticeEvaluation | undefined> {
  // 경쟁적대화의 두 단계에 원본의 공통 평가구분을 사용한다.
  const competitive = kind === "competitive-dialogue";
  // 낙찰방법을 상세 유형별 평가구분으로 변환한다.
  const category = competitive ? (detail.scsbdMthdCd === "낙030008" ? "평070011" : undefined) : kind === "technical"
    ? (detail.scsbdMthdCd === "낙030017" ? "평070014" : undefined)
    : detail.scsbdMthdCd === "낙030002" ? "평070024"
      : detail.scsbdMthdCd === "낙030003" ? "평070008" : undefined;
  // 평가구분에 해당하지 않으면 부가 요청을 시작하지 않는다.
  if (!category) return undefined;

  // 경쟁적대화와 두 단계 설계공모는 두 번째 단계까지 공개 조건을 확인한다.
  const candidates = (competitive || (kind === "technical" && ["00115", "00119"].includes(String(detail.scsbdMthdDtlsCrtrNo))))
    ? (["1", "2"] as const) : (["1"] as const);
  // 현재 응답에서 평가시스템을 사용하는 단계만 요청 대상으로 확정한다.
  const steps = candidates.filter((step) => competitive ? competitiveEvaluationEnabled(step, evaluation, finalRequest) : kind === "technical" ? evaluation[`evlSysUtztnYn${step}`] === "Y" : kind === "general"
    ? evaluation.evlSysUtztnYn === "Y"
    : (evaluation.evlSysUtztnYn ?? detail.evlSysUtztnYn) === "Y");
  // 비대상 단계의 이전 평가표나 결과가 재수집에 복원되지 않게 한다.
  if (!steps.length) return undefined;
  // 경쟁적대화에서 숨기는 유형의 상세 요청은 생략한다.
  const sheetKinds: readonly (typeof noticeEvaluationKinds)[number][] = competitive ? competitiveEvaluationKinds : noticeEvaluationKinds;

  // 모든 요청에서 나라장터 원본 공고번호와 차수를 공통으로 전달한다.
  const identity = { bidPbancNo: key.number, bidPbancOrd: key.revision };
  // 공개 평가결과 요청은 평가표 성공 여부와 독립적으로 한 번 실행한다.
  const publicResult = kind === "technical" && detail.pssrpEvlRsltRlsYn === "Y";
  // 평가 조회 대상으로 확정된 공고만 세션을 한 번 발급해 모든 평가 요청에 공유한다.
  const session = createG2bSession();

  /**
   * 일반 오류는 이력에 기록하고 점검 오류는 호출자에게 전달한다.
   * @param error 부가 API의 요청 또는 응답 검증 오류.
   * @throws 나라장터 점검 응답인 경우.
   */
  function handleFailure(error: unknown) {
    // 공고 수집의 공통 점검 흐름이 동작하도록 점검 오류를 그대로 전달한다.
    if (findMaintenance(error)) throw error;
    // 정상 응답의 빈 결과와 구분하도록 실패를 기록한다.
    recordFailure?.(error);
  }

  /**
   * 원본 배열 필드가 있는지 확인해 빈 배열과 잘못된 응답을 구분한다.
   * @param response API 원본 응답.
   * @param field 해당 API의 원본 배열 필드명.
   * @returns 확인된 원본 행 배열.
   * @throws 원본 배열이 응답에 없거나 배열이 아닌 경우.
   */
  function responseRows(response: EvaluationRow, field: string): unknown[] {
    // 응답 단계별로 요구되는 배열 필드를 찾는다.
    const rows = response[field];
    // 응답 불일치를 0건으로 저장하지 않는다.
    if (!Array.isArray(rows)) throw collectionValidationError("평가 조회 결과를 확인할 수 없습니다.", field);
    // 빈 배열을 포함한 원본 목록을 반환한다.
    return rows;
  }

  /**
   * 등록 건수를 조회하고 양수인 평가유형의 상세를 독립 수집한다.
   * @param step 조회를 허용한 원본 평가단계값.
   * @returns 단계에 속한 유형별 등록 건수, 상세 및 실패 상태.
   * @throws 부가 API에서 점검 응답을 확인한 경우.
   */
  async function collectStage(step: "1" | "2"): Promise<NoticeEvaluation["stages"][number]> {
    // 경쟁적대화는 기본제안서가 2번 프레임, 최종 교부가 1번 프레임을 사용한다.
    const frame = competitive ? bidNoticeDetailSubmissionPrefix + (step === "1" ? "wframe2" : "wframe1")
      : kind === "technical" ? technicalFrame + (step === "1" ? "4" : "5") : ordinaryFrame;
    // 상세 조회 전 실패하면 조회하지 못한 유형 전체를 표시한다.
    const stage: NoticeEvaluation["stages"][number] = { step, publicResult, sheets: [] };
    // 등록 건수 요청은 빈 유형 코드로 네 유형의 등록 여부를 한 번에 받는다.
    try {
      // 세션 발급을 기다린 뒤 등록 건수 맵을 요청한다. 발급 실패는 단계의 부가 조회 실패로 처리한다.
      const request = await session;
      const response = await postG2b(countPath, `${frame}_evlEvstChkRst`, { dmParam: {
        evlTyCd: "", evlSeCd: category, ...identity, rfpNo: "", rfpOrd: "", evlStepVal: step,
        lcrtTyCd: detail.lcrtTyCd ?? "", dmstUntyGrpNo: kind === "technical" ? detail.dmstUntyGrpNo ?? "" : "",
        ...(kind === "foreign" || competitive ? { evlMaagSeCd: "" } : {}),
      } }, request, kind === "technical" || competitive ? bidNoticeDetailMenu : undefined);
      // 해당 단계의 원본 유형 배열을 검증한다.
      const counts = responseRows(response, "result").map(record);
      // 유형별 요청을 모두 마칠 때까지 대기해 부분 성공을 보존한다.
      const outcomes = await Promise.allSettled(sheetKinds.map(async ([code]): Promise<NoticeEvaluation["stages"][number]["sheets"][number]> => {
        // 인덱스 대신 원본 유형 코드로 건수를 찾아 순서가 바뀌어도 대응한다.
        const result = record(counts.find((row) => row.evlTyCd === code)?.rstObj);
        // 빈 응답은 정상 0건으로 처리하며 개별 응답 오류는 따로 기록한다.
        const count = Number(result.exstEvlEvst ?? 0);
        try {
          // 유형별 업무 오류 및 유효하지 않은 건수를 실패로 처리한다.
          if (Number(result.ErrorCode ?? 0) !== 0 || !Number.isSafeInteger(count) || count < 0) {
            throw collectionValidationError("평가유형 등록 건수를 확인할 수 없습니다.", code);
          }
          // 등록 건수가 없으면 상세 요청을 생략한다.
          if (count === 0) return { code, count };
          // 등록된 유형의 평가표 원본을 공통 상세 조회로 요청한다.
          const detail = await collectEvaluationSheet(key, code, step, frame, request,);
          return { code, count, detail };
        } catch (error) {
          // 실패 이력을 남기고 확인이 끝난 양수 건수만 보존한다.
          handleFailure(error);
          return { code, count: Number(result.ErrorCode ?? 0) === 0 && Number.isSafeInteger(count) && count > 0 ? count : undefined, failed: true };
        }
      }));
      // 점검 응답은 다른 유형 요청이 모두 종료된 뒤 전달한다.
      throwIfMaintenance(...outcomes);
      // 성공과 일반 실패 상태를 조회 대상 유형의 원본 표시 순서로 저장한다.
      stage.sheets = outcomes.flatMap((outcome) => outcome.status === "fulfilled" ? [outcome.value] : []);
    } catch (error) {
      // 등록 건수 요청 전체가 실패하면 이 단계의 상세 조회를 생략한다.
      handleFailure(error);
      // 대상 유형마다 실패를 남겨 같은 단계의 이전 자료만 병합할 수 있게 한다.
      stage.sheets = sheetKinds.map(([code]) => ({ code, failed: true }));
    }
    // 성공과 실패를 구분한 단계 원본을 반환한다.
    return stage;
  }

  /**
   * 공개 조건을 충족한 첫 단계의 화면 요청으로 평가결과를 한 번 수집한다.
   * @returns 결과 원본 또는 정상 생략·실패 상태.
   * @throws 결과 요청에서 점검 응답을 확인한 경우.
   */
  async function collectResult(): Promise<Pick<NoticeEvaluation, "result" | "resultFailed">> {
    // 공개 대상 단계가 없으면 결과 API를 호출하지 않는다.
    if (!publicResult) return {};
    // 공개 대상의 첫 단계 프레임으로 원본 결과 목록을 요청한다.
    const frame = technicalFrame + (steps[0] === "1" ? "4" : "5");
    try {
      // 평가표와 같은 세션을 기다린 뒤 원본 초기 조회 조건을 전송한다.
      const request = await session;
      const result = await postG2b(resultPath, `${frame}_DesignPbcsEvlRsltPV_wframe_popupCnts_selectDpcsEvlRsltPvLst`, {
        dlSrchEvlInfoM: {
          ...identity, evlNo: "", evlNm: "", evlTyCd: "", voteTyCd: "", voteOrd: "", techEvlMthdCd: "",
          evlEndDt: "", scsbdMthdDtlsCrtrNo: "", grdnTrgtEtpsCnt: "", trgtEtpsCnt: "", pubDrawCnt: "",
          evlTrgtSqno: "", voteTyCdLst: "",
        },
      }, request, resultMenu);
      // 사업정보가 담긴 결과 원본도 표시용 변환 없이 저장한다.
      responseRows(result, "dlSrchEvlRsltL");
      return { result };
    } catch (error) {
      // 일반 실패를 정상 0건과 구분하며 점검은 공통 처리로 넘긴다.
      handleFailure(error);
      return { resultFailed: true };
    }
  }

  // 단계 요청과 결과 요청을 병행하고 점검을 포함한 모든 분기의 종료를 기다린다.
  const [stages, result] = await Promise.allSettled([Promise.allSettled(steps.map(collectStage)), collectResult()]);
  // 점검 상태는 기존 공고 부가 조회 정책에 따라 호출자에게 전달한다.
  throwIfMaintenance(result, stages, ...(stages.status === "fulfilled" ? stages.value : []));
  // 공고 차수 단위 결과를 단계별 평가표와 함께 한 번만 저장한다.
  return {
    category,
    stages: stages.status === "fulfilled"
      ? stages.value.flatMap((stage) => stage.status === "fulfilled" ? [stage.value] : []) : [],
    ...(result.status === "fulfilled" ? result.value : {}),
  };
}

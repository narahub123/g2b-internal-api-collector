import { collectionError, collectionValidationError } from "@/shared/api/g2b/collection-diagnostic";
import { attachmentSources } from "@/shared/model/g2b/g2b-attachments";
import { bidNoticeDetailMenu, postG2b, type G2bRequest } from "./request";

/**
 * 교부 첨부의 공개 목록 요청에 원본 공고 상세의 익명 요청 헤더를 추가한다.
 * @param url 공통 첨부 목록 API 주소.
 * @param init 공통 요청이 구성한 본문·메뉴·제출 헤더와 제한 시간.
 * @returns 나라장터 첨부 목록의 HTTP 응답.
 * @throws 통신 오류 또는 요청 중단이 발생한 경우.
 */
function requestFinalRfpAttachments(url: URL, init: RequestInit) {
  // 공고 상세의 메뉴 헤더는 보존하고 원본 화면의 참조 주소와 익명 사용자 표기를 추가한다.
  const headers = new Headers(init.headers);
  headers.set("Referer", url.origin + "/");
  headers.set("Usr-Id", "null");
  // 원본 HAR와 공개 조회 확인 결과에 맞춰 별도 세션 발급 없이 요청한다.
  return fetch(url, { ...init, headers });
}

/**
 * 문서 목록 응답의 필수 배열을 확인해 잘못된 응답을 저장 단계로 전달하지 않는다.
 *
 * @param path 문서 목록 조회 경로.
 * @param submission 요청 submission 식별자.
 * @param input 문서 조회 조건.
 * @param request 선택적 세션 요청 함수.
 * @param listKey 문서 목록 API가 반환하는 배열의 키.
 * @param menuInfo 요청 원본 화면의 메뉴 헤더. 생략하면 기존 공통 메뉴를 사용한다.
 * @returns 첨부 목록 배열이 확인된 API 원본 응답.
 * @throws 첨부 목록 형식이 올바르지 않거나 요청이 실패한 경우.
 */
export async function collectDocumentList(
  path: string,
  submission: string,
  input: object,
  request?: G2bRequest,
  listKey = "dlUntyAtchFileL",
  menuInfo?: string,
) {
  // 원본 메뉴와 첨부 요청 조건으로 목록을 조회하고 실패 단계 정보를 붙인다.
  const result = await postG2b(path, submission, input, request, menuInfo).catch((error: unknown) => {
    throw collectionError(error, { step: "첨부 문서 조회" });
  });
  // 규격서 조회처럼 별도 배열 이름을 사용하는 응답에도 동일한 검증을 적용한다.
  if (!Array.isArray(result[listKey])) {
    throw collectionError(collectionValidationError(
      `나라장터 문서 목록 응답 형식이 올바르지 않습니다: ${path}`,
      listKey,
    ), { step: "첨부 문서 응답 검증", request: { path, submissionId: submission } });
  }
  return result;
}

/**
 * 공고·발주계획·사전규격별 첨부 출처 설정을 적용해 공통 첨부 목록을 요청한다.
 *
 * @param untyAtchFileNo 첨부파일 그룹 번호.
 * @param scope 첨부 출처를 구분하는 업무 유형.
 * @param request 선택적 세션 요청 함수.
 * @returns 첨부 목록 조회 결과.
 */
export function collectAttachments(
  untyAtchFileNo: string,
  scope: keyof typeof attachmentSources,
  request?: G2bRequest,
) {
  // 교부 첨부는 공고 상세의 공개 목록 요청 규약을 사용한다.
  const finalRfp = scope === "final-rfp";
  // 기존 첨부 수집 경로에 출처 설정과 해당 업무코드를 전달한다.
  return collectDocumentList(
    "/fs/fsc/fscb/UntyAtchFile/selectUntyAtchFileList.do",
    "sbmInsertAtflGrp",
    {
      dlUntyAtchFileM: {
        ...attachmentSources[scope],
        untyAtchFileNo,
        atchFileSqnos: "",
        bsneClsfCd: scope === "private-notice" ? "업130031" : scope === "notice-post" || finalRfp ? "업130026" : scope === "base-amount-adjustment" ? "업130027" : "업130020",
        webPathUse: "N",
        isScanEnabled: false,
        imgUrl: "",
        atchFileKndCds: "",
        ignoreAtchFileKndCds: "",
        kbrdrIds: "",
        kuploadId: "",
        viewMode: "view",
        ignoreScrnIndtYn: "",
      },
    },
    request ?? (finalRfp ? requestFinalRfpAttachments : undefined),
    undefined,
    finalRfp ? bidNoticeDetailMenu : undefined,
  );
}

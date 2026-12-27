import { postG2b } from "@/features/collect-g2b/api/request";
import { g2bDownloadUrl } from "@/shared/api/g2b/g2b-download";
import { maintenanceResponse } from "@/shared/api/g2b/g2b-maintenance";

// 나라장터 원본의 메뉴 안내자료와 대상 첨부를 식별하는 서버 설정이다.
type MenuAttachment = {
  /** 원본 메뉴의 다섯 자리 번호다. */
  menuNo: string;
  /** 메뉴에서 조회할 안내자료의 양의 순번이다. */
  materialSeq: number;
  /** 안내자료 안에서 내려받을 파일의 양의 순번이다. */
  fileSeq: number;
  /** 해당 메뉴를 사용하는 원본 화면의 Menu-Info 헤더다. */
  menuInfo: string;
};

// 공개 파일 경로가 나라장터 첨부 디렉터리 안에 있는지 검증하는 형식이다.
const attachmentPath = /^\/data\/Attachfiles\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/[A-Za-z0-9_.-]+$/;
// 첨부 그룹 번호는 메타데이터에서 받은 UUID만 다운로드 요청에 사용한다.
const attachmentGroup = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * 나라장터 메뉴 안내자료의 최신 첨부 목록을 조회해 지정한 파일의 공개 다운로드 주소를 구성한다.
 * @param material 서버에서 승인한 메뉴, 안내자료 및 파일 식별 정보.
 * @param signal 브라우저 다운로드 요청이 중단된 경우 메타데이터 조회도 중단하는 신호.
 * @returns 검증된 파일의 기존 RAON 다운로드 주소. 파일이 없거나 다운로드할 수 없으면 null.
 * @throws 나라장터 통신, 점검, 업무 오류 또는 목록 응답 형식 오류가 발생한 경우.
 */
export async function resolveMenuAttachmentDownload(material: MenuAttachment, signal: AbortSignal) {
  // 잘못된 메뉴 번호나 순번은 나라장터에 요청하지 않는다.
  if (!/^\d{5}$/.test(material.menuNo) ||
      !Number.isSafeInteger(material.materialSeq) || material.materialSeq < 1 ||
      !Number.isSafeInteger(material.fileSeq) || material.fileSeq < 1) return null;

  // 공개 목록의 원본 화면 헤더를 추가하고 기존 API 제한 시간과 브라우저 취소 신호를 함께 적용한다.
  const result = await postG2b(
    "/fs/fsc/fscb/UntyAtchFile/selectUntyAtchFileList.do",
    "untyAtchFileListId",
    { dlUntyAtchFileM: { menuNo: material.menuNo, atetMatrSqno: material.materialSeq } },
    /** 공개 목록에 필요한 헤더를 추가하고 요청 중단 시 기존 응답 처리에 실패를 전달한다.
     * @param url 나라장터 메뉴 첨부 목록 API 주소.
     * @param init 공통 API 요청이 설정한 본문과 제한 시간.
     * @returns 나라장터 공개 첨부 목록의 HTTP 응답.
     * @throws 네트워크 오류나 취소가 발생한 경우.
     */
    (url, init) => {
      // 익명 공개 요청에 원본 사이트 참조와 사용자 표기를 전달한다.
      const headers = new Headers(init.headers);
      // 메뉴에 고정된 공고가 없으므로 나라장터 홈을 참조 주소로 사용한다.
      headers.set("Referer", url.origin + "/");
      // 로그인하지 않은 나라장터 요청임을 명시한다.
      headers.set("Usr-Id", "null");
      // 공통 제한 시간과 사용자 요청 취소 중 먼저 발생한 신호에 맞춰 조회를 중단한다.
      return fetch(url, { ...init, headers, signal: AbortSignal.any(init.signal ? [signal, init.signal] : [signal]) });
    },
    material.menuInfo,
  );

  // 업무 성공 응답에 목록이 있어야 파일을 확인할 수 있다.
  if (!Array.isArray(result.dlUntyAtchFileL)) throw new Error("메뉴 안내자료 첨부 목록이 올바르지 않습니다.");
  // 응답의 파일 순번은 숫자와 문자열 표현을 모두 허용한다.
  const matches = result.dlUntyAtchFileL.filter(
    /**
     * 안내자료 목록에서 호출부가 지정한 순번의 첨부만 선택한다.
     * @param file 나라장터 응답의 첨부 메타데이터 한 건.
     * @returns 지정한 순번과 같을 때 참.
     */
    (file) => String(file?.atchFileSqno) === String(material.fileSeq),
  );
  // 파일이 없거나 같은 순번이 여러 건이면 다운로드 주소를 제공하지 않는다.
  if (matches.length !== 1) return null;

  // 목록 응답에서 확인한 첨부 식별 정보만 파일 전송 요청에 사용한다.
  const { untyAtchFileNo: group, atchFilePathNm: path, orgnlAtchFileNm: filename, scrnIndtYn, dwnldPrmsYn } = matches[0];
  // 목록에서 명시적으로 숨기거나 다운로드를 금지한 파일과 형식이 잘못된 응답은 제외한다.
  if (scrnIndtYn === "N" || dwnldPrmsYn === "N" ||
      typeof group !== "string" || !attachmentGroup.test(group) ||
      typeof path !== "string" || !attachmentPath.test(path) || path.includes("..") ||
      typeof filename !== "string" || !filename.trim() || /[\x00-\x1f\x7f/\\]/.test(filename)) return null;

  // 나라장터 공개 첨부와 동일한 다운로드 필드와 URL 생성기를 사용한다.
  return g2bDownloadUrl({ kc: "c11", k01: "1", k05: "0", k26: path, k31: filename, k21: `${group},${material.fileSeq}` });
}

/**
 * 검증된 메뉴 안내자료의 다운로드 목적지를 기존 보호 링크에 전달한다.
 * @param request 브라우저의 다운로드 요청과 취소 신호.
 * @param material 진입점이 지정한 메뉴 안내자료 및 첨부 식별 정보.
 * @returns 대상 파일은 302, 파일 없음은 404, 나라장터 점검은 503, 기타 조회 실패는 502.
 */
export async function downloadMenuAttachment(request: Request, material: MenuAttachment): Promise<Response> {
  try {
    // 사용자가 다운로드를 실행한 시점에 원본 메타데이터를 조회한다.
    const url = await resolveMenuAttachmentDownload(material, request.signal);
    // 일반 링크와 기존 보호 링크 모두 같은 파일 목적지를 사용할 수 있게 리다이렉트를 반환한다.
    if (url) return new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } });
    // 원본에 자료가 없거나 다운로드할 수 없는 경우 화면에서 실패로 처리한다.
    return Response.json({ error: "다운로드할 메뉴 안내자료를 찾을 수 없습니다." }, { status: 404 });
  } catch (error) {
    // 점검 화면은 프로젝트 공통 오류로 변환하고 그 외 조회 실패도 재시도 가능한 응답으로 전달한다.
    return maintenanceResponse(error) ?? Response.json({ error: "나라장터 다운로드 정보를 가져오지 못했습니다." }, { status: 502 });
  }
}

import { g2bDownloadUrl } from "@/shared/api/g2b/g2b-download";
import { decodeHTMLStrict } from "entities";
import type { G2bRequest } from "@/features/collect-g2b/api/request";
import { readG2bResponse } from "@/shared/api/g2b/g2b-maintenance";
import { ATTACHMENT_METADATA_TIMEOUT_MS } from "@/shared/config/g2b-attachment-worker";
import {
  attachmentSources,
  publicAttachmentFiles,
} from "@/shared/model/g2b/g2b-attachments";

const origin = "https://www.g2b.go.kr";

/**
 * 공개 첨부의 메타데이터를 검증해 나라장터 다운로드 주소를 반환한다.
 * @param group 상세 응답의 통합첨부파일번호.
 * @param attachments 저장된 첨부 목록.
 * @param seq 첨부 그룹 내 파일 순번.
 * @param scope 첨부를 소유한 상세 자료 유형.
 * @param expectedPath 큐에 등록할 때 확인한 경로. 이후 경로가 바뀐 파일은 처리하지 않는다.
 * @param signal 첨부 작업 실행권이 상실되면 메타데이터 요청도 중단한다.
 * @param expectedKind 공사 규격서에서 저장된 행과 일치해야 하는 문서 종류.
 * @param request 자료실의 이전 조회와 동일한 익명 세션을 사용할 요청 함수.
 * @returns 다운로드 주소. 공개 파일이 아니거나 응답에서 파일을 확인할 수 없으면 null.
 * @throws 메타데이터 응답이 점검 화면이거나 요청 또는 응답 검증에 실패한 경우.
 */
export async function resolvePublicAttachmentDownload(
  group: string | undefined,
  attachments: Record<string, unknown> | undefined,
  seq: string,
  scope: "order-plan" | "prior-spec" | "notice-post" | "private-notice" | "base-amount-adjustment" | "construction-specification" | "mas-notice" | "mas-specification" | "final-rfp" | "bid-writing-program",
  expectedPath?: string,
  signal?: AbortSignal,
  expectedKind?: string,
  request?: G2bRequest,
): Promise<URL | null> {
  // 먼저 저장본에서 현재 그룹과 순번이 일치하는 공개 파일을 찾는다.
  const savedFiles = publicAttachmentFiles(group, attachments, scope);
  const savedFile = savedFiles.find(
    (file) => file.seq === seq && file.downloadable,
  );
  if (!group || !savedFile) return null;
  // 교부 요청은 같은 순번의 행이 여러 건이면 대상을 확정할 수 없다.
  if ((scope === "final-rfp" || scope === "bid-writing-program") && savedFiles.filter((file) => file.seq === seq).length !== 1) return null;
  // 자료실 프로그램은 기존 공지와 같은 첨부 출처를 사용한다.
  const bidWritingProgram = scope === "bid-writing-program";
  const source = attachmentSources[scope === "bid-writing-program" ? "notice-post" : scope];

  // 화면용 첨부 목록에는 경로가 생략되어 다운로드에 필요한 메타데이터를 따로 조회한다.
  const endpoint = `${origin}/fs/fsc/fscb/UntyAtchFile/selectUntyAtchFileList.do`;
  const requestMetadata = request ? request.bind(undefined, new URL(endpoint)) : fetch.bind(undefined, endpoint);
  const response = await requestMetadata(
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dlUntyAtchFileM: {
          ...source,
          untyAtchFileNo: group,
          bsnePath: source.bsnePath.toLowerCase(),
          bsneClsfCd: savedFile.businessCode,
          webPathUse: "N",
          viewMode: "view",
        },
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(ATTACHMENT_METADATA_TIMEOUT_MS), ...(signal ? [signal] : [])]),
    },
  );
  const body = await readG2bResponse(response);
  if (!response.ok) throw new Error("첨부 메타데이터를 가져오지 못했습니다.");
  const result = JSON.parse(body);
  if (
    String(result?.ErrorCode) !== "0" ||
    !Array.isArray(result.dlUntyAtchFileL)
  ) {
    throw new Error("첨부 메타데이터 응답이 올바르지 않습니다.");
  }
  const matches = result.dlUntyAtchFileL.filter(
    (file) =>
      file?.untyAtchFileNo === group && String(file.atchFileSqno) === seq,
  );
  if (matches.length !== 1) return null;

  const file = matches[0];
  const path = file.atchFilePathNm;
  // 자료실 파일명은 엔티티를 해석하고 다운로드 필드 구분 문자는 차단한다.
  const filename = bidWritingProgram ? decodeHTMLStrict(savedFile.filename) : savedFile.filename;
  if (
    (!bidWritingProgram && file.scrnIndtYn === "N") ||
    file.dwnldPrmsYn === "N" ||
    (bidWritingProgram && (file.dwnldPrmsYn !== "Y" || /[\x00-\x1f\x7f]/.test(filename))) ||
    // 현재 교부 메타데이터에서도 원본이 사용하는 공개 값과 다운로드 허용 값을 확인한다.
    (scope === "final-rfp" && ((file.scrnIndtYn !== "Y" && file.scrnIndtYn !== null) ||
      (file.dwnldPrmsYn !== "Y" && file.dwnldPrmsYn !== null))) ||
    // 공사 규격서의 공개 메타데이터는 다운로드 허용 값을 비워 둘 수 있다.
    // 종류 일치와 공개 표시 Y는 필수이며 위에서 명시적인 다운로드 금지를 차단한다.
    (scope === "construction-specification" && (file.atchFileKndCd !== expectedKind || file.scrnIndtYn !== "Y")) ||
    ((scope === "notice-post" || scope === "base-amount-adjustment") && (file.scrnIndtYn !== "Y" || file.dwnldPrmsYn !== "Y")) ||
    file.orgnlAtchFileNm !== savedFile.filename ||
    typeof path !== "string" ||
    (expectedPath !== undefined && path !== expectedPath) ||
    !/^\/data\/Attachfiles\/[A-Za-z0-9_./-]+$/.test(path) ||
    path.includes("..")
  ) {
    return null;
  }

  // 나라장터 공개 다운로드 핸들러의 k21에는 첨부 그룹과 순번을 함께 전달한다.
  const fields = {
    kc: "c11",
    k01: "1",
    k05: "0",
    k26: path,
    k31: filename,
    k21: `${group},${seq}`,
  };
  return g2bDownloadUrl(fields);
}

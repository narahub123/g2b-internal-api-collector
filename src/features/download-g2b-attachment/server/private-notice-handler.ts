import type { NoticeKey } from "@/entities/notice";
import { postG2b } from "@/features/collect-g2b/api/request";
import { createG2bSession } from "@/shared/api/g2b/g2b-session";
import { attachmentGroup, publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { noticePostRecord } from "@/entities/notice/model/notice-posts";
import { finalRfpAttachmentGroup, noticeAttachmentGroup, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import { getG2bRepository } from "@/server/g2b/repository";
import { maintenanceResponse } from "@/shared/api/g2b/g2b-maintenance";
import { resolvePublicAttachmentDownload } from "./public-attachment-download";
import { constructionSpecificationFiles } from "@/entities/notice/model/construction-specifications";

/**
 * 저장된 공고의 첨부 출처별로 공개 여부를 확인하고 나라장터 다운로드 주소로 이동한다.
 * @param request 첨부 출처와 교부 그룹 또는 기존 민간공고 미리보기 조건을 담은 요청.
 * @param context 공고번호, 차수와 첨부 순번을 포함하는 경로 정보.
 * @returns 공개 파일은 302, 순번 오류는 400, 파일 미확인은 404, 조회 실패는 502 또는 503.
 * @throws 공고 저장소 조회 실패는 라우트로 전달한다.
 */
export async function downloadNoticeAttachment(
  request: Request,
  { params }: { params: Promise<NoticeKey & { seq: string }> },
) {
  const { number, revision, seq } = await params;
  if (!/^[1-9]\d*$/.test(seq)) return new Response(null, { status: 400 });

  const notice = await getG2bRepository().find({ number, revision });
  // 저장된 공고에서만 종류별 첨부를 찾을 수 있다.
  if (!notice) return new Response(null, { status: 404 });
  try {
    // 공사 규격서는 기존 민간공고 첨부 요청과 출처를 구분한다.
    const query = new URL(request.url).searchParams;
    // 교부 첨부는 현재 교부 차수에 속하는 파일만 기존 보호 다운로드로 연결한다.
    if (query.get("source") === "final-rfp") {
      // 예전 상세 화면에서 같은 순번의 다른 파일을 내려받는 일을 막기 위해 그룹도 비교한다.
      const group = finalRfpAttachmentGroup(notice.payload);
      if (!group || group !== query.get("group")) return new Response(null, { status: 404 });
      // 저장된 목록과 현재 원본의 공개 메타데이터가 일치하는 파일만 다운로드 주소를 받는다.
      const url = await resolvePublicAttachmentDownload(group, notice.documents?.finalRfpAttachments,
        seq, "final-rfp", undefined, request.signal);
      // 보호 링크에 검증한 파일의 목적지를 전달하고, 파일이 없으면 404로 응답한다.
      return url
        ? new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } })
        : new Response(null, { status: 404 });
    }
    if (query.get("source") === "construction-specification") {
      // 공사 자료에 저장된 순번이 유일하고 원본 팝업 전용 물량내역서가 아닌 경우만 조회한다.
      const matches = constructionSpecificationFiles(notice.payload, notice.documents).filter((file) => file.seq === seq);
      const [file] = matches;
      if (matches.length !== 1 || !file || file.kind === "첨020213") return new Response(null, { status: 404 });
      // 목록에서 확인한 파일을 공용 조회 형식으로 넘긴다. 실제 공개 상태와 종류는 원본 메타데이터로 재검증한다.
      const url = await resolvePublicAttachmentDownload(file.group, { dlUntyAtchFileL: [{
        ...file.row, untyAtchFileNo: file.group, scrnIndtYn: "Y",
      }] }, seq, "construction-specification", undefined, undefined, file.kind);
      // 현재 나라장터에서 다운로드를 허용한 파일만 리디렉션한다.
      return url
        ? new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } })
        : new Response(null, { status: 404 });
    }
    // MAS 파일은 저장한 두 첨부 그룹 중 요청한 출처를 확인해 조회한다.
    const masSource = query.get("source");
    if (masSource === "mas-notice" || masSource === "mas-specification") {
      // MAS 전용으로 수집된 공고만 이 첨부 출처를 사용할 수 있다.
      if (!notice.documents?.mas) return new Response(null, { status: 404 });
      // 각 출처에 실제로 저장한 첨부 그룹과 목록을 사용한다.
      const specification = masSource === "mas-specification";
      // 편의용 공통 맵에서도 원본 규격 그룹 번호를 읽을 수 있다.
      const detail = noticePostRecord(notice.payload.dmItemMap);
      // 다른 그룹에서 같은 순번을 가진 파일을 선택하지 않도록 그룹을 구분한다.
      const group = attachmentGroup(specification ? detail.pbancSpecUntyAtchFileNo : detail.itemPbancUntyAtchFileNo);
      // 기존 공개 첨부 검증을 거쳐 현재 다운로드할 수 있는 주소를 확인한다.
      const url = await resolvePublicAttachmentDownload(group,
        specification ? notice.documents.masSpecifications : notice.documents.attachments, seq, masSource);
      // 공개 파일만 나라장터로 이동하고 검증되지 않은 경우 파일 없음으로 응답한다.
      return url
        ? new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } })
        : new Response(null, { status: 404 });
    }
    // 기존 첨부 흐름은 민간공고 데이터만 사용한다.
    if (!privateNoticeResult(notice.payload)) return new Response(null, { status: 404 });
    const post = query.get("post");
    if (post !== null && !/^\d+$/.test(post)) return new Response(null, { status: 400 });
    const entry = post === null ? undefined : notice.privatePosts?.details[Number(post)];
    if (post !== null && !entry) return new Response(null, { status: 404 });
    const scope = entry ? "notice-post" : "private-notice";
    const group = entry ? attachmentGroup(noticePostRecord(noticePostRecord(entry.raw.result).noceMap).untyAtchFileNo) :
      noticeAttachmentGroup(notice.payload);
    const attachments = entry ? entry.attachments : notice.documents?.attachments;
    let url: URL | null;
    if (query.get("preview") === "1") {
      if (!group || !publicAttachmentFiles(group, attachments, scope).some((file) => file.seq === seq))
        return new Response(null, { status: 404 });
      const session = await createG2bSession();
      const response = await postG2b("/fs/fsc/fsca/atchFileDocViewer.do", "smbDownAtflGrpDetlM", {
        dlDownAtflGrpDetlM: { untyAtchFileNo: group, atchFileSqno: seq },
      }, session);
      const target = response.result?.viewUrlPath;
      url = typeof target === "string" && target ? new URL(target, "https://www.g2b.go.kr") : null;
      if (url?.origin !== "https://www.g2b.go.kr") url = null;
    } else {
      url = await resolvePublicAttachmentDownload(group, attachments, seq, scope);
    }
    return url
      ? new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store" } })
      : new Response(null, { status: 404 });
  } catch (error) {
    return maintenanceResponse(error) ?? new Response(null, { status: 502 });
  }
}

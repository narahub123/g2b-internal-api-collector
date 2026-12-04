import { createHash } from "node:crypto";
import { attachmentNameParts, findAttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { getNoticeAttachmentFiles, getPublicProposalRows } from "@/entities/notice/model/notice-display";
import { etcNoticeDetail, noticeAttachmentGroup, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import { noticePostRecord as record } from "@/entities/notice/model/notice-posts";
import { baseAmountAdjustmentFile } from "@/entities/notice/model/base-amount";
import { orderPlanAttachmentGroup } from "@/entities/order-plan/model/order-plan";
import { attachmentGroup, publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { getG2bRepository } from "@/server/g2b/repository";
import type { AttachmentJobFile, AttachmentOwner } from "@/server/g2b/repository/attachment-queue";
import type { AttachmentRegistrationCandidate } from "@/server/g2b/repository/attachment-auto-registration";
import { resolvePublicAttachmentDownload } from "./public-attachment-download";
import { resolveProposalDownload } from "./proposal-download";

type Scope = Parameters<typeof resolvePublicAttachmentDownload>[3];
/** 기존 큐 식별 정보에 자동 등록 분류와 다운로드 해석을 더한 후보 첨부다. */
type ListedFile = AttachmentJobFile & {
  /** 자동 등록에서만 사용하는 원본 문서 코드다. */
  documentKind?: string;
  /** 워커가 파일을 선점한 뒤 다운로드 주소를 확인한다. */
  resolve: (signal: AbortSignal) => Promise<URL | null>;
};

/** 같은 수집 건에서 확장자만 다른 비 PDF에 대응하는 모든 PDF를 찾는다. */
export function preferredPdfFiles<T extends { filename: string }>(file: T, files: readonly T[]) {
  const { stem, extension } = attachmentNameParts(file.filename);
  if (extension === "pdf") return [];
  const normalizedStem = stem.normalize("NFC");
  return files.filter((candidate) => {
    const parts = attachmentNameParts(candidate.filename);
    return parts.extension === "pdf" && parts.stem.normalize("NFC") === normalizedStem;
  });
}

/** 원본 조회와 후보 구성을 분리하기 위해 업무별 저장 원본의 타입을 가져온다. */
type AttachmentRepository = ReturnType<typeof getG2bRepository>;
/** 업무와 해당 업무의 원본 객체를 짝지어 다른 종류의 원본 전달을 막는다. */
type AttachmentSource =
  | { section: "order-plans"; record: NonNullable<Awaited<ReturnType<AttachmentRepository["findOrderPlan"]>>> }
  | { section: "prior-specs"; record: NonNullable<Awaited<ReturnType<AttachmentRepository["findPriorSpec"]>>> }
  | { section: "notices"; record: NonNullable<Awaited<ReturnType<AttachmentRepository["find"]>>> };

/**
 * 원본을 읽은 뒤 출처별 다운로드 규칙과 큐 식별자를 적용한다.
 * @param owner 조회할 업무와 번호, 차수.
 * @param repository 원본 조회에 사용할 저장소.
 * @returns 다운로드 가능한 후보 목록. 원본이 없으면 빈 목록.
 * @throws 원본 조회에 실패하면 저장소 오류를 전달한다.
 */
export async function listAttachmentJobs(owner: AttachmentOwner, repository = getG2bRepository()) {
  // 발주계획 원본을 번호로 조회하고 메모리에서 후보를 구성한다.
  if (owner.section === "order-plans") {
    const record = await repository.findOrderPlan(owner.number);
    return record ? buildAttachmentJobs({ section: owner.section, record }, owner) : [];
  }
  // 사전규격 원본을 번호로 조회하고 메모리에서 후보를 구성한다.
  if (owner.section === "prior-specs") {
    const record = await repository.findPriorSpec(owner.number);
    return record ? buildAttachmentJobs({ section: owner.section, record }, owner) : [];
  }
  // 공고는 차수를 포함해 원본을 조회한다.
  const record = await repository.find(owner);
  // 원본이 존재하는 경우에만 첨부 목록을 구성한다.
  return record ? buildAttachmentJobs({ section: owner.section, record }, owner) : [];
}

/**
 * 수집이 확보한 원본에서 자동 등록 설정을 적용하기 전의 후보를 만든다.
 * @param source 첨부 목록을 확보한 업무별 원본.
 * @returns 문서 종류와 지원 추출기가 있고 PDF 우선 규칙을 충족한 후보.
 */
export function buildAttachmentRegistrationCandidates(source: AttachmentSource): AttachmentRegistrationCandidate[] {
  // 발주계획은 실제 저장 번호를 쓰며 공고만 차수를 포함한다.
  const owner: AttachmentOwner = { section: source.section, number: source.record.number,
    revision: source.section === "notices" ? source.record.revision : "" };
  // PDF 우선 판별에는 분류를 적용하기 전의 첨부 전체가 필요하다.
  const files = buildAttachmentJobs(source, owner);
  // 다운로드 처리 함수와 문서 분류는 작업 파일 데이터에서 제외한다.
  return files.flatMap(({ documentKind, resolve, ...file }) => {
    // 지원하지 않는 파일은 설정을 읽기 전에 제외한다.
    const extractor = findAttachmentExtractor(file.filename);
    // 같은 이름의 PDF 대체 후보까지 반영해 등록에 필요한 정보만 반환한다.
    return documentKind && extractor && !preferredPdfFiles(file, files).length
      ? [{ documentKind, format: extractor.format, file }] : [];
  });
}

/**
 * 업무별 원본에서 다운로드 가능한 후보와 파일 ID를 구성한다.
 * @param source 이미 조회한 업무별 원본과 업무 구분.
 * @param owner 파일 식별과 후속 다운로드에 사용할 원본 키.
 * @returns 원본의 출처별 규칙으로 구성한 첨부 후보 목록.
 */
function buildAttachmentJobs(source: AttachmentSource, owner: AttachmentOwner) {
  const files = new Map<string, ListedFile>();
  /**
   * 원본 메타데이터에서 작업 식별 정보와 자동 등록용 분류를 읽어 후보를 추가한다.
   * @param source 기존 첨부 출처 식별자.
   * @param group 원본 첨부 그룹 번호.
   * @param seq 그룹 안의 파일 순번.
   * @param filename 원본 파일명.
   * @param raw 분류와 크기 등을 제공하는 원본 행.
   * @param resolve 선점 이후 다운로드 주소를 해석하는 함수.
   */
  function add(source: string, group: string, seq: string, filename: string, raw: Record<string, unknown>,
    resolve: ListedFile["resolve"]) {
    const path = typeof raw.atchFilePathNm === "string" ? raw.atchFilePathNm : undefined;
    const length = raw.fileSz == null || raw.fileSz === "" ? undefined : Number(raw.fileSz);
    const bytes = length !== undefined && Number.isSafeInteger(length) && length >= 0 ? length : undefined;
    const id = createHash("sha256").update(JSON.stringify([owner.section, owner.number, owner.revision,
      source, group, seq, path ?? null])).digest("hex");
    // 제안요청 목록과 공통 첨부 목록은 원본 문서 코드 필드가 다르다.
    const documentKind = source === "proposal" ? raw.rfpAtchFileKndCd : raw.atchFileKndCd;
    // 분류는 후보에만 추가하고 기존 첨부 식별 정보를 유지한다.
    files.set(id, { id, owner, source, group, seq, filename, path, bytes, resolve,
      documentKind: typeof documentKind === "string" ? documentKind : undefined });
  }
  function append(source: string, group: string | undefined, response: Record<string, unknown> | undefined,
    scope: Scope, onlySeq?: string) {
    if (!group) return;
    const rows = response?.dlUntyAtchFileL;
    if (!Array.isArray(rows)) return;
    for (const file of publicAttachmentFiles(group, response, scope)) {
      if (!file.downloadable || (onlySeq && onlySeq !== file.seq)) continue;
      const matches = rows.filter((row) => row?.untyAtchFileNo === group && String(row.atchFileSqno) === file.seq);
      if (matches.length !== 1) continue;
      const row = record(matches[0]);
      add(source, group, file.seq, file.filename, row, (signal) => resolvePublicAttachmentDownload(
        group, response, file.seq, scope, typeof row.atchFilePathNm === "string" ? row.atchFilePathNm : undefined, signal));
    }
  }

  // 발주계획은 공통 첨부 그룹에서 파일을 추가한다.
  if (source.section === "order-plans") {
    const plan = source.record;
    append("order-plan", orderPlanAttachmentGroup(plan), plan.attachments, "order-plan");
  } else if (source.section === "prior-specs") {
    // 사전규격 원본의 그룹 번호로 첨부 목록을 구성한다.
    const spec = source.record;
    append("prior-spec", attachmentGroup(spec.payload.dlBfSpecM.untyAtchFileNo), spec.attachments, "prior-spec");
  } else {
    // 공고는 본문과 부가 자료의 모든 첨부 출처를 합친다.
    const notice = source.record;
    const group = noticeAttachmentGroup(notice.payload);
    const attachments = notice.documents?.attachments;
    const rows = attachments?.dlUntyAtchFileL;
    if (privateNoticeResult(notice.payload)) {
      append("notice", group, attachments, "private-notice");
    } else {
      for (const file of getNoticeAttachmentFiles(notice.payload, notice.documents)) {
        if (!file.href || !Array.isArray(rows)) continue;
        const matches = rows.filter((row) => String(row?.atchFileSqno) === file.seq);
        if (matches.length !== 1) continue;
        const row = record(matches[0]);
        const fileGroup = attachmentGroup(row.untyAtchFileNo) ?? group;
        if (fileGroup) add(etcNoticeDetail(notice.payload) ? "etc-notice" : "notice", fileGroup,
          file.seq, file.filename, row, async () => new URL(file.href!));
      }
    }
    for (const [source, posts] of [["notice-post", notice.posts], ["base-amount-post", notice.baseAmount?.posts]] as const) {
      for (const post of posts?.entries ?? []) {
        append(JSON.stringify([source, post.bbsNo, post.pstNo]),
          attachmentGroup(record(post.detail?.dlPstM).untyAtchFileNo), post.attachments, "notice-post");
      }
    }
    for (const [index, entry] of (notice.privatePosts?.details ?? []).entries()) {
      if (!entry) continue;
      const detail = record(record(entry.raw.result).noceMap);
      const postList = record(notice.privatePosts?.list.result).noceList;
      const post = record(Array.isArray(postList) ? postList[index] : undefined);
      append(JSON.stringify(["private-post", post.bbsNo ?? index, post.pstNo]),
        attachmentGroup(detail.untyAtchFileNo), entry.attachments, "notice-post");
    }
    const adjustment = notice.baseAmount?.adjustment;
    const target = notice.baseAmount?.detail && baseAmountAdjustmentFile(notice.baseAmount.detail);
    if (target && adjustment?.group === target.group && adjustment.seq === target.seq) {
      append("base-amount-adjustment", target.group, adjustment.response, "base-amount-adjustment", target.seq);
    }
    const proposals = notice.documents?.proposal?.dlUntyAtchFileL;
    for (const row of getPublicProposalRows(notice.payload, notice.documents)) {
      const fileGroup = attachmentGroup(row.fileNo);
      if (!fileGroup || !row.seq || !/^[1-9]\d*$/.test(row.seq) || typeof row.orgnlAtchFileNm !== "string") continue;
      const { seq, orgnlAtchFileNm: filename } = row;
      const raw = Array.isArray(proposals) ? proposals.find((item) => item?.rfpUntyAtchFileNo === fileGroup &&
        String(item.rfpAtchFileSqno) === seq) : undefined;
      if (raw?.dwnldPrmsYn === "N") continue;
      add("proposal", fileGroup, seq, filename, record(raw), (signal) => resolveProposalDownload(fileGroup, seq, filename,
        typeof raw?.atchFilePathNm === "string" ? raw.atchFilePathNm : undefined, signal));
    }
  }
  return [...files.values()];
}

import { createHash } from "node:crypto";
import { attachmentNameParts, findAttachmentExtractor, htmlAttachment, isHtmlAttachment } from "@/shared/model/g2b/attachment-extraction";
import { chooseNoticePair, noticePairs } from "@/shared/model/g2b/notice-attachment-preference";
import type { AttachmentExtractionSettingsValue } from "@/shared/model/g2b/attachment-extraction-settings";
import { getNoticeAttachmentFiles, getPublicProposalRows } from "@/entities/notice/model/notice-display";
import { etcNoticeDetail, noticeAttachmentGroup, privateNoticeResult } from "@/entities/notice/model/notice-detail";
import { noticePostRecord as record } from "@/entities/notice/model/notice-posts";
import { baseAmountAdjustmentFile } from "@/entities/notice/model/base-amount";
import { orderPlanAttachmentGroup } from "@/entities/order-plan/model/order-plan";
import { attachmentGroup, publicAttachmentFiles } from "@/shared/model/g2b/g2b-attachments";
import { getG2bRepository } from "@/server/g2b/repository";
import type { AttachmentDownload, AttachmentJobFile, AttachmentOwner } from "@/server/g2b/repository/attachment-queue";
import type { AttachmentRegistrationCandidate } from "@/server/g2b/repository/attachment-auto-registration";
import { resolvePublicAttachmentDownload } from "./public-attachment-download";
import { resolveProposalDownload } from "./proposal-download";

// 공고 교부 파일과 입찰서 작성 프로그램은 추출 작업 후보에서 제외한다.
type Scope = Exclude<Parameters<typeof resolvePublicAttachmentDownload>[3], "final-rfp" | "bid-writing-program">;
/** 기존 큐 식별 정보에 자동 등록 분류와 다운로드 해석을 더한 후보 첨부다. */
export type ListedFile = AttachmentJobFile & {
  /** 자동 등록에서만 사용하는 원본 문서 코드다. */
  documentKind?: string;
  /** 워커가 파일을 선점한 뒤 다운로드 주소를 확인한다. */
  resolve: (signal: AbortSignal) => Promise<URL | null>;
};

/**
 * 큐에 저장된 공개 정보로 기존 출처별 다운로드 주소 확인을 실행한다.
 * @param file 파일 식별 정보와 다운로드 확인에 필요한 메타데이터.
 * @param signal 작업이 취소되면 메타데이터 요청을 중단하는 신호.
 * @returns 확인한 다운로드 주소 또는 다운로드 정보가 없으면 null.
 * @throws 메타데이터 요청이나 URL 해석 중 오류가 발생한 경우.
 */
export async function resolveAttachmentJobDownload(file: AttachmentJobFile, signal: AbortSignal) {
  // 같은 파일 ID에 사용한 그룹과 경로를 기존 다운로드 해석기에 전달한다.
  const { download, group, seq, filename, path } = file;
  if (download?.kind === "direct") return new URL(download.href);
  if (download?.kind === "proposal") return resolveProposalDownload(group, seq, filename, path, signal);
  if (download?.kind === "public") {
    return resolvePublicAttachmentDownload(group, { dlUntyAtchFileL: [download.row] }, seq, download.scope, path, signal);
  }
  return null;
}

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

/**
 * 관리자 요청과 상태 화면에 같은 파일 선택을 제공한다.
 * @param files 현재 공고나 업무의 다운로드 가능한 전체 첨부.
 * @param readPolicy 비교 대상이 있을 때만 공고서 선택 정책과 HTML 보관 여부를 읽는 함수.
 * @returns 파일별 대체 대상, 적용 정책과 양쪽 모두 추출 불가 여부.
 * @throws 정책 조회가 실패하면 호출자에게 전달한다.
 */
export async function attachmentSelections(files: readonly ListedFile[],
  readPolicy: () => Promise<Pick<AttachmentExtractionSettingsValue, "noticeFilePreference" | "fileFormats">>) {
  // 쌍이 있을 때만 같은 스냅샷으로 표시 정책과 HTML 보관 여부를 확인한다.
  const pairs = noticePairs(files);
  const policy = pairs.size ? await readPolicy() : undefined;
  // 기존 문서의 수동 추출 정책은 유지하고 HTML만 설정에서 선택했을 때 보관 대상으로 삼는다.
  const preference = policy?.noticeFilePreference;
  const storeHtml = policy?.fileFormats.includes(htmlAttachment.format) ?? false;
  return files.map((file) => {
    const pair = pairs.get(file.id);
    if (!pair || !preference) {
      return { file, alternatives: preferredPdfFiles(file, files), preference: undefined, pairUnavailable: false };
    }
    // 지원 형식과 다운로드 상한을 통과한 후보를 우선한다.
    const originalAvailable = canExtract(pair.original, storeHtml);
    const pdfAvailable = canExtract(pair.pdf, storeHtml);
    // 두 파일 모두 제한을 통과하지 못하면 어느 쪽도 대체 파일로 삼지 않는다.
    if (!originalAvailable && !pdfAvailable) return { file, alternatives: [], preference, pairUnavailable: true };
    const selected = !originalAvailable ? pair.pdf : !pdfAvailable ? pair.original : chooseNoticePair(pair, preference);
    return { file, alternatives: selected.id === file.id ? [] : [selected], preference, pairUnavailable: false };
  });
}

/**
 * 공개 목록의 형식과 확인된 파일 크기로 원본 보관 또는 문서 추출 가능 여부를 판정한다.
 * @param file 카탈로그가 제공한 파일명과 선택적인 크기.
 * @param storeHtml 관리자가 HTML 형식을 선택했는지 나타낸다.
 * @returns 형식과 크기 조건을 통과하면 참.
 */
function canExtract(file: ListedFile, storeHtml: boolean) {
  // 선택한 HTML과 기존 추출기의 파일 크기 제한을 공통 조건으로 비교한다.
  const extractor = storeHtml && isHtmlAttachment(file.filename) ? htmlAttachment : findAttachmentExtractor(file.filename);
  return !!extractor && (file.bytes === undefined || file.bytes <= extractor.maxBytes);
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
    return record ? listedOriginalFiles({ section: owner.section, record }, owner) : [];
  }
  // 사전규격 원본을 번호로 조회하고 메모리에서 후보를 구성한다.
  if (owner.section === "prior-specs") {
    const record = await repository.findPriorSpec(owner.number);
    return record ? listedOriginalFiles({ section: owner.section, record }, owner) : [];
  }
  // 공고는 차수를 포함해 원본을 조회한다.
  const record = await repository.find(owner);
  // 원본이 존재하는 경우에만 첨부 목록을 구성한다.
  return record ? listedOriginalFiles({ section: owner.section, record }, owner) : [];
}

/**
 * 저장된 원본을 조회하는 기존 호출에 파일과 주소 해석 함수만 전달한다.
 * @param source 저장된 수집 원본.
 * @param owner 업무별 원본 식별자.
 * @returns 수동 등록과 기존 워커가 사용하던 파일 목록.
 */
function listedOriginalFiles(source: AttachmentSource, owner: AttachmentOwner) {
  // 조기 등록 메타데이터가 수동 등록이나 기존 큐에 추가되지 않도록 한다.
  return buildAttachmentJobs(source, owner).map(({ download, ...file }) => file);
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
  return selectAttachmentRegistrationCandidates(files);
}

/**
 * 공고의 이미 확보된 원본 일부에 최종 저장본과 동일한 후보 구성 규칙을 적용한다.
 * @param notice 첨부 조회가 완료된 출처를 담은 공고 원본 일부.
 * @returns 공개 다운로드 후보. PDF 비교에 필요한 분류 없는 파일도 포함한다.
 */
export function listNoticeAttachmentCandidates(notice: NoticeAttachmentSource) {
  // 완성된 공고 원본과 같은 업무·번호·차수로 파일 ID를 생성한다.
  return buildAttachmentJobs({ section: "notices", record: notice }, { section: "notices", number: notice.number, revision: notice.revision });
}

/** 첨부 후보 생성이 참조하는 공고 원본 필드다. */
type NoticeAttachmentSource = Extract<AttachmentSource, { section: "notices" }>["record"];

/**
 * 공개 후보에 추출 가능 여부와 PDF 우선 규칙을 적용한다.
 * @param files 판별할 첨부 파일과 같은 공고의 PDF 비교 대상.
 * @param early 조기 등록이면 공고 저장 전 다운로드에 필요한 정보를 포함한다.
 * @returns 자동 등록 설정에 넘길 파일 목록.
 */
export function selectAttachmentRegistrationCandidates(files: readonly ListedFile[], early = false): AttachmentRegistrationCandidate[] {
  // 공고서 쌍은 설정을 읽은 등록 단계가 판단할 수 있도록 두 후보를 보존한다.
  const pairs = noticePairs(files);
  // 조기 등록만 원본 저장 전 확인 정보를 보존한다.
  return files.flatMap(({ documentKind, resolve, download, ...file }) => {
    // 지원하지 않는 파일은 설정을 읽기 전에 제외한다.
    const extractor = isHtmlAttachment(file.filename) ? htmlAttachment : findAttachmentExtractor(file.filename);
    const pair = pairs.get(file.id);
    // 정책 대상만 기존 PDF 우선 판정을 보류하고 나머지는 이전 조건을 따른다.
    return documentKind && extractor && (pair ? file.bytes === undefined || file.bytes <= extractor.maxBytes
      : !preferredPdfFiles(file, files).length)
      ? [{ documentKind, format: extractor.format, file: early ? { ...file, download } : file,
        ...(pair ? { noticePairId: pair.original.id } : {}) }] : [];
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
   * @param download 선점 이후 다운로드 주소를 해석하기 위한 공개 정보.
   */
  function add(source: string, group: string, seq: string, filename: string, raw: Record<string, unknown>,
    download: AttachmentDownload) {
    const path = typeof raw.atchFilePathNm === "string" ? raw.atchFilePathNm : undefined;
    const length = raw.fileSz == null || raw.fileSz === "" ? undefined : Number(raw.fileSz);
    const bytes = length !== undefined && Number.isSafeInteger(length) && length >= 0 ? length : undefined;
    const id = createHash("sha256").update(JSON.stringify([owner.section, owner.number, owner.revision,
      source, group, seq, path ?? null])).digest("hex");
    // 제안요청 목록과 공통 첨부 목록은 원본 문서 코드 필드가 다르다.
    const documentKind = source === "proposal" ? raw.rfpAtchFileKndCd : raw.atchFileKndCd;
    // 분류는 후보에만 추가하고 기존 첨부 식별 정보를 유지한다.
    const job = { id, owner, source, group, seq, filename, path, bytes, download };
    /** @param signal 취소될 수 있는 다운로드 메타데이터 요청 신호. */
    const resolve = (signal: AbortSignal) => resolveAttachmentJobDownload(job, signal);
    files.set(id, { ...job, resolve,
      documentKind: typeof documentKind === "string" ? documentKind : undefined });
  }
  /**
   * 공개 목록의 표시·다운로드 조건을 충족한 파일만 해당 출처 후보에 추가한다.
   * @param source 파일 ID에 포함할 원본 출처.
   * @param group 예상 첨부 그룹 번호.
   * @param response 나라장터에서 확보한 원본 목록.
   * @param scope 공개 여부와 메타데이터 요청 규칙에 적용할 업무 유형.
   * @param onlySeq 한 파일만 포함하는 출처에서 확인할 순번.
   */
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
      // 기존 공개 파일 확인에 필요한 단일 행만 사용하고 목록 전체는 큐에 복제하지 않는다.
      add(source, group, file.seq, file.filename, row, { kind: "public", scope, row: {
        untyAtchFileNo: row.untyAtchFileNo, atchFileSqno: row.atchFileSqno, orgnlAtchFileNm: row.orgnlAtchFileNm,
        scrnIndtYn: row.scrnIndtYn, dwnldPrmsYn: row.dwnldPrmsYn, bsneClsfCd: row.bsneClsfCd,
      } });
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
    // MAS 두 그룹은 같은 순번을 사용해도 각각의 출처로 공개 첨부를 등록한다.
    if (notice.documents?.mas) {
      // 규격 첨부 그룹은 품목공고와 다른 원본 번호로 관리한다.
      const detail = record(notice.payload.dmItemMap);
      // 품목공고는 기존 등록 식별자를 유지하고 규격은 별도 출처로 등록한다.
      append("notice", group, attachments, "mas-notice");
      append("mas-specification", attachmentGroup(detail.pbancSpecUntyAtchFileNo),
        notice.documents.masSpecifications, "mas-specification");
    } else if (privateNoticeResult(notice.payload)) {
      append("notice", group, attachments, "private-notice");
    } else {
      for (const file of getNoticeAttachmentFiles(notice.payload, notice.documents)) {
        if (!file.href || !Array.isArray(rows)) continue;
        const matches = rows.filter((row) => String(row?.atchFileSqno) === file.seq);
        if (matches.length !== 1) continue;
        const row = record(matches[0]);
        const fileGroup = attachmentGroup(row.untyAtchFileNo) ?? group;
        if (fileGroup) add(etcNoticeDetail(notice.payload) ? "etc-notice" : "notice", fileGroup,
          file.seq, file.filename, row, { kind: "direct", href: file.href });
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
      add("proposal", fileGroup, seq, filename, record(raw), { kind: "proposal" });
    }
  }
  return [...files.values()];
}

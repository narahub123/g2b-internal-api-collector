import { attachmentNameParts } from "./attachment-extraction";
import type { NoticeFilePreference } from "./attachment-extraction-settings";

/** 공고서 쌍을 판별하는 데 필요한 공개 첨부 정보다. */
type NoticeFile = {
  /** 기존 큐에서 사용하는 파일 식별자다. */
  id: string;
  /** 공고 단위로 동일 이름을 비교한다. */
  owner: { section: string; number: string; revision: string };
  /** 공고 본문과 게시물 등 첨부 출처를 구분한다. */
  source: string;
  /** 확장자와 원본 이름을 함께 담는다. */
  filename: string;
  /** 나라장터의 공고서 또는 변환본 분류다. */
  documentKind?: string;
  /** 첨부 목록에 있는 원본 바이트 수다. */
  bytes?: number;
};

/** 두 역할이 각각 하나씩 확인된 공고서 쌍이다. */
type NoticePair<T> = {
  /** 비 PDF 공고서 원본이다. */
  original: T;
  /** 나라장터에서 제공한 PDF 변환본이다. */
  pdf: T;
};

/**
 * 같은 공고 본문의 이름과 문서 구분으로만 일대일 쌍을 구성한다.
 * @param files 다운로드 가능한 첨부 목록.
 * @returns 두 파일 ID 각각에서 조회 가능한 쌍.
 */
export function noticePairs<T extends NoticeFile>(files: readonly T[]) {
  // 서로 다른 공고나 차수의 동명 문서는 비교하지 않는다.
  const groups = new Map<string, { original: T[]; pdf: T[] }>();
  for (const file of files) {
    // 본문 공고서가 아닌 첨부에는 새 정책을 적용하지 않는다.
    if (file.owner.section !== "notices" || !["notice", "etc-notice"].includes(file.source)) continue;
    const { stem, extension } = attachmentNameParts(file.filename);
    const role = file.documentKind === "첨020297" && extension !== "pdf" ? "original"
      : file.documentKind === "첨020417" && extension === "pdf" ? "pdf" : undefined;
    if (!role) continue;
    // 원본 파일명은 보존하고 비교 키의 유니코드 표기만 통일한다.
    const key = JSON.stringify([file.owner.number, file.owner.revision, stem.normalize("NFC")]);
    const group = groups.get(key) ?? { original: [], pdf: [] };
    group[role].push(file);
    groups.set(key, group);
  }
  // 둘 중 한쪽이 여러 개면 기존 선택 규칙을 적용할 수 있도록 쌍에서 제외한다.
  const result = new Map<string, NoticePair<T>>();
  for (const { original, pdf } of groups.values()) {
    if (original.length !== 1 || pdf.length !== 1) continue;
    const pair = { original: original[0], pdf: pdf[0] };
    result.set(pair.original.id, pair);
    result.set(pair.pdf.id, pair);
  }
  return result;
}

/**
 * 둘 다 추출 가능한 공고서 쌍에서 우선 파일을 선택한다.
 * @param pair 원본과 변환본의 일대일 쌍.
 * @param preference 관리자 설정에 지정된 우선순위.
 * @returns 선택된 원본 또는 PDF 변환본.
 */
export function chooseNoticePair<T extends { bytes?: number }>(pair: NoticePair<T>, preference: NoticeFilePreference): T {
  // 작은 파일 우선은 유효한 크기를 서로 비교할 수 있을 때만 원본을 선택한다.
  const { original, pdf } = pair;
  const originalBytes = original.bytes;
  const pdfBytes = pdf.bytes;
  if (preference === "original" || (preference === "smallest" &&
    originalBytes !== undefined && pdfBytes !== undefined &&
    Number.isSafeInteger(originalBytes) && Number.isSafeInteger(pdfBytes) &&
    originalBytes > 0 && pdfBytes > 0 && originalBytes < pdfBytes)) return original;
  // PDF 우선과 크기 비교의 동률·누락은 변환본을 선택한다.
  return pdf;
}

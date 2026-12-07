import type { AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { readAttachmentExtractionSettings } from "./attachment-extraction-settings";
import type { AttachmentExtractionSettingsValue } from "@/shared/model/g2b/attachment-extraction-settings";
import { chooseNoticePair } from "@/shared/model/g2b/notice-attachment-preference";
import type { AttachmentJobFile } from "./attachment-queue";
import { NoticeWorkerLeaseLostError, noticeWorkerLeaseForUpdateSql, type G2bDatabase } from "./database";

/** 자동 등록 설정에 대조할 문서 종류와 기존 파일 작업 정보를 묶는다. */
export type AttachmentRegistrationCandidate = {
  /** 관리자가 선택하는 나라장터 문서 종류 코드다. */
  documentKind: string;
  /** 확장자에서 확인한 지원 추출기의 형식이다. */
  format: AttachmentExtractor["format"];
  /** 원본을 다시 읽고 다운로드하는 데 필요한 파일 식별 정보다. */
  file: AttachmentJobFile;
  /** 공고서 쌍의 두 후보에 공유되는 원본 파일 ID다. */
  noticePairId?: string;
};

/**
 * 같은 설정에서 필터링과 공고서 쌍의 선택을 순서대로 적용한다.
 * @param candidates 등록 전에 보존한 공개 후보.
 * @param settings 이번 등록에 적용할 설정 스냅샷.
 * @returns 설정을 충족하고 정책 선택을 마친 후보.
 */
export function selectAutomaticAttachmentCandidates(candidates: readonly AttachmentRegistrationCandidate[],
  settings: AttachmentExtractionSettingsValue) {
  // 자동 등록을 끄면 같은 스냅샷을 사용하는 완료 등록에서도 추가하지 않는다.
  if (!settings.enabled) return [];
  const eligible = candidates.filter(({ documentKind, format }) =>
    settings.documentKinds.includes(documentKind) && settings.fileFormats.includes(format));
  const paired = new Map<string, AttachmentRegistrationCandidate>();
  const selected: AttachmentRegistrationCandidate[] = [];
  for (const candidate of eligible) {
    // 범위 밖 후보는 카탈로그에서 확정한 기존 처리 규칙을 따른다.
    const key = candidate.noticePairId;
    if (!key) {
      selected.push(candidate);
      continue;
    }
    const current = paired.get(key);
    // 한쪽만 허용되면 남은 파일을, 양쪽이 허용되면 해당 정책의 파일을 선택한다.
    if (!current) paired.set(key, candidate);
    else if (current.format !== candidate.format) {
      const [original, pdf] = current.format === "pdf" ? [candidate, current] : [current, candidate];
      const file = chooseNoticePair({ original: original.file, pdf: pdf.file }, settings.noticeFilePreference);
      paired.set(key, file === original.file ? original : pdf);
    }
  }
  for (const candidate of paired.values()) {
    // 선택 근거를 큐에 남겨 오래된 카탈로그 방식으로 읽어도 다시 PDF를 강제하지 않는다.
    selected.push({ ...candidate, file: { ...candidate.file, noticePreferenceResolved: true } });
  }
  return selected;
}

/**
 * 이번 등록에 적용할 자동 추출 설정을 읽고 중복 없는 파일 목록을 구성한다.
 * @param db 자동 추출 설정을 읽을 공용 DB 연결.
 * @param candidates 다운로드 가능 여부와 PDF 우선 규칙을 통과한 후보.
 * @returns 이번 설정을 충족하는 파일 목록.
 * @throws 자동 추출 설정 조회 또는 검증에 실패한 경우.
 */
async function eligibleAttachmentFiles(db: G2bDatabase, candidates: readonly AttachmentRegistrationCandidate[],
  settings?: AttachmentExtractionSettingsValue) {
  // 기존 SQLite 경로와 후보가 없는 PostgreSQL 완료 건은 추가 접근 없이 끝낸다.
  if (db.dialect !== "postgres" || !candidates.length) return [];
  // 등록 묶음마다 최신 자동 추출 설정을 읽는다.
  const pending = candidates.filter(({ file }) => !file.noticePreferenceResolved);
  const resolved = candidates.filter(({ file }) => file.noticePreferenceResolved);
  const eligible = pending.length
    ? [...resolved, ...selectAutomaticAttachmentCandidates(pending, settings ?? await readAttachmentExtractionSettings(db))]
    : resolved;
  // 한 완료 묶음에 같은 파일이 다시 포함되어도 SQL에는 한 번만 전달한다.
  return [...new Map(eligible.map(({ file }) => [file.id, file])).values()];
}

/**
 * 공용 큐에 확정된 파일을 같은 잠금 순서로 추가하는 SQL을 구성한다.
 * @param files 등록할 파일과 조기 다운로드 정보.
 * @param verifyLease 잠근 공고 실행권이 있어야 등록할지 여부.
 * @returns 기존 작업 상태와 수동 우선순위를 보존하는 삽입 문장.
 */
function attachmentInsertSql(files: readonly AttachmentJobFile[], verifyLease = false) {
  // 같은 ID의 대기 작업에는 확보한 조기 다운로드 정보만 채운다.
  const conflict = files.some(({ download }) => download)
    ? `DO UPDATE SET file = jsonb_set(g2b_attachment_jobs.file::jsonb, '{download}', excluded.file::jsonb->'download')::text
       WHERE excluded.file::jsonb->'download' IS NOT NULL AND g2b_attachment_jobs.file::jsonb->'download' IS NULL
         AND g2b_attachment_jobs.status IN ('pending', 'retry_wait')`
    : "DO NOTHING";
  // 조기 등록은 실행권 행이 없으면 입력 후보가 있어도 DB 쓰기를 수행하지 않는다.
  return `INSERT INTO g2b_attachment_jobs(id, file, priority, mode)
    SELECT item->>'id', item::text, 0, 'extract'
    FROM ${verifyLease ? "active_lease CROSS JOIN " : ""}jsonb_array_elements(?::jsonb) AS items(item)
    ORDER BY item->>'id' ON CONFLICT(id) ${conflict}`;
}

/**
 * 완료 트랜잭션에서 자동 추출 대상인 나머지 파일을 기존 규칙으로 등록한다.
 * @param db 수집 완료 상태를 갱신하는 공용 DB 연결.
 * @param candidates 조기 등록이 아직 확정되지 않은 후보.
 * @throws 설정 또는 큐 쓰기에 실패한 경우.
 */
export async function registerAutomaticAttachments(db: G2bDatabase, candidates: readonly AttachmentRegistrationCandidate[]) {
  // 설정에서 제외된 후보만 남았거나 빈 묶음이면 쓰지 않는다.
  const files = await eligibleAttachmentFiles(db, candidates);
  if (!files.length) return;
  await db.prepare(attachmentInsertSql(files)).run(JSON.stringify(files));
}

/**
 * 공고 저장 전 확보한 공개 첨부를 유효한 공고 워커 실행권으로 등록한다.
 * @param db 공고 워커와 첨부 큐가 공유하는 DB 연결.
 * @param token 현재 공고 워커의 실행권 토큰.
 * @param candidates 출처와 파일 형식 판정을 마친 조기 등록 후보.
 * @param settings 같은 공고서 쌍을 완료 등록에도 적용할 때 공유하는 선택 설정.
 * @returns 실제로 삽입했거나 다운로드 정보를 채운 파일의 ID 목록.
 * @throws 공고 실행권이 만료됐거나 설정·큐 기록에 실패한 경우.
 */
export async function registerEarlyNoticeAttachments(db: G2bDatabase, token: string,
  candidates: readonly AttachmentRegistrationCandidate[], settings?: AttachmentExtractionSettingsValue) {
  // 유효한 설정에 맞는 후보가 있을 때만 실행권을 잠그고 등록한다.
  const files = await eligibleAttachmentFiles(db, candidates, settings);
  if (!files.length) return [];
  // PostgreSQL의 한 문장 안에서 실행권 잠금과 변경을 묶고, 중복으로 변경이 없어도 실행권 행을 반환한다.
  const rows = await db.prepare(`WITH active_lease AS MATERIALIZED (${noticeWorkerLeaseForUpdateSql}),
    registered AS (${attachmentInsertSql(files, true)} RETURNING id)
    SELECT registered.id FROM active_lease LEFT JOIN registered ON true`).all(token, JSON.stringify(files));
  // 실행권이 없으면 결과가 완전히 비며, 유효한 상태에서 변경이 없으면 ID가 비어 있다.
  if (!rows.length) throw new NoticeWorkerLeaseLostError();
  return rows.flatMap(({ id }) => typeof id === "string" ? [id] : []);
}

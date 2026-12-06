import type { AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { readAttachmentExtractionSettings } from "./attachment-extraction-settings";
import type { AttachmentJobFile } from "./attachment-queue";
import { withNoticeWorkerToken, type G2bDatabase } from "./database";

/** 자동 등록 설정에 대조할 문서 종류와 기존 파일 작업 정보를 묶는다. */
export type AttachmentRegistrationCandidate = {
  /** 관리자가 선택하는 나라장터 문서 종류 코드다. */
  documentKind: string;
  /** 확장자에서 확인한 지원 추출기의 형식이다. */
  format: AttachmentExtractor["format"];
  /** 원본을 다시 읽고 다운로드하는 데 필요한 파일 식별 정보다. */
  file: AttachmentJobFile;
};

/**
 * 완료 트랜잭션에서 최신 설정을 한 번 읽고 실제 대상을 일괄 등록한다.
 * @param db 수집 완료 상태를 갱신하는 DB 연결.
 * @param candidates 다운로드 가능 여부와 PDF 우선 규칙을 통과한 후보.
 * @throws 설정 조회 또는 일괄 등록에 실패하면 완료 트랜잭션으로 오류를 전달한다.
 */
export async function registerAutomaticAttachments(db: G2bDatabase, candidates: readonly AttachmentRegistrationCandidate[]) {
  // 기존 SQLite 경로와 후보가 없는 PostgreSQL 완료 건은 추가 접근 없이 끝낸다.
  if (db.dialect !== "postgres" || !candidates.length) return;
  // 완료 단위에 적용할 최신 자동 추출 설정을 읽는다.
  const settings = await readAttachmentExtractionSettings(db);
  // 자동 등록을 끈 경우 파일 작업을 생성하지 않는다.
  if (!settings.enabled) return;
  // 선택한 문서 종류와 형식을 모두 만족하는 파일만 저장한다.
  const eligible = candidates.filter(({ documentKind, format }) =>
    settings.documentKinds.includes(documentKind) && settings.fileFormats.includes(format));
  // 설정 적용 후 대상이 없으면 쓰기를 생략한다.
  if (!eligible.length) return;
  // 한 완료 묶음에 같은 파일이 다시 포함되어도 SQL에는 한 번만 전달한다.
  const files = new Map(eligible.map(({ file }) => [file.id, file]));
  // 조기 등록에서만 같은 ID의 대기 작업에 다운로드 정보를 채운다.
  const conflict = [...files.values()].some(({ download }) => download)
    ? `DO UPDATE SET file = jsonb_set(g2b_attachment_jobs.file::jsonb, '{download}', excluded.file::jsonb->'download')::text
       WHERE excluded.file::jsonb->'download' IS NOT NULL AND g2b_attachment_jobs.file::jsonb->'download' IS NULL
         AND g2b_attachment_jobs.status IN ('pending', 'retry_wait')`
    : "DO NOTHING";
  // 기존 상태와 수동 우선순위를 보존하며, 같은 순서로 파일을 추가해 잠금 순서를 고정한다.
  await db.prepare(`INSERT INTO g2b_attachment_jobs(id, file, priority, mode)
    SELECT item->>'id', item::text, 0, 'extract' FROM jsonb_array_elements(?::jsonb) AS items(item)
    ORDER BY item->>'id' ON CONFLICT(id) ${conflict}`)
    .run(JSON.stringify([...files.values()]));
}

/**
 * 공고 저장 전 확보한 공개 첨부를 유효한 공고 워커 실행권으로 등록한다.
 * @param db 공고 워커와 첨부 큐가 공유하는 DB 연결.
 * @param token 현재 공고 워커의 실행권 토큰.
 * @param candidates 출처와 파일 형식 판정을 마친 조기 등록 후보.
 * @throws 공고 실행권이 만료됐거나 설정·큐 기록에 실패한 경우.
 */
export async function registerEarlyNoticeAttachments(db: G2bDatabase, token: string,
  candidates: readonly AttachmentRegistrationCandidate[]) {
  // SQLite 경로와 빈 묶음에는 실행권 조회나 추가 쓰기를 수행하지 않는다.
  if (db.dialect !== "postgres" || !candidates.length) return;
  // 등록 트랜잭션이 공고 실행권 행을 잠가 만료돼 교체된 워커의 큐 쓰기를 막는다.
  await withNoticeWorkerToken(token, () => db.transaction(() => registerAutomaticAttachments(db, candidates)));
}

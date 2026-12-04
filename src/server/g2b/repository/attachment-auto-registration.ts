import type { AttachmentExtractor } from "@/shared/model/g2b/attachment-extraction";
import { readAttachmentExtractionSettings } from "./attachment-extraction-settings";
import type { AttachmentJobFile } from "./attachment-queue";
import type { G2bDatabase } from "./database";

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
  // 파일 정보만 저장하고, 동일 ID의 기존 작업과 수동 우선순위를 보존한다.
  // 등록 묶음끼리 중복 파일을 같은 순서로 처리해 잠금 순서를 고정한다.
  await db.prepare(`INSERT INTO g2b_attachment_jobs(id, file, priority, mode)
    SELECT item->>'id', item::text, 0, 'extract' FROM jsonb_array_elements(?::jsonb) AS items(item)
    ORDER BY item->>'id' ON CONFLICT(id) DO NOTHING`).run(JSON.stringify([...files.values()]));
}

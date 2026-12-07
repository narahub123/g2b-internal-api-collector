import type { G2bDatabase } from "./database";
import {
  attachmentExtractionKey, parseAttachmentExtractionSettings, type AttachmentExtractionSettingsValue,
} from "@/shared/model/g2b/attachment-extraction-settings";

/**
 * 공용 설정에서 첨부 자동 등록에 적용할 최신 값을 읽고 검증한다.
 * @param db 웹 요청 또는 워커의 공용 DB 연결.
 * @returns 저장된 활성 여부, 선택 목록과 공고서 우선순위.
 * @throws 설정 누락이나 손상 또는 DB 조회 실패를 전달한다.
 */
export async function readAttachmentExtractionSettings(db: G2bDatabase) {
  // 기본 키로 자동 추출 설정 한 행만 읽는다.
  const row = await db.prepare("SELECT enabled, options_json FROM collection_schedule_settings WHERE key = ?")
    .get(attachmentExtractionKey);
  // 설정을 읽을 수 없으면 자동 등록을 보류한다.
  if (!row || ![0, 1, "0", "1"].includes(row.enabled as number | string) || typeof row.options_json !== "string") {
    throw new Error("첨부파일 추출 설정을 읽을 수 없습니다.");
  }
  // 저장 옵션을 해석해 현재 지원하는 값인지 확인한다.
  const options = JSON.parse(row.options_json);
  const settings = parseAttachmentExtractionSettings(Number(row.enabled) === 1,
    options?.documentKinds, options?.fileFormats, options?.noticeFilePreference);
  // 손상된 목록을 기본 선택으로 대체하지 않는다.
  if (!settings) throw new Error("첨부파일 추출 설정이 올바르지 않습니다.");
  // 호출 시점에 저장된 설정을 반환한다.
  return settings;
}

/**
 * 활성 여부, 선택 목록과 공고서 우선순위를 한 SQL 문으로 갱신한다.
 * @param db 웹 요청의 공용 DB 연결.
 * @param settings 검증 및 중복 제거를 마친 설정.
 * @throws 설정 행이 없거나 쓰기에 실패하면 오류를 전달한다.
 */
export async function writeAttachmentExtractionSettings(db: G2bDatabase, settings: AttachmentExtractionSettingsValue) {
  // 향후 추가할 옵션을 보존하면서 관리자가 편집한 키만 갱신한다.
  const options = db.dialect === "postgres"
    ? "(options_json::jsonb || jsonb_build_object('documentKinds', ?::jsonb, 'fileFormats', ?::jsonb, 'noticeFilePreference', ?::text))::text"
    : "json_set(options_json, '$.documentKinds', json(?), '$.fileFormats', json(?), '$.noticeFilePreference', ?)";
  const result = await db.prepare(`UPDATE collection_schedule_settings
    SET enabled = ?, options_json = ${options}
    WHERE key = ?`).run(Number(settings.enabled), JSON.stringify(settings.documentKinds),
      JSON.stringify(settings.fileFormats), settings.noticeFilePreference ?? "original", attachmentExtractionKey);
  // 갱신 대상이 없는 경우 성공으로 처리하지 않는다.
  if (result.rowsAffected !== 1) throw new Error("첨부파일 추출 설정 행이 없습니다.");
}

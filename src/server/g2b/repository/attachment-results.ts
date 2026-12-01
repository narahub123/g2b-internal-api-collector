import type { G2bDatabase } from "./database";
import type { AttachmentDocument, DocumentUnit } from "@/shared/model/g2b/attachment-document";

/**
 * 저장된 구조화 문서의 단위 한 행을 읽고 미리보기에 전달할 객체로 변환한다.
 * @param db 미리보기의 첨부 결과 저장소 연결.
 * @param resultId 서명 검증을 거친 첨부 추출 결과 ID.
 * @param unitNumber 추출기가 반환한 순서를 따르는 1부터 시작하는 번호.
 * @returns 저장된 단위와 스키마 버전, 또는 해당 키가 없으면 undefined.
 * @throws 저장소 조회 또는 저장된 JSON 해석에 실패한 경우.
 */
export async function readAttachmentResultUnit(db: G2bDatabase, resultId: number, unitNumber: number) {
  // 결과 ID와 단위 번호의 복합 기본 키로 요청한 본문만 읽는다.
  const row = await db.prepare(`SELECT payload FROM g2b_attachment_document_units
    WHERE result_id = ? AND unit_number = ?`).get(resultId, unitNumber);
  // 요청한 단위가 없으면 미리보기에서 404로 처리하도록 종료한다.
  if (!row) return undefined;
  // 저장된 JSON을 화면에서 사용하는 구조화 단위로 변환한다.
  return {
    unitNumber,
    document: JSON.parse(String(row.payload)) as DocumentUnit & Pick<AttachmentDocument, "schemaVersion">,
  };
}

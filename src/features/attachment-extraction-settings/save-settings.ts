"use server";

import { checkAdminAction } from "@/server/auth/business-access";
import { getG2bDatabase } from "@/server/g2b/repository";
import { writeAttachmentExtractionSettings } from "@/server/g2b/repository/attachment-extraction-settings";
import { parseAttachmentExtractionSettings } from "@/shared/model/g2b/attachment-extraction-settings";

/**
 * 관리자 권한과 제출값을 확인한 뒤 첨부 자동 등록 설정을 저장한다.
 * @param form 활성 상태, 선택한 코드와 확장자, 공고서 우선순위를 담은 폼.
 * @returns 저장 성공 또는 화면에 표시할 오류.
 */
export async function saveAttachmentExtractionSettings(form: FormData) {
  // 직접 호출에도 동일한 관리자 접근 검사를 적용한다.
  const failure = await checkAdminAction();
  if (failure) return { error: failure.error };

  // 직접 호출이 폼과 다른 입력을 전달해도 설정을 변경하지 않는다.
  if (!(form instanceof FormData)) return { error: "첨부파일 추출 설정 입력을 확인해 주세요." };
  // 누락된 체크박스는 선택 해제로 해석하고 전달된 목록을 검증한다.
  const settings = parseAttachmentExtractionSettings(form.has("enabled"),
    form.getAll("documentKinds"), form.getAll("fileFormats"), form.get("noticeFilePreference") ?? undefined);
  if (!settings) return { error: "문서 종류, 파일 형식과 공고서 추출 우선순위를 확인해 주세요." };

  try {
    // 검증된 설정을 한 번에 저장하고 폼에 완료 상태를 전달한다.
    await writeAttachmentExtractionSettings(getG2bDatabase(), settings);
    return { error: null };
  } catch (error) {
    // 내부 연결과 SQL 오류는 서버에만 남기고 다시 저장할 수 있게 한다.
    console.error("[첨부파일 추출 설정 저장]", error);
    return { error: "설정을 저장하지 못했습니다. 다시 시도해 주세요." };
  }
}

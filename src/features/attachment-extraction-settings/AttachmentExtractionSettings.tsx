import { verifyCurrentUser } from "@/server/auth/current-user";
import { getG2bDatabase } from "@/server/g2b/repository";
import { readAttachmentExtractionSettings } from "@/server/g2b/repository/attachment-extraction-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { AttachmentExtractionSettingsForm } from "./AttachmentExtractionSettingsForm";

/**
 * 호스트 페이지와 별개로 관리자 권한과 저장된 설정을 확인해 편집 카드를 구성한다.
 * @returns 설정 카드, 조회 오류 카드 또는 권한이 없는 경우 null.
 */
export async function AttachmentExtractionSettings() {
  // 페이지가 자체 가드를 사용하더라도 설정 조회 전에 관리자 역할을 검증한다.
  const auth = await verifyCurrentUser();
  if (auth.status === "error") {
    return <p role="alert">첨부파일 추출 설정 접근 권한을 확인하지 못했습니다.</p>;
  }
  if (auth.status !== "authenticated" || auth.state.role !== "ADMIN") return null;

  // 조회가 실패하면 임의의 값으로 편집 폼을 열지 않는다.
  let settings;
  try {
    // 연결 초기화 실패도 조회 실패와 같은 카드에서 처리한다.
    settings = await readAttachmentExtractionSettings(getG2bDatabase());
  } catch (error) {
    // 민감한 연결 오류는 서버 로그로 제한한다.
    console.error("[첨부파일 추출 설정 조회]", error);
  }

  // 같은 카드 안에 설정 편집 폼 또는 조회 실패를 표시한다.
  return (
    <Card className="gap-2">
      <CardHeader><CardTitle>첨부파일 추출</CardTitle></CardHeader>
      <CardContent>
        {settings ? <AttachmentExtractionSettingsForm settings={settings} />
          : <p role="alert">첨부파일 추출 설정을 불러오지 못했습니다.</p>}
      </CardContent>
    </Card>
  );
}

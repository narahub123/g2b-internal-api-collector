import { ADMIN_ATTACHMENT_EXTRACTION_PATH } from "@/_pages/admin/config/routes";
import { AttachmentExtractionSettings } from "@/features/attachment-extraction-settings/AttachmentExtractionSettings";
import { withPageAccess } from "@/server/auth/page-guard";

// 기존 관리자 페이지 가드가 접근을 검사한 뒤 독립 설정 컴포넌트를 렌더링한다.
export default withPageAccess(ADMIN_ATTACHMENT_EXTRACTION_PATH, AttachmentExtractionSettings);

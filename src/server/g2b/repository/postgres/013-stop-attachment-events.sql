-- 전환 중 수집 성공 트리거가 새 이벤트를 기록하지 못하도록 먼저 제거한다.
DROP TRIGGER g2b_attachment_notice_completed ON g2b_notice_jobs;
DROP TRIGGER g2b_attachment_collection_completed ON g2b_collection_attempts;

-- 대기 또는 재시도할 이벤트가 남아 있으면 트리거 제거도 함께 롤백한다.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM g2b_attachment_events WHERE failed_at IS NULL) THEN
    RAISE EXCEPTION '처리할 첨부 이벤트가 남아 있습니다.';
  END IF;
END;
$$;

-- 트리거에서만 호출하던 이벤트 생성 함수를 제거한다.
DROP FUNCTION apply_g2b_attachment_notice_completed();
DROP FUNCTION apply_g2b_attachment_collection_completed();

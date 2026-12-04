-- 검사 이후 이벤트가 변경되지 않도록 삭제 대상 테이블을 잠근다.
LOCK TABLE g2b_attachment_events IN ACCESS EXCLUSIVE MODE;

-- 전환 검증과 실패 행 보관을 마친 빈 테이블만 삭제한다.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM g2b_attachment_events) THEN
    RAISE EXCEPTION '첨부 이벤트를 모두 처리하고 실패 기록 보관을 마친 뒤 삭제하세요.';
  END IF;
END;
$$;

-- 파일 작업과 추출 결과를 유지한 상태로 이벤트 테이블과 전용 인덱스를 제거한다.
DROP TABLE g2b_attachment_events;

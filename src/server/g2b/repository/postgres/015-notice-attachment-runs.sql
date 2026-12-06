-- 공고 Actions에서 첨부를 아직 등록할 수 있는 실행만 보관한다.
CREATE TABLE g2b_notice_attachment_runs (
  -- 다른 저장소와 재실행 시도를 각각 구분한다.
  repository text NOT NULL,
  run_id text NOT NULL,
  run_attempt integer NOT NULL CHECK (run_attempt > 0),
  -- 시작 전에는 비어 있고, 수집을 시작하면 현재 공고 실행권을 저장한다.
  worker_token text,
  -- 공고 등록과 연동 추출은 독립적으로 끝나므로 각각의 종료를 기록한다.
  collection_closed boolean NOT NULL DEFAULT false,
  extraction_closed boolean NOT NULL DEFAULT false,
  -- 복구 조회를 오래 확인하지 않은 실행부터 수행한다.
  checked_at timestamptz NOT NULL DEFAULT '-infinity',
  PRIMARY KEY (repository, run_id, run_attempt)
);

-- 종료 확인이 필요한 실행을 저장소별로 확인 순서대로 읽는다.
CREATE INDEX g2b_notice_attachment_runs_recovery
  ON g2b_notice_attachment_runs (repository, checked_at, run_id, run_attempt);

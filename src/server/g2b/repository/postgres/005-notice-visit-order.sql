-- 각 방문에 독립적인 등록 순서와 페이지 커서로 사용할 값을 부여한다.
ALTER TABLE g2b_notice_walk_visits ADD COLUMN visit_id bigint GENERATED ALWAYS AS IDENTITY;

-- 선택한 방문 페이지를 기존 업무 키와 연결할 때 단일 방문을 찾는다.
CREATE UNIQUE INDEX g2b_notice_visit_id ON g2b_notice_walk_visits (visit_id);

-- 전체와 실패 방문 모두 탐색별로 등록 순서의 좁은 범위만 읽는다.
CREATE INDEX g2b_notice_visit_order ON g2b_notice_walk_visits (walk_id, visit_id);
CREATE INDEX g2b_notice_visit_failed_order ON g2b_notice_walk_visits (walk_id, visit_id)
  WHERE periodStatus = 'failed';

-- 새 인덱스가 기존 walk_id 조회도 지원하므로 중복 인덱스를 제거한다.
DROP INDEX g2b_notice_period_visits;
DROP INDEX g2b_notice_period_failed;

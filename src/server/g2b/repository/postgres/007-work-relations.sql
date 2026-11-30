-- 업무별 기존 키를 공통 ID에 대응시키며 원본이 없는 참조도 같은 키로 관리한다.
CREATE TABLE g2b_work_ids (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  section text NOT NULL CHECK (section IN ('order-plans', 'prior-specs', 'notices', 'contract-requests', 'contracts', 'opening-results')),
  number text NOT NULL CHECK (number <> ''),
  revision text NOT NULL,
  opening_revision text NOT NULL,
  UNIQUE (section, number, revision, opening_revision),
  CHECK ((revision = '') = (section IN ('order-plans', 'prior-specs'))),
  CHECK ((opening_revision <> '') = (section = 'opening-results'))
);

-- 양쪽 ID를 정렬해 한 행을 공유하고 각 원본이 확인한 방향을 비트로 기록한다.
CREATE TABLE g2b_work_relations (
  lower_id bigint NOT NULL REFERENCES g2b_work_ids(id),
  upper_id bigint NOT NULL REFERENCES g2b_work_ids(id),
  evidence smallint NOT NULL CHECK (evidence BETWEEN 0 AND 3),
  PRIMARY KEY (lower_id, upper_id),
  CHECK (lower_id < upper_id)
);

-- 큰 ID에서 출발하는 조회와 삭제도 해당 키에 연결된 행만 읽는다.
CREATE INDEX g2b_work_relations_upper_idx ON g2b_work_relations (upper_id, lower_id);

-- 실제 원본 삭제 시 해당 원본이 확인한 방향만 제거한다.
CREATE FUNCTION g2b_remove_work_relation_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- 새 원본이 수집되어도 같은 ID를 사용하도록 식별자 자체는 보존한다.
  source_id bigint;
BEGIN
  -- 업무별 차수 유무에 맞춰 삭제된 원본의 공통 키를 찾는다.
  SELECT id INTO source_id FROM g2b_work_ids
  WHERE section = TG_ARGV[0] AND number = OLD.number
    AND revision = coalesce(to_jsonb(OLD)->>'revision', '')
    AND opening_revision = coalesce(to_jsonb(OLD)->>'opening_revision', '');

  -- 삭제된 원본의 근거를 내리고 반대편 근거는 보존한다.
  UPDATE g2b_work_relations SET evidence = evidence & 2
    WHERE lower_id = source_id AND (evidence & 1) <> 0;
  UPDATE g2b_work_relations SET evidence = evidence & 1
    WHERE upper_id = source_id AND (evidence & 2) <> 0;

  -- 더 이상 명시적 근거가 없는 연결만 제거한다.
  DELETE FROM g2b_work_relations
    WHERE evidence = 0 AND (lower_id = source_id OR upper_id = source_id);
  RETURN NULL;
END;
$$;

-- 각 업무 원본의 기존 삭제 트랜잭션에 관계 정리를 연결한다.
CREATE TRIGGER g2b_work_order_plan_delete AFTER DELETE ON order_plans
  FOR EACH ROW EXECUTE FUNCTION g2b_remove_work_relation_evidence('order-plans');
CREATE TRIGGER g2b_work_prior_spec_delete AFTER DELETE ON prior_specs
  FOR EACH ROW EXECUTE FUNCTION g2b_remove_work_relation_evidence('prior-specs');
CREATE TRIGGER g2b_work_notice_delete AFTER DELETE ON notices
  FOR EACH ROW EXECUTE FUNCTION g2b_remove_work_relation_evidence('notices');
CREATE TRIGGER g2b_work_request_delete AFTER DELETE ON contract_requests
  FOR EACH ROW EXECUTE FUNCTION g2b_remove_work_relation_evidence('contract-requests');
CREATE TRIGGER g2b_work_contract_delete AFTER DELETE ON contracts
  FOR EACH ROW EXECUTE FUNCTION g2b_remove_work_relation_evidence('contracts');
CREATE TRIGGER g2b_work_opening_delete AFTER DELETE ON opening_results
  FOR EACH ROW EXECUTE FUNCTION g2b_remove_work_relation_evidence('opening-results');

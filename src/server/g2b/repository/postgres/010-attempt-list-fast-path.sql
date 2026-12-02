-- 원본 갱신과 최초 목록 생성이 충돌하면, 최신 이력을 잠금 이후의 읽기 시점으로 확인한다.
CREATE FUNCTION public.g2b_list_latest_attempt_after_wait(
  target_section text, target_number text, target_revision text, target_opening_revision text
) RETURNS bigint LANGUAGE sql VOLATILE AS $$
  SELECT a.id FROM g2b_collection_attempts a
  WHERE a.section = target_section AND a.number = target_number
    AND a.revision = target_revision AND a.opening_revision = target_opening_revision
  ORDER BY a.id DESC LIMIT 1;
$$;

-- notices의 전체 갱신은 기존 표시 규칙을 유지하고, 같은 목록 행의 동시 변경을 직렬화한다.
CREATE OR REPLACE FUNCTION apply_g2b_notice_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 기존 목록 행과의 경합을 먼저 끝내고 다음 문장에서 원본과 최신 이력을 읽는다.
  PERFORM 1 FROM g2b_notice_list p
  WHERE p.number = NEW.number AND p.revision = NEW.revision
    AND p.opening_revision = NEW.opening_revision FOR NO KEY UPDATE;
  INSERT INTO g2b_notice_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, n.collected_at, COALESCE(((public.g2b_search_json(n.query_data) #>> '{mock}') IN ('1', 'true'))::integer, 0),
  (public.g2b_search_json(n.query_data) #>> '{fields}'), (public.g2b_search_json(n.query_data) #>> '{fields,posted}'),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id
    FROM (SELECT 1) LEFT JOIN notices n ON NEW.opening_revision = '' AND n.number = NEW.number
      AND n.revision = NEW.revision AND (n.data IS JSON)
    WHERE n.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      is_mock = excluded.is_mock, fields = excluded.fields, posted = excluded.posted, latest_id = CASE WHEN g2b_notice_list.latest_id IS DISTINCT FROM excluded.latest_id
        THEN public.g2b_list_latest_attempt_after_wait('notices', NEW.number, NEW.revision, NEW.opening_revision)
        ELSE excluded.latest_id END;
    DELETE FROM g2b_notice_list WHERE number = NEW.number AND revision = NEW.revision
      AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM notices WHERE NEW.opening_revision = '' AND number = NEW.number
        AND revision = NEW.revision AND (data IS JSON))
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;

-- notices 이력 시작은 저장된 표시 데이터를 그대로 사용하고 최신 이력만 반영한다.
CREATE OR REPLACE FUNCTION apply_g2b_notice_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- 잠금 이후의 최신 이력 ID를 비교하기 위해 보관한다.
  current_id bigint;
BEGIN
  -- 기존 목록 행이 있는 경우 삭제나 전체 갱신과 같은 행 잠금을 공유한다.
  SELECT p.latest_id INTO current_id FROM g2b_notice_list p
  WHERE p.number = NEW.number AND p.revision = NEW.revision
    AND p.opening_revision = NEW.opening_revision FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    -- 처음 보는 키만 기존 전체 갱신에서 표시 데이터와 수집 상태를 계산한다.
    INSERT INTO g2b_notice_list_refresh VALUES (NEW.number, NEW.revision, NEW.opening_revision);
  ELSIF current_id IS NULL OR current_id < NEW.id THEN
    -- 더 최신인 시도만 연결하고 기존 목록의 필드와 정렬값은 유지한다.
    UPDATE g2b_notice_list p SET latest_id = NEW.id
    WHERE p.number = NEW.number AND p.revision = NEW.revision
      AND p.opening_revision = NEW.opening_revision;
  END IF;
  RETURN NULL;
END;
$$;

-- notices 시도에만 해당 업무의 목록 함수를 호출한다.
DROP TRIGGER g2b_notice_list_attempt_insert ON g2b_collection_attempts;
CREATE TRIGGER g2b_notice_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'notices') EXECUTE FUNCTION apply_g2b_notice_list_attempt_insert();

-- contracts의 전체 갱신은 기존 표시 규칙을 유지하고, 같은 목록 행의 동시 변경을 직렬화한다.
CREATE OR REPLACE FUNCTION apply_g2b_contract_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 기존 목록 행과의 경합을 먼저 끝내고 다음 문장에서 원본과 최신 이력을 읽는다.
  PERFORM 1 FROM g2b_contract_list p
  WHERE p.number = NEW.number AND p.revision = NEW.revision
    AND p.opening_revision = NEW.opening_revision FOR NO KEY UPDATE;
  INSERT INTO g2b_contract_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, c.collected_at, (public.g2b_search_json(c.query_data) #>> '{fields}'),
  (public.g2b_search_json(c.query_data) #>> '{fields,date}'), NULLIF((public.g2b_search_json(c.query_data) #>> '{searchTitle}'), ''),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'contracts' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id
    FROM (SELECT 1) LEFT JOIN contracts c ON NEW.opening_revision = '' AND c.number = NEW.number AND c.revision = NEW.revision
    WHERE c.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'contracts' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      fields = excluded.fields, sortDate = excluded.sortDate, sortTitle = excluded.sortTitle, latest_id = CASE WHEN g2b_contract_list.latest_id IS DISTINCT FROM excluded.latest_id
        THEN public.g2b_list_latest_attempt_after_wait('contracts', NEW.number, NEW.revision, NEW.opening_revision)
        ELSE excluded.latest_id END;
    DELETE FROM g2b_contract_list WHERE number = NEW.number AND revision = NEW.revision
      AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM contracts WHERE NEW.opening_revision = '' AND number = NEW.number AND revision = NEW.revision)
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'contracts' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;

-- contracts 이력 시작은 저장된 표시 데이터를 그대로 사용하고 최신 이력만 반영한다.
CREATE OR REPLACE FUNCTION apply_g2b_contract_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- 잠금 이후의 최신 이력 ID를 비교하기 위해 보관한다.
  current_id bigint;
BEGIN
  -- 기존 목록 행이 있는 경우 삭제나 전체 갱신과 같은 행 잠금을 공유한다.
  SELECT p.latest_id INTO current_id FROM g2b_contract_list p
  WHERE p.number = NEW.number AND p.revision = NEW.revision
    AND p.opening_revision = NEW.opening_revision FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    -- 처음 보는 키만 기존 전체 갱신에서 표시 데이터와 수집 상태를 계산한다.
    INSERT INTO g2b_contract_list_refresh VALUES (NEW.number, NEW.revision, NEW.opening_revision);
  ELSIF current_id IS NULL OR current_id < NEW.id THEN
    -- 더 최신인 시도만 연결하고 기존 목록의 필드와 정렬값은 유지한다.
    UPDATE g2b_contract_list p SET latest_id = NEW.id
    WHERE p.number = NEW.number AND p.revision = NEW.revision
      AND p.opening_revision = NEW.opening_revision;
  END IF;
  RETURN NULL;
END;
$$;

-- contracts 시도에만 해당 업무의 목록 함수를 호출한다.
DROP TRIGGER g2b_contract_list_attempt_insert ON g2b_collection_attempts;
CREATE TRIGGER g2b_contract_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'contracts') EXECUTE FUNCTION apply_g2b_contract_list_attempt_insert();

-- opening-results의 전체 갱신은 기존 표시 규칙을 유지하고, 같은 목록 행의 동시 변경을 직렬화한다.
CREATE OR REPLACE FUNCTION apply_g2b_opening_result_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 기존 목록 행과의 경합을 먼저 끝내고 다음 문장에서 원본과 최신 이력을 읽는다.
  PERFORM 1 FROM g2b_opening_result_list p
  WHERE p.number = NEW.number AND p.revision = NEW.revision
    AND p.opening_revision = NEW.opening_revision FOR NO KEY UPDATE;
  INSERT INTO g2b_opening_result_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, c.collected_at, CASE WHEN c.query_data IS NULL THEN NULL ELSE
  ((public.g2b_search_json(c.query_data) -> 'fields') || jsonb_build_object(
    'businesses', COALESCE(
      CASE WHEN public.g2b_search_json(n.query_data) ->> 'linkedCode' IS NULL
        THEN NULLIF(public.g2b_search_json(c.query_data) -> 'singleBusiness', 'null'::jsonb) END,
      NULLIF(public.g2b_search_json(n.query_data) -> 'linkedBusiness', 'null'::jsonb),
      public.g2b_search_json(c.query_data) #> '{fields,businesses}'),
    'agencies', CASE WHEN jsonb_array_length(public.g2b_search_json(c.query_data) #> '{fields,agencies}') = 0
      AND COALESCE(public.g2b_search_json(n.query_data) ->> 'linkedAgency', '') <> '' THEN jsonb_build_array(public.g2b_search_json(n.query_data) ->> 'linkedAgency')
      ELSE public.g2b_search_json(c.query_data) #> '{fields,agencies}' END))::text END,
    (public.g2b_search_json(c.query_data) #>> '{fields,date}'),
  NULLIF(COALESCE((public.g2b_search_json(n.query_data) #>> '{openingSearchTitle}'), (public.g2b_search_json(c.query_data) #>> '{searchTitle}')), ''),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'opening-results' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id
    FROM (SELECT 1) LEFT JOIN opening_results c ON c.number = NEW.number AND c.revision = NEW.revision
      AND c.opening_revision = NEW.opening_revision
    LEFT JOIN notices n ON n.number = c.number AND n.revision = c.revision AND (n.data IS JSON)
    WHERE c.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'opening-results' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      fields = excluded.fields, sortDate = excluded.sortDate, sortTitle = excluded.sortTitle, latest_id = CASE WHEN g2b_opening_result_list.latest_id IS DISTINCT FROM excluded.latest_id
        THEN public.g2b_list_latest_attempt_after_wait('opening-results', NEW.number, NEW.revision, NEW.opening_revision)
        ELSE excluded.latest_id END
    WHERE g2b_opening_result_list.collected_at IS DISTINCT FROM excluded.collected_at OR g2b_opening_result_list.fields IS DISTINCT FROM excluded.fields
      OR g2b_opening_result_list.sortDate IS DISTINCT FROM excluded.sortDate OR g2b_opening_result_list.sortTitle IS DISTINCT FROM excluded.sortTitle OR g2b_opening_result_list.latest_id IS DISTINCT FROM excluded.latest_id;
    DELETE FROM g2b_opening_result_list WHERE number = NEW.number AND revision = NEW.revision
      AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM opening_results WHERE number = NEW.number AND revision = NEW.revision
        AND opening_revision = NEW.opening_revision)
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'opening-results' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;

-- opening-results 이력 시작은 저장된 표시 데이터를 그대로 사용하고 최신 이력만 반영한다.
CREATE OR REPLACE FUNCTION apply_g2b_opening_result_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- 잠금 이후의 최신 이력 ID를 비교하기 위해 보관한다.
  current_id bigint;
BEGIN
  -- 기존 목록 행이 있는 경우 삭제나 전체 갱신과 같은 행 잠금을 공유한다.
  SELECT p.latest_id INTO current_id FROM g2b_opening_result_list p
  WHERE p.number = NEW.number AND p.revision = NEW.revision
    AND p.opening_revision = NEW.opening_revision FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    -- 처음 보는 키만 기존 전체 갱신에서 표시 데이터와 수집 상태를 계산한다.
    INSERT INTO g2b_opening_result_list_refresh VALUES (NEW.number, NEW.revision, NEW.opening_revision);
  ELSIF current_id IS NULL OR current_id < NEW.id THEN
    -- 더 최신인 시도만 연결하고 기존 목록의 필드와 정렬값은 유지한다.
    UPDATE g2b_opening_result_list p SET latest_id = NEW.id
    WHERE p.number = NEW.number AND p.revision = NEW.revision
      AND p.opening_revision = NEW.opening_revision;
  END IF;
  RETURN NULL;
END;
$$;

-- opening-results 시도에만 해당 업무의 목록 함수를 호출한다.
DROP TRIGGER g2b_opening_result_list_attempt_insert ON g2b_collection_attempts;
CREATE TRIGGER g2b_opening_result_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'opening-results') EXECUTE FUNCTION apply_g2b_opening_result_list_attempt_insert();

-- order-plans 시도에만 해당 업무의 목록 함수를 호출한다.
DROP TRIGGER g2b_order_plan_list_attempt_insert ON g2b_collection_attempts;
CREATE TRIGGER g2b_order_plan_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'order-plans') EXECUTE FUNCTION apply_g2b_order_plan_list_attempt_insert();

-- prior-specs 시도에만 해당 업무의 목록 함수를 호출한다.
DROP TRIGGER g2b_prior_spec_list_attempt_insert ON g2b_collection_attempts;
CREATE TRIGGER g2b_prior_spec_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'prior-specs') EXECUTE FUNCTION apply_g2b_prior_spec_list_attempt_insert();

-- contract-requests 시도에만 해당 업무의 목록 함수를 호출한다.
DROP TRIGGER g2b_contract_request_list_attempt_insert ON g2b_collection_attempts;
CREATE TRIGGER g2b_contract_request_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'contract-requests') EXECUTE FUNCTION apply_g2b_contract_request_list_attempt_insert();

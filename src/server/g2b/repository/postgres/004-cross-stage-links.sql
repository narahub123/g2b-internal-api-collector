-- g2b_prior_spec_unavailable_links의 변경 시 prior_spec_unavailable_link_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_unavailable_link_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM g2b_prior_spec_unavailable_links WHERE spec_number = NEW.spec_number
    AND (notice_number <> NEW.notice_number OR notice_revision <> NEW.notice_revision)) THEN
  UPDATE g2b_prior_spec_list SET visible = 0
      WHERE number = NEW.spec_number AND collected_at IS NULL AND visible = 1;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_unavailable_link_insert AFTER INSERT ON g2b_prior_spec_unavailable_links
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_unavailable_link_insert();

-- g2b_prior_spec_unavailable_links의 변경 시 prior_spec_unavailable_link_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_unavailable_link_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM g2b_prior_spec_unavailable_links WHERE spec_number = OLD.spec_number) THEN
  UPDATE g2b_prior_spec_list SET visible = 1
      WHERE number = OLD.spec_number AND collected_at IS NULL AND visible = 0;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_unavailable_link_delete AFTER DELETE ON g2b_prior_spec_unavailable_links
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_unavailable_link_delete();

-- 공고 응답의 두 사전규격 번호 후보 중 유효한 첫 번호를 반환한다.
CREATE FUNCTION g2b_unavailable_prior_spec_number(input text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  -- 원본 JSON과 원본 구조에 따른 번호 후보를 저장한다.
  payload jsonb;
  candidate jsonb;
  spec_number text;
BEGIN
  -- 사전규격을 조회할 수 없었던 유효한 원본만 연결에 사용한다.
  IF input IS NULL OR NOT (input IS JSON) THEN
    RETURN NULL;
  END IF;
  payload := input::jsonb;
  IF payload ->> 'priorSpecStatus' IS DISTINCT FROM 'unavailable' THEN
    RETURN NULL;
  END IF;

  -- 우선순위대로 후보를 검사하고 첫 유효 번호를 사용한다.
  FOREACH candidate IN ARRAY ARRAY[
    payload #> '{payload,dmItemMap,bfSpecRegNo}', payload #> '{payload,dlBfSpecM,bfSpecRegNo}'
  ] LOOP
    IF jsonb_typeof(candidate) = 'string' THEN
      spec_number := btrim(candidate #>> '{}', U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff');
      IF spec_number ~ '^[A-Z0-9-]{1,30}$' THEN
        RETURN spec_number;
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

-- 공고 원본 변경 시 사전규격 연결을 교체하고 동일한 관계는 유지한다.
CREATE FUNCTION apply_g2b_prior_spec_unavailable_notice() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- 변경 후 공고 원본에서 확인한 사전규격 번호를 보관한다.
  next_spec text;
BEGIN
  -- 삭제에는 새 행이 없으므로 나머지 이벤트에서만 후보를 계산한다.
  IF TG_OP <> 'DELETE' THEN
    next_spec := g2b_unavailable_prior_spec_number(NEW.data);
  END IF;

  -- 삭제 또는 변경 전 키의 연결을 정리한다. 동일한 관계는 유지한다.
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM g2b_prior_spec_unavailable_links
    WHERE notice_number = OLD.number AND notice_revision = OLD.revision
      AND (TG_OP = 'DELETE' OR OLD.number IS DISTINCT FROM NEW.number
        OR OLD.revision IS DISTINCT FROM NEW.revision OR spec_number IS DISTINCT FROM next_spec);
  END IF;

  -- 새 후보가 있으면 이미 유지된 연결을 제외하고 등록한다.
  IF next_spec IS NOT NULL THEN
    INSERT INTO g2b_prior_spec_unavailable_links (notice_number, notice_revision, spec_number)
    VALUES (NEW.number, NEW.revision, next_spec)
    ON CONFLICT (notice_number, notice_revision) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_unavailable_notice
  AFTER INSERT OR UPDATE OF data, number, revision OR DELETE ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_unavailable_notice();

-- notices의 변경 시 opening_result_list_notice_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_notice_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.data IS JSON) THEN
  INSERT INTO g2b_opening_result_list_refresh
    SELECT number, revision, opening_revision FROM opening_results
    WHERE number = NEW.number AND revision = NEW.revision AND (TRUE);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_notice_insert AFTER INSERT ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_notice_insert();

-- notices의 변경 시 opening_result_list_notice_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_notice_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.data IS JSON) THEN
  INSERT INTO g2b_opening_result_list_refresh
    SELECT number, revision, opening_revision FROM opening_results
    WHERE number = OLD.number AND revision = OLD.revision AND (TRUE);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_notice_delete AFTER DELETE ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_notice_delete();

-- notices의 변경 시 opening_result_list_notice_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_notice_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision) OR ((CASE WHEN (OLD.data IS JSON) THEN (OLD.query_data::jsonb #>> '{openingSearchTitle}') END) IS DISTINCT FROM (CASE WHEN (NEW.data IS JSON) THEN (NEW.query_data::jsonb #>> '{openingSearchTitle}') END) OR (CASE WHEN (OLD.data IS JSON) THEN (OLD.query_data::jsonb #>> '{linkedAgency}') END) IS DISTINCT FROM (CASE WHEN (NEW.data IS JSON) THEN (NEW.query_data::jsonb #>> '{linkedAgency}') END) OR (CASE WHEN (OLD.data IS JSON) THEN (OLD.query_data::jsonb #>> '{linkedCode}') END) IS DISTINCT FROM (CASE WHEN (NEW.data IS JSON) THEN (NEW.query_data::jsonb #>> '{linkedCode}') END) OR (CASE WHEN (OLD.data IS JSON) THEN (OLD.query_data::jsonb #>> '{linkedBusiness}') END) IS DISTINCT FROM (CASE WHEN (NEW.data IS JSON) THEN (NEW.query_data::jsonb #>> '{linkedBusiness}') END)) THEN
  INSERT INTO g2b_opening_result_list_refresh
    SELECT number, revision, opening_revision FROM opening_results
    WHERE number = OLD.number AND revision = OLD.revision AND (OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision);
    INSERT INTO g2b_opening_result_list_refresh
    SELECT number, revision, opening_revision FROM opening_results
    WHERE number = NEW.number AND revision = NEW.revision AND (TRUE);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_notice_update AFTER UPDATE OF number, revision, data, query_data ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_notice_update();

-- g2b_order_plan_alias_apply의 변경 시 order_plan_alias_apply_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_alias_apply_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_order_plan_aliases WHERE lookup_number = NEW.lookup_number AND NEW.plan_number IS NULL;
    INSERT INTO g2b_order_plan_aliases SELECT NEW.lookup_number, NEW.plan_number WHERE NEW.plan_number IS NOT NULL
      ON CONFLICT(lookup_number) DO UPDATE SET plan_number = excluded.plan_number
      WHERE g2b_order_plan_aliases.plan_number IS DISTINCT FROM excluded.plan_number;
  RETURN NEW;
END;
$$;
CREATE TRIGGER g2b_order_plan_alias_apply_key INSTEAD OF INSERT ON g2b_order_plan_alias_apply
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_alias_apply_key();

-- g2b_order_plan_alias_refresh의 변경 시 order_plan_alias_refresh_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_alias_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_alias_apply
      SELECT NEW.lookup_number, (
        SELECT saved.number FROM (SELECT (SELECT (data::jsonb #>> '{orderPlanNumber}') FROM notices WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END
    AND (query_data::jsonb #>> '{orderPlanLookup}') = NEW.lookup_number ORDER BY (data::jsonb #>> '{orderPlanNumber}') ASC LIMIT 1) AS first_plan, (SELECT (data::jsonb #>> '{orderPlanNumber}') FROM notices WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END
    AND (query_data::jsonb #>> '{orderPlanLookup}') = NEW.lookup_number ORDER BY (data::jsonb #>> '{orderPlanNumber}') DESC LIMIT 1) AS last_plan) bounds
        JOIN order_plans saved ON saved.number = bounds.first_plan
        WHERE bounds.first_plan = bounds.last_plan AND saved.number <> NEW.lookup_number
          AND NOT EXISTS (SELECT 1 FROM order_plans WHERE number = NEW.lookup_number)
      );
    UPDATE g2b_order_plan_list SET visible = (NOT EXISTS (
  SELECT 1 FROM notices WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END AND (query_data::jsonb #>> '{orderPlanLookup}') = NEW.lookup_number
))::integer
      WHERE number = NEW.lookup_number AND collected_at IS NULL
        AND visible <> (NOT EXISTS (
  SELECT 1 FROM notices WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END AND (query_data::jsonb #>> '{orderPlanLookup}') = NEW.lookup_number
))::integer;
  RETURN NEW;
END;
$$;
CREATE TRIGGER g2b_order_plan_alias_refresh_key INSTEAD OF INSERT ON g2b_order_plan_alias_refresh
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_alias_refresh_key();

-- g2b_order_plan_aliases의 변경 시 order_plan_alias_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_alias_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_list_refresh
    SELECT DISTINCT d.number, a.revision, a.opening_revision FROM (SELECT NEW.plan_number AS number UNION SELECT NEW.lookup_number) d
    JOIN g2b_collection_attempts a ON a.section = 'order-plans' AND a.number = NEW.lookup_number;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_alias_insert AFTER INSERT ON g2b_order_plan_aliases
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_alias_insert();

-- g2b_order_plan_aliases의 변경 시 order_plan_alias_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_alias_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_list_refresh
    SELECT DISTINCT d.number, a.revision, a.opening_revision FROM (SELECT OLD.plan_number AS number UNION SELECT OLD.lookup_number) d
    JOIN g2b_collection_attempts a ON a.section = 'order-plans' AND a.number = OLD.lookup_number;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_alias_delete AFTER DELETE ON g2b_order_plan_aliases
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_alias_delete();

-- g2b_order_plan_aliases의 변경 시 order_plan_alias_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_alias_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_list_refresh
    SELECT DISTINCT d.number, a.revision, a.opening_revision FROM (SELECT OLD.plan_number AS number UNION SELECT NEW.plan_number) d
    JOIN g2b_collection_attempts a ON a.section = 'order-plans' AND a.number = NEW.lookup_number;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_alias_update AFTER UPDATE OF plan_number ON g2b_order_plan_aliases
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_alias_update();

-- notices의 변경 시 order_plan_notice_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_notice_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT NEW.data AS data, NEW.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END)) IS NOT NULL THEN
  INSERT INTO g2b_order_plan_alias_refresh SELECT (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT NEW.data AS data, NEW.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_notice_insert AFTER INSERT ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_notice_insert();

-- notices의 변경 시 order_plan_notice_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_notice_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT OLD.data AS data, OLD.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END)) IS NOT NULL THEN
  INSERT INTO g2b_order_plan_alias_refresh SELECT (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT OLD.data AS data, OLD.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_notice_delete AFTER DELETE ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_notice_delete();

-- notices의 변경 시 order_plan_notice_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_notice_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT OLD.data AS data, OLD.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END)) IS DISTINCT FROM (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT NEW.data AS data, NEW.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END)) OR (SELECT (data::jsonb #>> '{orderPlanNumber}') FROM (SELECT OLD.data AS data, OLD.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END) IS DISTINCT FROM (SELECT (data::jsonb #>> '{orderPlanNumber}') FROM (SELECT NEW.data AS data, NEW.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END)
    OR (SELECT 1 FROM (SELECT OLD.data AS data, OLD.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END) IS DISTINCT FROM (SELECT 1 FROM (SELECT NEW.data AS data, NEW.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END) THEN
  INSERT INTO g2b_order_plan_alias_refresh SELECT lookup FROM (
      SELECT (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT OLD.data AS data, OLD.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END)) AS lookup UNION SELECT (SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM (SELECT NEW.data AS data, NEW.query_data AS query_data) WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END OR ((query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END))
    ) WHERE lookup IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_notice_update AFTER UPDATE OF data, query_data ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_notice_update();

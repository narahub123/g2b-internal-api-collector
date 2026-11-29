-- g2b_order_plan_list_refresh의 변경 시 order_plan_list_refresh_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, p.collected_at, (p.query_data::jsonb #>> '{fields}'), (p.query_data::jsonb #>> '{fields,released}'),
  NULLIF((p.query_data::jsonb #>> '{searchTitle}'), ''), (p.query_data::jsonb #>> '{fields,agency}'),
  (p.query_data::jsonb #>> '{fields,budget}')::numeric, (SELECT MAX((SELECT id FROM g2b_collection_attempts
    WHERE section = 'order-plans' AND number = source_number
      AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1))
    FROM (SELECT NEW.number AS source_number
    WHERE NOT EXISTS (SELECT 1 FROM g2b_order_plan_aliases WHERE lookup_number = NEW.number)
    UNION ALL SELECT a.lookup_number FROM (SELECT 1)
      JOIN g2b_order_plan_aliases a ON a.plan_number = NEW.number)) AS latest_id,
      (p.number IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM notices WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON)
    THEN (data::jsonb #>> '{orderPlanStatus}') = 'unprocessable-entity' END AND (query_data::jsonb #>> '{orderPlanLookup}') = NEW.number
))::integer
    FROM (SELECT 1) LEFT JOIN order_plans p ON p.number = NEW.number AND NEW.revision = '' AND NEW.opening_revision = ''
    WHERE p.number IS NOT NULL OR (SELECT MAX((SELECT id FROM g2b_collection_attempts
    WHERE section = 'order-plans' AND number = source_number
      AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1))
    FROM (SELECT NEW.number AS source_number
    WHERE NOT EXISTS (SELECT 1 FROM g2b_order_plan_aliases WHERE lookup_number = NEW.number)
    UNION ALL SELECT a.lookup_number FROM (SELECT 1)
      JOIN g2b_order_plan_aliases a ON a.plan_number = NEW.number)) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      fields = excluded.fields, released = excluded.released, sortTitle = excluded.sortTitle, agency = excluded.agency,
      budget = excluded.budget, latest_id = excluded.latest_id, visible = excluded.visible;
    DELETE FROM g2b_order_plan_list WHERE number = NEW.number AND revision = NEW.revision AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM order_plans WHERE number = NEW.number AND NEW.revision = '' AND NEW.opening_revision = '')
      AND NOT EXISTS (SELECT 1 FROM (SELECT NEW.number AS source_number
    WHERE NOT EXISTS (SELECT 1 FROM g2b_order_plan_aliases WHERE lookup_number = NEW.number)
    UNION ALL SELECT a.lookup_number FROM (SELECT 1)
      JOIN g2b_order_plan_aliases a ON a.plan_number = NEW.number) JOIN g2b_collection_attempts a
        ON a.section = 'order-plans' AND a.number = source_number AND a.revision = NEW.revision AND a.opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_refresh_key INSTEAD OF INSERT ON g2b_order_plan_list_refresh
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_refresh_key();

-- order_plans의 변경 시 order_plan_list_saved_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_saved_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_alias_refresh
    SELECT NEW.number UNION SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM notices
    WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END AND (data::jsonb #>> '{orderPlanNumber}') = NEW.number;
    INSERT INTO g2b_order_plan_list_refresh VALUES (NEW.number, '', '');
    INSERT INTO g2b_order_plan_list_businesses VALUES (g2b_projection_json_array((NEW.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCd}'), (NEW.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCdNm}')), 1)
    ON CONFLICT(pair) DO UPDATE SET uses = g2b_order_plan_list_businesses.uses + 1;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_saved_insert AFTER INSERT ON order_plans
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_saved_insert();

-- order_plans의 변경 시 order_plan_list_saved_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_saved_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_order_plan_alias_refresh
    SELECT OLD.number UNION SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM notices
    WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END AND (data::jsonb #>> '{orderPlanNumber}') = OLD.number;
    INSERT INTO g2b_order_plan_list_refresh VALUES (OLD.number, '', '');
    UPDATE g2b_order_plan_list_businesses SET uses = uses - 1 WHERE pair = g2b_projection_json_array((OLD.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCd}'), (OLD.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCdNm}'));
      DELETE FROM g2b_order_plan_list_businesses WHERE uses = 0;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_saved_delete AFTER DELETE ON order_plans
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_saved_delete();

-- order_plans의 변경 시 order_plan_list_saved_key_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_saved_key_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number THEN
  INSERT INTO g2b_order_plan_alias_refresh
    SELECT OLD.number UNION SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM notices
    WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END AND (data::jsonb #>> '{orderPlanNumber}') = OLD.number;
    INSERT INTO g2b_order_plan_list_refresh VALUES (OLD.number, '', '');
    INSERT INTO g2b_order_plan_alias_refresh
    SELECT NEW.number UNION SELECT (query_data::jsonb #>> '{orderPlanLookup}') FROM notices
    WHERE (query_data::jsonb #>> '{orderPlanLookup}') IS NOT NULL
  AND CASE WHEN (data IS JSON) THEN jsonb_typeof(data::jsonb #> '{orderPlanNumber}') = 'string' END AND (data::jsonb #>> '{orderPlanNumber}') = NEW.number;
    INSERT INTO g2b_order_plan_list_refresh VALUES (NEW.number, '', '');
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_saved_key_update AFTER UPDATE OF number ON order_plans
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_saved_key_update();

-- order_plans의 변경 시 order_plan_list_saved_fields_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_saved_fields_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS NOT DISTINCT FROM NEW.number AND (OLD.query_data IS DISTINCT FROM NEW.query_data OR OLD.collected_at IS DISTINCT FROM NEW.collected_at) THEN
  INSERT INTO g2b_order_plan_list_refresh VALUES (NEW.number, '', '');
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_saved_fields_update AFTER UPDATE OF query_data, collected_at ON order_plans
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_saved_fields_update();

-- g2b_collection_attempts의 변경 시 order_plan_list_attempt_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.section = 'order-plans' THEN
  INSERT INTO g2b_order_plan_list_refresh
    SELECT COALESCE((SELECT plan_number FROM g2b_order_plan_aliases WHERE lookup_number = NEW.number), NEW.number),
      NEW.revision, NEW.opening_revision WHERE NEW.section = 'order-plans';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_attempt_insert();

-- g2b_collection_attempts의 변경 시 order_plan_list_attempt_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_attempt_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'order-plans' THEN
  INSERT INTO g2b_order_plan_list_refresh
    SELECT COALESCE((SELECT plan_number FROM g2b_order_plan_aliases WHERE lookup_number = OLD.number), OLD.number),
      OLD.revision, OLD.opening_revision WHERE OLD.section = 'order-plans';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_attempt_delete AFTER DELETE ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_attempt_delete();

-- g2b_collection_attempts의 변경 시 order_plan_list_attempt_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_attempt_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'order-plans' OR NEW.section = 'order-plans' THEN
  INSERT INTO g2b_order_plan_list_refresh
    SELECT COALESCE((SELECT plan_number FROM g2b_order_plan_aliases WHERE lookup_number = OLD.number), OLD.number),
      OLD.revision, OLD.opening_revision WHERE OLD.section = 'order-plans';
    INSERT INTO g2b_order_plan_list_refresh
    SELECT COALESCE((SELECT plan_number FROM g2b_order_plan_aliases WHERE lookup_number = NEW.number), NEW.number),
      NEW.revision, NEW.opening_revision WHERE NEW.section = 'order-plans';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_attempt_update AFTER UPDATE OF id, section, number, revision, opening_revision ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_attempt_update();

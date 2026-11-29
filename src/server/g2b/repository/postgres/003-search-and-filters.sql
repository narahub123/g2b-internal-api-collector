-- 문자열을 검색 단위의 길이로 나누고 같은 조각은 한 번만 반환한다.
CREATE FUNCTION g2b_projection_grams(input text, width integer) RETURNS SETOF text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT DISTINCT substr(input, position, width)
  FROM generate_series(1, length(input) - width + 1) AS position;
$$;

-- contracts의 변경 시 contract_list_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.query_data::jsonb #>> '{fields,businesses}') IS DISTINCT FROM (NEW.query_data::jsonb #>> '{fields,businesses}') THEN
  UPDATE g2b_contract_list_businesses SET uses = uses - 1
      WHERE pair IN (SELECT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.query_data::jsonb #> '{fields,businesses}') b);
      DELETE FROM g2b_contract_list_businesses WHERE uses = 0;
    INSERT INTO g2b_contract_list_businesses(pair, uses)
    SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')), 1 FROM g2b_projection_array(NEW.query_data::jsonb #> '{fields,businesses}') b WHERE TRUE
    ON CONFLICT(pair) DO UPDATE SET uses = g2b_contract_list_businesses.uses + excluded.uses;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_business_update AFTER UPDATE OF query_data ON contracts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_business_update();

-- contract_requests의 변경 시 contract_request_list_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.data::jsonb #>> '{detail,prcmBsneAreaNm}') IS DISTINCT FROM (NEW.data::jsonb #>> '{detail,prcmBsneAreaNm}') THEN
  UPDATE g2b_contract_request_list_businesses SET uses = uses - 1
      WHERE jsonb_typeof(OLD.data::jsonb #> '{detail,prcmBsneAreaNm}') = 'string' AND label = (OLD.data::jsonb #>> '{detail,prcmBsneAreaNm}');
      DELETE FROM g2b_contract_request_list_businesses WHERE uses = 0;
    INSERT INTO g2b_contract_request_list_businesses(label, uses)
    SELECT (NEW.data::jsonb #>> '{detail,prcmBsneAreaNm}'), 1 WHERE jsonb_typeof(NEW.data::jsonb #> '{detail,prcmBsneAreaNm}') = 'string'
    ON CONFLICT(label) DO UPDATE SET uses = g2b_contract_request_list_businesses.uses + excluded.uses;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_business_update AFTER UPDATE OF data ON contract_requests
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_business_update();

-- prior_specs의 변경 시 prior_spec_list_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.query_data::jsonb #>> '{fields,businesses}') IS DISTINCT FROM (NEW.query_data::jsonb #>> '{fields,businesses}') THEN
  UPDATE g2b_prior_spec_list_businesses SET uses = uses - 1
      WHERE pair IN (SELECT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.query_data::jsonb #> '{fields,businesses}') b);
      DELETE FROM g2b_prior_spec_list_businesses WHERE uses = 0;
    INSERT INTO g2b_prior_spec_list_businesses(pair, uses)
    SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')), 1 FROM g2b_projection_array(NEW.query_data::jsonb #> '{fields,businesses}') b WHERE TRUE
    ON CONFLICT(pair) DO UPDATE SET uses = g2b_prior_spec_list_businesses.uses + excluded.uses;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_business_update AFTER UPDATE OF query_data ON prior_specs
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_business_update();

-- g2b_opening_result_list의 변경 시 opening_result_list_business_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_business_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.collected_at IS NOT NULL THEN
  INSERT INTO g2b_opening_result_list_businesses(pair, uses)
      SELECT pair, 1 FROM (SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) AS pair FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE NEW.collected_at IS NOT NULL) WHERE TRUE
      ON CONFLICT(pair) DO UPDATE SET uses = g2b_opening_result_list_businesses.uses + 1;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_business_insert AFTER INSERT ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_business_insert();

-- g2b_opening_result_list의 변경 시 opening_result_list_business_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_business_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.collected_at IS NOT NULL THEN
  UPDATE g2b_opening_result_list_businesses SET uses = uses - 1 WHERE pair IN (SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) AS pair FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b
    WHERE OLD.collected_at IS NOT NULL);
    DELETE FROM g2b_opening_result_list_businesses WHERE uses = 0;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_business_delete AFTER DELETE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_business_delete();

-- g2b_opening_result_list의 변경 시 opening_result_list_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.collected_at IS NULL) <> (NEW.collected_at IS NULL)
    OR (NEW.collected_at IS NOT NULL
      AND (OLD.fields::jsonb #>> '{businesses}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{businesses}')) THEN
  UPDATE g2b_opening_result_list_businesses SET uses = uses - 1 WHERE pair IN (SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) AS pair FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b
    WHERE OLD.collected_at IS NOT NULL EXCEPT SELECT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE NEW.collected_at IS NOT NULL);
    DELETE FROM g2b_opening_result_list_businesses WHERE uses = 0;
    INSERT INTO g2b_opening_result_list_businesses(pair, uses)
      SELECT pair, 1 FROM (SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) AS pair FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE NEW.collected_at IS NOT NULL EXCEPT SELECT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b
    WHERE OLD.collected_at IS NOT NULL) WHERE TRUE
      ON CONFLICT(pair) DO UPDATE SET uses = g2b_opening_result_list_businesses.uses + 1;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_business_update AFTER UPDATE OF collected_at, fields ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_business_update();

-- order_plans의 변경 시 order_plan_list_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF g2b_projection_json_array((OLD.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCd}'), (OLD.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCdNm}')) IS DISTINCT FROM g2b_projection_json_array((NEW.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCd}'), (NEW.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCdNm}')) THEN
  UPDATE g2b_order_plan_list_businesses SET uses = uses - 1 WHERE pair = g2b_projection_json_array((OLD.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCd}'), (OLD.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCdNm}'));
      DELETE FROM g2b_order_plan_list_businesses WHERE uses = 0;
    INSERT INTO g2b_order_plan_list_businesses VALUES (g2b_projection_json_array((NEW.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCd}'), (NEW.data::jsonb #>> '{payload,dlOderPlanM,prcmBsneSeCdNm}')), 1)
    ON CONFLICT(pair) DO UPDATE SET uses = g2b_order_plan_list_businesses.uses + 1;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_business_update AFTER UPDATE OF data ON order_plans
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_business_update();

-- g2b_notice_list의 변경 시 notice_list_number_grams_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_number_grams_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 1, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_number_grams_insert AFTER INSERT ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_number_grams_insert();

-- g2b_notice_list의 변경 시 notice_list_number_grams_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_number_grams_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 1 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_number_grams_delete AFTER DELETE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_number_grams_delete();

-- g2b_notice_list의 변경 시 notice_list_number_grams_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_number_grams_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision THEN
  DELETE FROM g2b_number_search_grams WHERE section = 1 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 1, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_number_grams_update AFTER UPDATE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_number_grams_update();

-- g2b_notice_list의 변경 시 notice_list_name_grams_3_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_name_grams_3_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 1, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{searchTitle}') AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_name_grams_3_insert AFTER INSERT ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_name_grams_3_insert();

-- g2b_notice_list의 변경 시 notice_list_name_grams_3_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_name_grams_3_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 1 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_name_grams_3_delete AFTER DELETE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_name_grams_3_delete();

-- g2b_notice_list의 변경 시 notice_list_name_grams_3_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_name_grams_3_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{searchTitle}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{searchTitle}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 1 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 1, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{searchTitle}') AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_name_grams_3_update AFTER UPDATE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_name_grams_3_update();

-- g2b_notice_list의 변경 시 notice_list_name_grams_4_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_name_grams_4_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 1, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_name_grams_4_insert AFTER INSERT ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_name_grams_4_insert();

-- g2b_notice_list의 변경 시 notice_list_name_grams_4_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_name_grams_4_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 1 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_name_grams_4_delete AFTER DELETE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_name_grams_4_delete();

-- g2b_notice_list의 변경 시 notice_list_name_grams_4_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_name_grams_4_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{agencies}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{agencies}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 1 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 1, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_name_grams_4_update AFTER UPDATE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_name_grams_4_update();

-- g2b_order_plan_list의 변경 시 order_plan_list_number_grams_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_number_grams_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 2, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number) AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_number_grams_insert AFTER INSERT ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_number_grams_insert();

-- g2b_order_plan_list의 변경 시 order_plan_list_number_grams_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_number_grams_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 2 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_number_grams_delete AFTER DELETE ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_number_grams_delete();

-- g2b_order_plan_list의 변경 시 order_plan_list_number_grams_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_number_grams_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision THEN
  DELETE FROM g2b_number_search_grams WHERE section = 2 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 2, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number) AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_number_grams_update AFTER UPDATE ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_number_grams_update();

-- g2b_order_plan_list의 변경 시 order_plan_list_name_grams_3_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_name_grams_3_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 2, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_name_grams_3_insert AFTER INSERT ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_name_grams_3_insert();

-- g2b_order_plan_list의 변경 시 order_plan_list_name_grams_3_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_name_grams_3_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 2 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_name_grams_3_delete AFTER DELETE ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_name_grams_3_delete();

-- g2b_order_plan_list의 변경 시 order_plan_list_name_grams_3_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_name_grams_3_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.sortTitle IS DISTINCT FROM NEW.sortTitle THEN
  DELETE FROM g2b_number_search_grams WHERE section = 2 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 2, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_name_grams_3_update AFTER UPDATE ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_name_grams_3_update();

-- g2b_order_plan_list의 변경 시 order_plan_list_name_grams_4_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_name_grams_4_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 2, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.agency AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_name_grams_4_insert AFTER INSERT ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_name_grams_4_insert();

-- g2b_order_plan_list의 변경 시 order_plan_list_name_grams_4_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_name_grams_4_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 2 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_name_grams_4_delete AFTER DELETE ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_name_grams_4_delete();

-- g2b_order_plan_list의 변경 시 order_plan_list_name_grams_4_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_order_plan_list_name_grams_4_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.agency IS DISTINCT FROM NEW.agency THEN
  DELETE FROM g2b_number_search_grams WHERE section = 2 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 2, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.agency AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_order_plan_list_name_grams_4_update AFTER UPDATE ON g2b_order_plan_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_order_plan_list_name_grams_4_update();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_number_grams_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_number_grams_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 3, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{receipt}')) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_number_grams_insert AFTER INSERT ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_number_grams_insert();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_number_grams_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_number_grams_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 3 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_number_grams_delete AFTER DELETE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_number_grams_delete();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_number_grams_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_number_grams_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR (OLD.fields::jsonb #>> '{receipt}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{receipt}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 3 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 3, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{receipt}')) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_number_grams_update AFTER UPDATE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_number_grams_update();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_name_grams_3_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_name_grams_3_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 3, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_name_grams_3_insert AFTER INSERT ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_name_grams_3_insert();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_name_grams_3_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_name_grams_3_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 3 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_name_grams_3_delete AFTER DELETE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_name_grams_3_delete();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_name_grams_3_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_name_grams_3_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.sortTitle IS DISTINCT FROM NEW.sortTitle THEN
  DELETE FROM g2b_number_search_grams WHERE section = 3 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 3, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_name_grams_3_update AFTER UPDATE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_name_grams_3_update();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_name_grams_4_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_name_grams_4_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 3, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_name_grams_4_insert AFTER INSERT ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_name_grams_4_insert();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_name_grams_4_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_name_grams_4_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 3 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_name_grams_4_delete AFTER DELETE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_name_grams_4_delete();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_name_grams_4_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_name_grams_4_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{agencies}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{agencies}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 3 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 3, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_name_grams_4_update AFTER UPDATE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_name_grams_4_update();

-- g2b_opening_result_list의 변경 시 opening_result_list_number_grams_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_number_grams_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 4, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{receipt}')) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_number_grams_insert AFTER INSERT ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_number_grams_insert();

-- g2b_opening_result_list의 변경 시 opening_result_list_number_grams_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_number_grams_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 4 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_number_grams_delete AFTER DELETE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_number_grams_delete();

-- g2b_opening_result_list의 변경 시 opening_result_list_number_grams_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_number_grams_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR (OLD.fields::jsonb #>> '{receipt}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{receipt}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 4 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 4, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{receipt}')) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_number_grams_update AFTER UPDATE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_number_grams_update();

-- g2b_opening_result_list의 변경 시 opening_result_list_name_grams_3_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_name_grams_3_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 4, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_name_grams_3_insert AFTER INSERT ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_name_grams_3_insert();

-- g2b_opening_result_list의 변경 시 opening_result_list_name_grams_3_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_name_grams_3_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 4 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_name_grams_3_delete AFTER DELETE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_name_grams_3_delete();

-- g2b_opening_result_list의 변경 시 opening_result_list_name_grams_3_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_name_grams_3_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.sortTitle IS DISTINCT FROM NEW.sortTitle THEN
  DELETE FROM g2b_number_search_grams WHERE section = 4 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 4, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_name_grams_3_update AFTER UPDATE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_name_grams_3_update();

-- g2b_opening_result_list의 변경 시 opening_result_list_name_grams_4_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_name_grams_4_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 4, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_name_grams_4_insert AFTER INSERT ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_name_grams_4_insert();

-- g2b_opening_result_list의 변경 시 opening_result_list_name_grams_4_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_name_grams_4_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 4 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_name_grams_4_delete AFTER DELETE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_name_grams_4_delete();

-- g2b_opening_result_list의 변경 시 opening_result_list_name_grams_4_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_name_grams_4_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{agencies}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{agencies}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 4 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 4, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_name_grams_4_update AFTER UPDATE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_name_grams_4_update();

-- g2b_contract_request_list의 변경 시 contract_request_list_number_grams_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_number_grams_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.receipt) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_number_grams_insert AFTER INSERT ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_number_grams_insert();

-- g2b_contract_request_list의 변경 시 contract_request_list_number_grams_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_number_grams_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_number_grams_delete AFTER DELETE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_number_grams_delete();

-- g2b_contract_request_list의 변경 시 contract_request_list_number_grams_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_number_grams_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR OLD.receipt IS DISTINCT FROM NEW.receipt THEN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.receipt) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_number_grams_update AFTER UPDATE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_number_grams_update();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_3_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_3_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_3_insert AFTER INSERT ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_3_insert();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_3_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_3_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_3_delete AFTER DELETE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_3_delete();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_3_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_3_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.sortTitle IS DISTINCT FROM NEW.sortTitle THEN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_3_update AFTER UPDATE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_3_update();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_4_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_4_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.agency AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_4_insert AFTER INSERT ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_4_insert();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_4_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_4_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_4_delete AFTER DELETE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_4_delete();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_4_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_4_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.agency IS DISTINCT FROM NEW.agency THEN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.agency AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_4_update AFTER UPDATE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_4_update();

-- g2b_contract_list의 변경 시 contract_list_number_grams_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_number_grams_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 6, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{receipt}')) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_number_grams_insert AFTER INSERT ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_number_grams_insert();

-- g2b_contract_list의 변경 시 contract_list_number_grams_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_number_grams_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 6 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_number_grams_delete AFTER DELETE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_number_grams_delete();

-- g2b_contract_list의 변경 시 contract_list_number_grams_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_number_grams_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR (OLD.fields::jsonb #>> '{receipt}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{receipt}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 6 AND source IN (1, 2)
    AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 6, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 1 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, lower(NEW.number || NEW.revision) AS value  UNION ALL SELECT 2, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, (NEW.fields::jsonb #>> '{receipt}')) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_number_grams_update AFTER UPDATE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_number_grams_update();

-- g2b_contract_list의 변경 시 contract_list_name_grams_3_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_name_grams_3_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 6, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_name_grams_3_insert AFTER INSERT ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_name_grams_3_insert();

-- g2b_contract_list의 변경 시 contract_list_name_grams_3_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_name_grams_3_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 6 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_name_grams_3_delete AFTER DELETE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_name_grams_3_delete();

-- g2b_contract_list의 변경 시 contract_list_name_grams_3_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_name_grams_3_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR OLD.sortTitle IS DISTINCT FROM NEW.sortTitle THEN
  DELETE FROM g2b_number_search_grams WHERE section = 6 AND source = 3
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 6, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 3 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, NEW.sortTitle AS value) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_name_grams_3_update AFTER UPDATE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_name_grams_3_update();

-- g2b_contract_list의 변경 시 contract_list_name_grams_4_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_name_grams_4_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 6, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_name_grams_4_insert AFTER INSERT ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_name_grams_4_insert();

-- g2b_contract_list의 변경 시 contract_list_name_grams_4_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_name_grams_4_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 6 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_name_grams_4_delete AFTER DELETE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_name_grams_4_delete();

-- g2b_contract_list의 변경 시 contract_list_name_grams_4_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_name_grams_4_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{agencies}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{agencies}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 6 AND source = 4
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 6, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 4 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{agencies}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_name_grams_4_update AFTER UPDATE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_name_grams_4_update();

-- g2b_notice_list의 변경 시 notice_region_keys_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_region_keys_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_notice_region_keys
    SELECT 0, '', NEW.number, NEW.revision, NEW.opening_revision
      WHERE (NEW.fields::jsonb #>> '{unrestrictedRegion}') IN ('1', 'true')
    UNION
    SELECT 1, entry.value, NEW.number, NEW.revision, NEW.opening_revision  FROM g2b_projection_array(NEW.fields::jsonb #> '{regions}') entry WHERE entry.kind = 'string';
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_region_keys_insert AFTER INSERT ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_region_keys_insert();

-- g2b_notice_list의 변경 시 notice_region_keys_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_region_keys_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_notice_region_keys WHERE number = OLD.number
  AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_region_keys_delete AFTER DELETE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_region_keys_delete();

-- g2b_notice_list의 변경 시 notice_region_keys_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_region_keys_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{regions}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{regions}')
      OR (OLD.fields::jsonb #>> '{unrestrictedRegion}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{unrestrictedRegion}') THEN
  DELETE FROM g2b_notice_region_keys WHERE number = OLD.number
  AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_notice_region_keys
    SELECT 0, '', NEW.number, NEW.revision, NEW.opening_revision
      WHERE (NEW.fields::jsonb #>> '{unrestrictedRegion}') IN ('1', 'true')
    UNION
    SELECT 1, entry.value, NEW.number, NEW.revision, NEW.opening_revision  FROM g2b_projection_array(NEW.fields::jsonb #> '{regions}') entry WHERE entry.kind = 'string';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_region_keys_update AFTER UPDATE ON g2b_notice_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_region_keys_update();

-- g2b_opening_result_list의 변경 시 opening_result_list_filter_business_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_filter_business_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_list_business_keys
    SELECT 'opening-results', COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), NEW.number, NEW.revision, NEW.opening_revision
    FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE TRUE AND COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) IS NOT NULL
    ON CONFLICT(section, business, number, revision, opening_revision) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_filter_business_insert AFTER INSERT ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_filter_business_insert();

-- g2b_opening_result_list의 변경 시 opening_result_list_filter_business_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_filter_business_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_list_business_keys
    WHERE section = 'opening-results' AND number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND TRUE
      AND business IN (SELECT COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_filter_business_delete AFTER DELETE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_filter_business_delete();

-- g2b_opening_result_list의 변경 시 opening_result_list_filter_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_filter_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.fields::jsonb #>> '{businesses}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{businesses}')
        OR OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
        OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR (TRUE) IS DISTINCT FROM (TRUE) THEN
  DELETE FROM g2b_list_business_keys
    WHERE section = 'opening-results' AND number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND TRUE
      AND business IN (SELECT COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b); INSERT INTO g2b_list_business_keys
    SELECT 'opening-results', COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), NEW.number, NEW.revision, NEW.opening_revision
    FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE TRUE AND COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) IS NOT NULL
    ON CONFLICT(section, business, number, revision, opening_revision) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_filter_business_update AFTER UPDATE ON g2b_opening_result_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_filter_business_update();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_filter_business_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_filter_business_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_list_business_keys
    SELECT 'prior-specs', COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), NEW.number, NEW.revision, NEW.opening_revision
    FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE NEW.visible = 1 AND COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) IS NOT NULL
    ON CONFLICT(section, business, number, revision, opening_revision) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_filter_business_insert AFTER INSERT ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_filter_business_insert();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_filter_business_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_filter_business_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_list_business_keys
    WHERE section = 'prior-specs' AND number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND OLD.visible = 1
      AND business IN (SELECT COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_filter_business_delete AFTER DELETE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_filter_business_delete();

-- g2b_prior_spec_list의 변경 시 prior_spec_list_filter_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_filter_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.fields::jsonb #>> '{businesses}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{businesses}')
        OR OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
        OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR (OLD.visible = 1) IS DISTINCT FROM (NEW.visible = 1) THEN
  DELETE FROM g2b_list_business_keys
    WHERE section = 'prior-specs' AND number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND OLD.visible = 1
      AND business IN (SELECT COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b); INSERT INTO g2b_list_business_keys
    SELECT 'prior-specs', COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), NEW.number, NEW.revision, NEW.opening_revision
    FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE NEW.visible = 1 AND COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) IS NOT NULL
    ON CONFLICT(section, business, number, revision, opening_revision) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_filter_business_update AFTER UPDATE ON g2b_prior_spec_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_filter_business_update();

-- g2b_contract_list의 변경 시 contract_list_filter_business_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_filter_business_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_list_business_keys
    SELECT 'contracts', COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), NEW.number, NEW.revision, NEW.opening_revision
    FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE TRUE AND COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) IS NOT NULL
    ON CONFLICT(section, business, number, revision, opening_revision) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_filter_business_insert AFTER INSERT ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_filter_business_insert();

-- g2b_contract_list의 변경 시 contract_list_filter_business_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_filter_business_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_list_business_keys
    WHERE section = 'contracts' AND number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND TRUE
      AND business IN (SELECT COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_filter_business_delete AFTER DELETE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_filter_business_delete();

-- g2b_contract_list의 변경 시 contract_list_filter_business_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_list_filter_business_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.fields::jsonb #>> '{businesses}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{businesses}')
        OR OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
        OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision OR (TRUE) IS DISTINCT FROM (TRUE) THEN
  DELETE FROM g2b_list_business_keys
    WHERE section = 'contracts' AND number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND TRUE
      AND business IN (SELECT COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.fields::jsonb #> '{businesses}') b); INSERT INTO g2b_list_business_keys
    SELECT 'contracts', COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), NEW.number, NEW.revision, NEW.opening_revision
    FROM g2b_projection_array(NEW.fields::jsonb #> '{businesses}') b
    WHERE TRUE AND COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')) IS NOT NULL
    ON CONFLICT(section, business, number, revision, opening_revision) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_list_filter_business_update AFTER UPDATE ON g2b_contract_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_list_filter_business_update();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_5_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_5_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 5 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{names}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_5_insert AFTER INSERT ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_5_insert();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_5_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_5_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source = 5
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_5_delete AFTER DELETE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_5_delete();

-- g2b_contract_request_list의 변경 시 contract_request_list_name_grams_5_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_name_grams_5_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{names}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{names}') THEN
  DELETE FROM g2b_number_search_grams WHERE section = 5 AND source = 5
      AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision; INSERT INTO g2b_number_search_grams
    SELECT 5, source, gram, number, revision, opening_revision
    FROM (SELECT DISTINCT source, gram, number, revision, opening_revision
      FROM (SELECT 5 AS source, NEW.number AS number, NEW.revision AS revision, NEW.opening_revision AS opening_revision, entry.value AS value FROM g2b_projection_array(NEW.fields::jsonb #> '{names}') entry) AS input
      CROSS JOIN LATERAL g2b_projection_grams(input.value, 3) AS gram);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_name_grams_5_update AFTER UPDATE ON g2b_contract_request_list
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_name_grams_5_update();

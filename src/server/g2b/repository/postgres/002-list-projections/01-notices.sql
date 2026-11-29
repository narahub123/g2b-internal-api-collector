-- g2b_notice_list_refresh의 변경 시 notice_list_refresh_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_notice_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, n.collected_at, COALESCE(((n.query_data::jsonb #>> '{mock}') IN ('1', 'true'))::integer, 0),
  (n.query_data::jsonb #>> '{fields}'), (n.query_data::jsonb #>> '{fields,posted}'),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id
    FROM (SELECT 1) LEFT JOIN notices n ON NEW.opening_revision = '' AND n.number = NEW.number
      AND n.revision = NEW.revision AND (n.data IS JSON)
    WHERE n.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      is_mock = excluded.is_mock, fields = excluded.fields, posted = excluded.posted, latest_id = excluded.latest_id;
    DELETE FROM g2b_notice_list WHERE number = NEW.number AND revision = NEW.revision
      AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM notices WHERE NEW.opening_revision = '' AND number = NEW.number
        AND revision = NEW.revision AND (data IS JSON))
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;
CREATE TRIGGER g2b_notice_list_refresh_key INSTEAD OF INSERT ON g2b_notice_list_refresh
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_refresh_key();

-- notices의 변경 시 notice_list_saved_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_saved_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_notice_list_refresh
    SELECT NEW.number, NEW.revision, '';
    INSERT INTO g2b_notice_list_options (kind, value, total, visible)
    SELECT kind, value, 1, 1 * visible FROM (SELECT DISTINCT number, revision, 'region' AS kind, g2b_projection_json_quote(region.value) AS value, CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END AS visible
    FROM (SELECT NEW.number AS number, NEW.revision AS revision, NEW.data AS data, NEW.query_data AS query_data), g2b_projection_array(query_data::jsonb #> '{regionOptions}') region
    WHERE CASE WHEN (data IS JSON) THEN (data::jsonb #>> '{payload,dmItemMap,rgnLmtYn}') = 'Y' END
    UNION ALL
    SELECT number, revision, 'business', g2b_projection_json_array(COALESCE((data::jsonb #>> '{payload,dlUntyBidPbancM,prcmBsneSeCd}'), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeCd}')), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeNm}')), CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END
    FROM (SELECT NEW.number AS number, NEW.revision AS revision, NEW.data AS data, NEW.query_data AS query_data) WHERE (data IS JSON)) WHERE TRUE
    ON CONFLICT(kind, value) DO UPDATE SET total = g2b_notice_list_options.total + excluded.total, visible = g2b_notice_list_options.visible + excluded.visible;
    DELETE FROM g2b_notice_list_options WHERE total = 0;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_saved_insert AFTER INSERT ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_saved_insert();

-- notices의 변경 시 notice_list_saved_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_saved_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_notice_list_refresh
    SELECT OLD.number, OLD.revision, '';
    INSERT INTO g2b_notice_list_options (kind, value, total, visible)
    SELECT kind, value, -1, -1 * visible FROM (SELECT DISTINCT number, revision, 'region' AS kind, g2b_projection_json_quote(region.value) AS value, CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END AS visible
    FROM (SELECT OLD.number AS number, OLD.revision AS revision, OLD.data AS data, OLD.query_data AS query_data), g2b_projection_array(query_data::jsonb #> '{regionOptions}') region
    WHERE CASE WHEN (data IS JSON) THEN (data::jsonb #>> '{payload,dmItemMap,rgnLmtYn}') = 'Y' END
    UNION ALL
    SELECT number, revision, 'business', g2b_projection_json_array(COALESCE((data::jsonb #>> '{payload,dlUntyBidPbancM,prcmBsneSeCd}'), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeCd}')), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeNm}')), CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END
    FROM (SELECT OLD.number AS number, OLD.revision AS revision, OLD.data AS data, OLD.query_data AS query_data) WHERE (data IS JSON)) WHERE TRUE
    ON CONFLICT(kind, value) DO UPDATE SET total = g2b_notice_list_options.total + excluded.total, visible = g2b_notice_list_options.visible + excluded.visible;
    DELETE FROM g2b_notice_list_options WHERE total = 0;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_saved_delete AFTER DELETE ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_saved_delete();

-- notices의 변경 시 notice_list_saved_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_saved_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_notice_list_refresh SELECT OLD.number, OLD.revision, ''
      WHERE OLD.number <> NEW.number OR OLD.revision <> NEW.revision;
    INSERT INTO g2b_notice_list_refresh
    SELECT NEW.number, NEW.revision, '';
    INSERT INTO g2b_notice_list_options (kind, value, total, visible)
    SELECT kind, value, -1, -1 * visible FROM (SELECT DISTINCT number, revision, 'region' AS kind, g2b_projection_json_quote(region.value) AS value, CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END AS visible
    FROM (SELECT OLD.number AS number, OLD.revision AS revision, OLD.data AS data, OLD.query_data AS query_data), g2b_projection_array(query_data::jsonb #> '{regionOptions}') region
    WHERE CASE WHEN (data IS JSON) THEN (data::jsonb #>> '{payload,dmItemMap,rgnLmtYn}') = 'Y' END
    UNION ALL
    SELECT number, revision, 'business', g2b_projection_json_array(COALESCE((data::jsonb #>> '{payload,dlUntyBidPbancM,prcmBsneSeCd}'), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeCd}')), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeNm}')), CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END
    FROM (SELECT OLD.number AS number, OLD.revision AS revision, OLD.data AS data, OLD.query_data AS query_data) WHERE (data IS JSON)) WHERE TRUE
    ON CONFLICT(kind, value) DO UPDATE SET total = g2b_notice_list_options.total + excluded.total, visible = g2b_notice_list_options.visible + excluded.visible;
    DELETE FROM g2b_notice_list_options WHERE total = 0;
    INSERT INTO g2b_notice_list_options (kind, value, total, visible)
    SELECT kind, value, 1, 1 * visible FROM (SELECT DISTINCT number, revision, 'region' AS kind, g2b_projection_json_quote(region.value) AS value, CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END AS visible
    FROM (SELECT NEW.number AS number, NEW.revision AS revision, NEW.data AS data, NEW.query_data AS query_data), g2b_projection_array(query_data::jsonb #> '{regionOptions}') region
    WHERE CASE WHEN (data IS JSON) THEN (data::jsonb #>> '{payload,dmItemMap,rgnLmtYn}') = 'Y' END
    UNION ALL
    SELECT number, revision, 'business', g2b_projection_json_array(COALESCE((data::jsonb #>> '{payload,dlUntyBidPbancM,prcmBsneSeCd}'), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeCd}')), (data::jsonb #>> '{payload,dmItemMap,prcmBsneSeNm}')), CASE WHEN (query_data::jsonb #>> '{mock}') IN ('0', 'false') THEN 1 ELSE 0 END
    FROM (SELECT NEW.number AS number, NEW.revision AS revision, NEW.data AS data, NEW.query_data AS query_data) WHERE (data IS JSON)) WHERE TRUE
    ON CONFLICT(kind, value) DO UPDATE SET total = g2b_notice_list_options.total + excluded.total, visible = g2b_notice_list_options.visible + excluded.visible;
    DELETE FROM g2b_notice_list_options WHERE total = 0;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_saved_update AFTER UPDATE OF number, revision, data, query_data, collected_at ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_saved_update();

-- g2b_collection_attempts의 변경 시 notice_list_attempt_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.section = 'notices' THEN
  INSERT INTO g2b_notice_list_refresh
    SELECT NEW.number, NEW.revision, NEW.opening_revision WHERE NEW.section = 'notices';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_attempt_insert();

-- g2b_collection_attempts의 변경 시 notice_list_attempt_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_attempt_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'notices' THEN
  INSERT INTO g2b_notice_list_refresh
    SELECT OLD.number, OLD.revision, OLD.opening_revision WHERE OLD.section = 'notices';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_attempt_delete AFTER DELETE ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_attempt_delete();

-- g2b_collection_attempts의 변경 시 notice_list_attempt_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_notice_list_attempt_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'notices' OR NEW.section = 'notices' THEN
  INSERT INTO g2b_notice_list_refresh
    SELECT OLD.number, OLD.revision, OLD.opening_revision WHERE OLD.section = 'notices';
    INSERT INTO g2b_notice_list_refresh
    SELECT NEW.number, NEW.revision, NEW.opening_revision WHERE NEW.section = 'notices';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_notice_list_attempt_update AFTER UPDATE OF id, section, number, revision, opening_revision ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_attempt_update();

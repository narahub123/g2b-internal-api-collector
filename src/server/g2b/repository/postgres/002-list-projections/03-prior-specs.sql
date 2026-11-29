-- g2b_prior_spec_list_refresh의 변경 시 prior_spec_list_refresh_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_prior_spec_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, c.collected_at, (c.query_data::jsonb #>> '{fields}'),
  (c.query_data::jsonb #>> '{fields,date}'), NULLIF((c.query_data::jsonb #>> '{searchTitle}'), ''),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'prior-specs' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id, (c.collected_at IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM g2b_prior_spec_unavailable_links WHERE spec_number = NEW.number
  ))::integer
    FROM (SELECT 1) LEFT JOIN prior_specs c ON NEW.revision = '' AND NEW.opening_revision = '' AND c.number = NEW.number
    WHERE c.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'prior-specs' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      fields = excluded.fields, sortDate = excluded.sortDate, sortTitle = excluded.sortTitle, latest_id = excluded.latest_id,
      visible = excluded.visible;
    DELETE FROM g2b_prior_spec_list WHERE number = NEW.number AND revision = NEW.revision
      AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM prior_specs WHERE NEW.revision = '' AND NEW.opening_revision = '' AND number = NEW.number)
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'prior-specs' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_refresh_key INSTEAD OF INSERT ON g2b_prior_spec_list_refresh
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_refresh_key();

-- prior_specs의 변경 시 prior_spec_list_saved_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_saved_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_prior_spec_list_refresh
    SELECT NEW.number, '', '';
    INSERT INTO g2b_prior_spec_list_businesses(pair, uses)
    SELECT DISTINCT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')), 1 FROM g2b_projection_array(NEW.query_data::jsonb #> '{fields,businesses}') b WHERE TRUE
    ON CONFLICT(pair) DO UPDATE SET uses = g2b_prior_spec_list_businesses.uses + excluded.uses;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_saved_insert AFTER INSERT ON prior_specs
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_saved_insert();

-- prior_specs의 변경 시 prior_spec_list_saved_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_saved_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_prior_spec_list_refresh
    SELECT OLD.number, '', '';
    UPDATE g2b_prior_spec_list_businesses SET uses = uses - 1
      WHERE pair IN (SELECT g2b_projection_json_array(COALESCE((b.value::jsonb #>> '{code}'), (b.value::jsonb #>> '{label}')), (b.value::jsonb #>> '{label}')) FROM g2b_projection_array(OLD.query_data::jsonb #> '{fields,businesses}') b);
      DELETE FROM g2b_prior_spec_list_businesses WHERE uses = 0;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_saved_delete AFTER DELETE ON prior_specs
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_saved_delete();

-- prior_specs의 변경 시 prior_spec_list_saved_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_saved_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number
    OR OLD.query_data IS DISTINCT FROM NEW.query_data OR OLD.collected_at IS DISTINCT FROM NEW.collected_at THEN
  INSERT INTO g2b_prior_spec_list_refresh SELECT OLD.number, '', ''
      WHERE OLD.number IS DISTINCT FROM NEW.number;
    INSERT INTO g2b_prior_spec_list_refresh
    SELECT NEW.number, '', '';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_saved_update AFTER UPDATE OF number, query_data, collected_at ON prior_specs
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_saved_update();

-- g2b_collection_attempts의 변경 시 prior_spec_list_attempt_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.section = 'prior-specs' THEN
  INSERT INTO g2b_prior_spec_list_refresh
    SELECT NEW.number, NEW.revision, NEW.opening_revision WHERE NEW.section = 'prior-specs';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_attempt_insert();

-- g2b_collection_attempts의 변경 시 prior_spec_list_attempt_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_attempt_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'prior-specs' THEN
  INSERT INTO g2b_prior_spec_list_refresh
    SELECT OLD.number, OLD.revision, OLD.opening_revision WHERE OLD.section = 'prior-specs';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_attempt_delete AFTER DELETE ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_attempt_delete();

-- g2b_collection_attempts의 변경 시 prior_spec_list_attempt_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_prior_spec_list_attempt_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'prior-specs' OR NEW.section = 'prior-specs' THEN
  INSERT INTO g2b_prior_spec_list_refresh
    SELECT OLD.number, OLD.revision, OLD.opening_revision WHERE OLD.section = 'prior-specs';
    INSERT INTO g2b_prior_spec_list_refresh
    SELECT NEW.number, NEW.revision, NEW.opening_revision WHERE NEW.section = 'prior-specs';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_prior_spec_list_attempt_update AFTER UPDATE OF id, section, number, revision, opening_revision ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_prior_spec_list_attempt_update();

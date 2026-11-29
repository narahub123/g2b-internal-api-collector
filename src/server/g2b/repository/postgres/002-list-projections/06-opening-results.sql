-- g2b_opening_result_list_refresh의 변경 시 opening_result_list_refresh_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_opening_result_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, c.collected_at, CASE WHEN c.query_data IS NULL THEN NULL ELSE
  ((c.query_data::jsonb -> 'fields') || jsonb_build_object(
    'businesses', COALESCE(
      CASE WHEN n.query_data::jsonb ->> 'linkedCode' IS NULL
        THEN NULLIF(c.query_data::jsonb -> 'singleBusiness', 'null'::jsonb) END,
      NULLIF(n.query_data::jsonb -> 'linkedBusiness', 'null'::jsonb),
      c.query_data::jsonb #> '{fields,businesses}'),
    'agencies', CASE WHEN jsonb_array_length(c.query_data::jsonb #> '{fields,agencies}') = 0
      AND COALESCE(n.query_data::jsonb ->> 'linkedAgency', '') <> '' THEN jsonb_build_array(n.query_data::jsonb ->> 'linkedAgency')
      ELSE c.query_data::jsonb #> '{fields,agencies}' END))::text END,
    (c.query_data::jsonb #>> '{fields,date}'),
  NULLIF(COALESCE((n.query_data::jsonb #>> '{openingSearchTitle}'), (c.query_data::jsonb #>> '{searchTitle}')), ''),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'opening-results' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id
    FROM (SELECT 1) LEFT JOIN opening_results c ON c.number = NEW.number AND c.revision = NEW.revision
      AND c.opening_revision = NEW.opening_revision
    LEFT JOIN notices n ON n.number = c.number AND n.revision = c.revision AND (n.data IS JSON)
    WHERE c.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'opening-results' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      fields = excluded.fields, sortDate = excluded.sortDate, sortTitle = excluded.sortTitle, latest_id = excluded.latest_id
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
CREATE TRIGGER g2b_opening_result_list_refresh_key INSTEAD OF INSERT ON g2b_opening_result_list_refresh
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_refresh_key();

-- opening_results의 변경 시 opening_result_list_saved_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_saved_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_opening_result_list_refresh SELECT NEW.number, NEW.revision, NEW.opening_revision
    ;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_saved_insert AFTER INSERT ON opening_results
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_saved_insert();

-- opening_results의 변경 시 opening_result_list_saved_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_saved_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_opening_result_list_refresh SELECT OLD.number, OLD.revision, OLD.opening_revision
    ;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_saved_delete AFTER DELETE ON opening_results
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_saved_delete();

-- opening_results의 변경 시 opening_result_list_saved_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_saved_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
    OR OLD.query_data IS DISTINCT FROM NEW.query_data OR OLD.collected_at IS DISTINCT FROM NEW.collected_at THEN
  INSERT INTO g2b_opening_result_list_refresh SELECT OLD.number, OLD.revision, OLD.opening_revision
      WHERE OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision;
    INSERT INTO g2b_opening_result_list_refresh SELECT NEW.number, NEW.revision, NEW.opening_revision
    ;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_saved_update AFTER UPDATE OF number, revision, opening_revision, query_data, collected_at ON opening_results
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_saved_update();

-- g2b_collection_attempts의 변경 시 opening_result_list_attempt_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.section = 'opening-results' THEN
  INSERT INTO g2b_opening_result_list_refresh SELECT NEW.number, NEW.revision, NEW.opening_revision
    WHERE NEW.section = 'opening-results';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_attempt_insert();

-- g2b_collection_attempts의 변경 시 opening_result_list_attempt_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_attempt_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'opening-results' THEN
  INSERT INTO g2b_opening_result_list_refresh SELECT OLD.number, OLD.revision, OLD.opening_revision
    WHERE OLD.section = 'opening-results';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_attempt_delete AFTER DELETE ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_attempt_delete();

-- g2b_collection_attempts의 변경 시 opening_result_list_attempt_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_opening_result_list_attempt_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'opening-results' OR NEW.section = 'opening-results' THEN
  INSERT INTO g2b_opening_result_list_refresh SELECT OLD.number, OLD.revision, OLD.opening_revision
    WHERE OLD.section = 'opening-results';
    INSERT INTO g2b_opening_result_list_refresh SELECT NEW.number, NEW.revision, NEW.opening_revision
    WHERE NEW.section = 'opening-results';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_opening_result_list_attempt_update AFTER UPDATE OF id, section, number, revision, opening_revision ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_opening_result_list_attempt_update();

-- g2b_contract_request_list_refresh의 변경 시 contract_request_list_refresh_key 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_contract_request_list
    SELECT NEW.number, NEW.revision, NEW.opening_revision, c.collected_at, (c.query_data::jsonb #>> '{fields}'),
  (c.query_data::jsonb #>> '{fields,written}'), NULLIF((c.query_data::jsonb #>> '{searchTitle}'), ''),
  (c.query_data::jsonb #>> '{fields,agency}'), (c.query_data::jsonb #>> '{fields,receipt}'),
      (SELECT id FROM g2b_collection_attempts WHERE section = 'contract-requests' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) AS latest_id
    FROM (SELECT 1) LEFT JOIN contract_requests c ON NEW.opening_revision = '' AND c.number = NEW.number AND c.revision = NEW.revision
    WHERE c.number IS NOT NULL OR (SELECT id FROM g2b_collection_attempts WHERE section = 'contract-requests' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision ORDER BY id DESC LIMIT 1) IS NOT NULL
    ON CONFLICT(number, revision, opening_revision) DO UPDATE SET collected_at = excluded.collected_at,
      fields = excluded.fields, written = excluded.written, sortTitle = excluded.sortTitle,
      agency = excluded.agency, receipt = excluded.receipt, latest_id = excluded.latest_id;
    DELETE FROM g2b_contract_request_list WHERE number = NEW.number AND revision = NEW.revision
      AND opening_revision = NEW.opening_revision
      AND NOT EXISTS (SELECT 1 FROM contract_requests WHERE NEW.opening_revision = '' AND number = NEW.number AND revision = NEW.revision)
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'contract-requests' AND number = NEW.number
        AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  RETURN NEW;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_refresh_key INSTEAD OF INSERT ON g2b_contract_request_list_refresh
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_refresh_key();

-- contract_requests의 변경 시 contract_request_list_saved_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_saved_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_contract_request_list_refresh
    SELECT NEW.number, NEW.revision, '';
    INSERT INTO g2b_contract_request_list_businesses(label, uses)
    SELECT (NEW.data::jsonb #>> '{detail,prcmBsneAreaNm}'), 1 WHERE jsonb_typeof(NEW.data::jsonb #> '{detail,prcmBsneAreaNm}') = 'string'
    ON CONFLICT(label) DO UPDATE SET uses = g2b_contract_request_list_businesses.uses + excluded.uses;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_saved_insert AFTER INSERT ON contract_requests
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_saved_insert();

-- contract_requests의 변경 시 contract_request_list_saved_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_saved_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_contract_request_list_refresh
    SELECT OLD.number, OLD.revision, '';
    UPDATE g2b_contract_request_list_businesses SET uses = uses - 1
      WHERE jsonb_typeof(OLD.data::jsonb #> '{detail,prcmBsneAreaNm}') = 'string' AND label = (OLD.data::jsonb #>> '{detail,prcmBsneAreaNm}');
      DELETE FROM g2b_contract_request_list_businesses WHERE uses = 0;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_saved_delete AFTER DELETE ON contract_requests
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_saved_delete();

-- contract_requests의 변경 시 contract_request_list_saved_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_saved_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
    OR OLD.query_data IS DISTINCT FROM NEW.query_data OR OLD.collected_at IS DISTINCT FROM NEW.collected_at THEN
  INSERT INTO g2b_contract_request_list_refresh SELECT OLD.number, OLD.revision, ''
      WHERE OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision;
    INSERT INTO g2b_contract_request_list_refresh
    SELECT NEW.number, NEW.revision, '';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_saved_update AFTER UPDATE OF number, revision, query_data, collected_at ON contract_requests
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_saved_update();

-- g2b_collection_attempts의 변경 시 contract_request_list_attempt_insert 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_attempt_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.section = 'contract-requests' THEN
  INSERT INTO g2b_contract_request_list_refresh
    SELECT NEW.number, NEW.revision, NEW.opening_revision WHERE NEW.section = 'contract-requests';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_attempt_insert();

-- g2b_collection_attempts의 변경 시 contract_request_list_attempt_delete 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_attempt_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'contract-requests' THEN
  INSERT INTO g2b_contract_request_list_refresh
    SELECT OLD.number, OLD.revision, OLD.opening_revision WHERE OLD.section = 'contract-requests';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_attempt_delete AFTER DELETE ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_attempt_delete();

-- g2b_collection_attempts의 변경 시 contract_request_list_attempt_update 갱신을 같은 트랜잭션에서 적용한다.
CREATE FUNCTION apply_g2b_contract_request_list_attempt_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.section = 'contract-requests' OR NEW.section = 'contract-requests' THEN
  INSERT INTO g2b_contract_request_list_refresh
    SELECT OLD.number, OLD.revision, OLD.opening_revision WHERE OLD.section = 'contract-requests';
    INSERT INTO g2b_contract_request_list_refresh
    SELECT NEW.number, NEW.revision, NEW.opening_revision WHERE NEW.section = 'contract-requests';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER g2b_contract_request_list_attempt_update AFTER UPDATE OF id, section, number, revision, opening_revision ON g2b_collection_attempts
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_contract_request_list_attempt_update();

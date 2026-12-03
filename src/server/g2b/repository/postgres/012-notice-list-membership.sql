-- 공고 목록의 존재 조건을 수집 이력 포인터에서 분리한다.
-- 잠금 이름은 저장소의 attemptLockName과 같은 공백 없는 JSON으로 만든다.
CREATE FUNCTION public.g2b_notice_list_lock_name(target_number text, target_revision text, target_opening text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT '["notices",' || to_json(target_number)::text || ',' || to_json(target_revision)::text
    || ',' || to_json(target_opening)::text || ']';
$$;

-- 신규 대상에도 잠금 행이 필요 없도록 수집 시작·정리와 같은 트랜잭션 잠금을 사용한다.
-- 이전 또는 새 대상이 없는 경우에는 해당 잠금을 건너뛴다.
CREATE FUNCTION public.g2b_notice_list_lock_keys(previous_name text, next_name text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  -- 같은 변경에 속한 잠금을 정해진 순서로 획득하기 위한 이름이다.
  lock_name text;
BEGIN
  -- 중복 이름을 한 번만 잠그고 키 이동 방향에 관계없이 같은 순서를 사용한다.
  FOR lock_name IN
    SELECT DISTINCT name COLLATE "C" FROM (VALUES (previous_name), (next_name)) AS keys(name)
    WHERE name IS NOT NULL ORDER BY 1
  LOOP
    -- 커밋이나 롤백 시까지 원본과 이력이 같은 키의 존재 여부를 동시에 변경하지 못하게 한다.
    PERFORM pg_advisory_xact_lock(hashtextextended(lock_name, 619071));
  END LOOP;
END;
$$;

-- 원본 키를 옮기면 기존 원본 갱신 트리거가 각 목록 행을 읽기 전에 두 대상의 잠금을 확보한다.
CREATE FUNCTION public.g2b_notice_list_lock_saved_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 이전 번호·차수와 새 번호·차수의 잠금을 함께 요청한다.
  PERFORM public.g2b_notice_list_lock_keys(
    public.g2b_notice_list_lock_name(OLD.number, OLD.revision, ''),
    public.g2b_notice_list_lock_name(NEW.number, NEW.revision, ''));
  -- 원본 행은 기존 쓰기 경로에 전달한다.
  RETURN NEW;
END;
$$;

-- 표시 데이터만 수정하는 일반 재수집에는 키 이동 트리거를 실행하지 않는다.
CREATE TRIGGER g2b_notice_list_lock_saved_move BEFORE UPDATE OF number, revision ON notices
  FOR EACH ROW WHEN ((OLD.number, OLD.revision) IS DISTINCT FROM (NEW.number, NEW.revision))
  EXECUTE FUNCTION public.g2b_notice_list_lock_saved_move();

-- 원본 변경 시 잠금 이후 상태로 표시 데이터를 만들고, 원본 없이 남은 이력은 미수집으로 유지한다.
CREATE OR REPLACE FUNCTION apply_g2b_notice_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 이전 트랜잭션의 원본·이력 변경이 끝난 뒤 다음 문장에서 존재 여부를 판정한다.
  PERFORM public.g2b_notice_list_lock_keys(NULL,
    public.g2b_notice_list_lock_name(NEW.number, NEW.revision, NEW.opening_revision));

  -- 유효한 원본에서 표시값을 계산하고 이력만 남은 경우에는 미수집 표시값을 준비한다.
  WITH desired AS MATERIALIZED (
    SELECT n.collected_at,
      COALESCE(((public.g2b_search_json(n.query_data) #>> '{mock}') IN ('1', 'true'))::integer, 0) AS is_mock,
      public.g2b_search_json(n.query_data) #>> '{fields}' AS fields,
      public.g2b_search_json(n.query_data) #>> '{fields,posted}' AS posted
    FROM (SELECT 1) AS target
    LEFT JOIN notices n ON NEW.opening_revision = '' AND n.number = NEW.number AND n.revision = NEW.revision
      AND (n.data IS JSON)
    WHERE n.number IS NOT NULL OR EXISTS (
      SELECT 1 FROM g2b_collection_attempts WHERE section = 'notices'
        AND number = NEW.number AND revision = NEW.revision AND opening_revision = NEW.opening_revision
    )
  )
  -- 잠금으로 보호된 기존 행과 값이 같으면 충돌 갱신의 행 잠금도 발생하지 않도록 삽입을 건너뛴다.
  INSERT INTO g2b_notice_list (number, revision, opening_revision, collected_at, is_mock, fields, posted)
  SELECT NEW.number, NEW.revision, NEW.opening_revision, desired.collected_at, desired.is_mock, desired.fields, desired.posted
  FROM desired
  WHERE NOT EXISTS (
    SELECT 1 FROM g2b_notice_list listed WHERE listed.number = NEW.number AND listed.revision = NEW.revision
      AND listed.opening_revision = NEW.opening_revision
      AND (listed.collected_at, listed.is_mock, listed.fields, listed.posted)
        IS NOT DISTINCT FROM (desired.collected_at, desired.is_mock, desired.fields, desired.posted)
  )
  ON CONFLICT (number, revision, opening_revision) DO UPDATE
  SET collected_at = excluded.collected_at, is_mock = excluded.is_mock, fields = excluded.fields, posted = excluded.posted;

  -- 원본과 이력이 모두 사라진 키만 삭제하여 검색 조각과 사전 집계를 함께 정리한다.
  DELETE FROM g2b_notice_list WHERE number = NEW.number AND revision = NEW.revision
    AND opening_revision = NEW.opening_revision
    AND NOT EXISTS (SELECT 1 FROM notices WHERE NEW.opening_revision = '' AND number = NEW.number
      AND revision = NEW.revision AND (data IS JSON))
    AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'notices' AND number = NEW.number
      AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  -- 갱신 요청이 반영되었음을 뷰의 삽입 호출부에 반환한다.
  RETURN NEW;
END;
$$;

-- 이력의 생성·삭제·이동은 목록 키의 존재만 유지하며 최신 이력은 조회에서 선택한다.
CREATE FUNCTION public.g2b_notice_list_apply_attempt_membership() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- 공고 이력이 사라진 대상의 잠금 이름이며 삭제나 공고 키 이동에서만 채운다.
  previous_name text;
  -- 공고 이력이 생긴 대상의 잠금 이름이며 삽입이나 공고 키 이동에서만 채운다.
  next_name text;
BEGIN
  -- 공고 이력의 이전 대상이 있는 경우 목록 삭제 후보로 기록한다.
  IF TG_OP <> 'INSERT' AND OLD.section = 'notices' THEN
    previous_name := public.g2b_notice_list_lock_name(OLD.number, OLD.revision, OLD.opening_revision);
  END IF;

  -- 공고 이력의 새 대상이 있는 경우 목록 생성 후보로 기록한다.
  IF TG_OP <> 'DELETE' AND NEW.section = 'notices' THEN
    next_name := public.g2b_notice_list_lock_name(NEW.number, NEW.revision, NEW.opening_revision);
  END IF;

  -- 수집 시작·정리와 원본 저장을 같은 잠금으로 직렬화한 뒤 최신 상태를 읽는다.
  PERFORM public.g2b_notice_list_lock_keys(previous_name, next_name);

  -- 수집된 행에는 유효한 원본이 있으므로 이력이 사라져도 유지한다.
  IF previous_name IS NOT NULL THEN
    -- 미수집 대상에 다른 이력이 남아 있으면 목록 행과 파생 집계를 그대로 둔다.
    DELETE FROM g2b_notice_list WHERE number = OLD.number AND revision = OLD.revision
      AND opening_revision = OLD.opening_revision AND collected_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM g2b_collection_attempts WHERE section = 'notices'
        AND number = OLD.number AND revision = OLD.revision AND opening_revision = OLD.opening_revision);
  END IF;

  -- 기존 행은 원본이나 이전 이력이 유지하므로 새 대상에 대해서만 미수집 행을 만든다.
  IF next_name IS NOT NULL THEN
    -- 키 잠금 안에서 행 부재를 확인해 반복 수집에서 충돌 갱신과 파생 트리거를 피한다.
    INSERT INTO g2b_notice_list (number, revision, opening_revision, is_mock)
    SELECT NEW.number, NEW.revision, NEW.opening_revision, 0
    WHERE NOT EXISTS (SELECT 1 FROM g2b_notice_list WHERE number = NEW.number
      AND revision = NEW.revision AND opening_revision = NEW.opening_revision);
  END IF;

  -- 이력 자체의 반환값을 변경하지 않는 후행 트리거다.
  RETURN NULL;
END;
$$;

-- 기존 공고 전용 트리거만 교체하고 상태·오류 또는 ID 변경은 목록 유지 대상에서 제외한다.
DROP TRIGGER g2b_notice_list_attempt_insert ON g2b_collection_attempts;
DROP TRIGGER g2b_notice_list_attempt_delete ON g2b_collection_attempts;
DROP TRIGGER g2b_notice_list_attempt_update ON g2b_collection_attempts;
CREATE TRIGGER g2b_notice_list_attempt_insert AFTER INSERT ON g2b_collection_attempts
  FOR EACH ROW WHEN (NEW.section = 'notices') EXECUTE FUNCTION public.g2b_notice_list_apply_attempt_membership();
CREATE TRIGGER g2b_notice_list_attempt_delete AFTER DELETE ON g2b_collection_attempts
  FOR EACH ROW WHEN (OLD.section = 'notices') EXECUTE FUNCTION public.g2b_notice_list_apply_attempt_membership();
CREATE TRIGGER g2b_notice_list_attempt_update AFTER UPDATE OF section, number, revision, opening_revision ON g2b_collection_attempts
  FOR EACH ROW WHEN ((OLD.section = 'notices' OR NEW.section = 'notices')
    AND (OLD.section, OLD.number, OLD.revision, OLD.opening_revision)
      IS DISTINCT FROM (NEW.section, NEW.number, NEW.revision, NEW.opening_revision))
  EXECUTE FUNCTION public.g2b_notice_list_apply_attempt_membership();

-- 이전 함수와 포인터 열만 제거하여 기존 목록 행, 인덱스 및 집계는 승계한다.
DROP FUNCTION apply_g2b_notice_list_attempt_insert();
DROP FUNCTION apply_g2b_notice_list_attempt_delete();
DROP FUNCTION apply_g2b_notice_list_attempt_update();
ALTER TABLE g2b_notice_list DROP COLUMN latest_id;

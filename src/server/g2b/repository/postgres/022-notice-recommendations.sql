-- 추천 결과는 사업자와 공고 차수를 기준으로 한 건만 저장하고 원본 삭제 시 함께 정리한다.
CREATE TABLE recommendation_results (
  business_id BIGINT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  revision TEXT NOT NULL,
  score INTEGER NOT NULL,
  evaluated_at TIMESTAMPTZ NOT NULL,
  recommended_at TIMESTAMPTZ NOT NULL,
  evaluation JSONB NOT NULL,
  PRIMARY KEY (business_id, number, revision),
  FOREIGN KEY (number, revision) REFERENCES notices(number, revision) ON DELETE CASCADE
);

-- 공고 차수 삭제와 사업자별 점수 순서에 사용할 인덱스를 준비한다.
CREATE INDEX recommendation_results_notice ON recommendation_results (number, revision);
CREATE INDEX recommendation_results_rank ON recommendation_results (business_id, score DESC, number, revision);

-- 미재수집 공고와 원본이 없는 목록 행에는 변경 번호를 부여하지 않는다.
ALTER TABLE notices ADD COLUMN change_version BIGINT;
ALTER TABLE g2b_notice_list ADD COLUMN change_version BIGINT;

-- 한 트랜잭션만 마지막 발급 번호를 변경하도록 관리 행을 하나로 제한한다.
CREATE TABLE g2b_notice_change_counter (
  singleton BOOLEAN PRIMARY KEY CHECK (singleton),
  last_version BIGINT NOT NULL CHECK (last_version >= 0)
);

-- 첫 정상 변경 공고에 1을 발급할 수 있도록 빈 기준값을 기록한다.
INSERT INTO g2b_notice_change_counter (singleton, last_version) VALUES (TRUE, 0);

-- 원본 변경 시 잠금 이후 상태로 표시 데이터를 만들고, 원본 없이 남은 이력은 미수집으로 유지한다.
CREATE OR REPLACE FUNCTION apply_g2b_notice_list_refresh_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 이전 트랜잭션의 원본·이력 변경이 끝난 뒤 다음 문장에서 존재 여부를 판정한다.
  PERFORM public.g2b_notice_list_lock_keys(NULL,
    public.g2b_notice_list_lock_name(NEW.number, NEW.revision, NEW.opening_revision));

  -- 유효한 원본에서 표시값을 계산하고 이력만 남은 경우에는 미수집 표시값을 준비한다.
  WITH desired AS MATERIALIZED (
    SELECT n.collected_at, n.change_version,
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
  INSERT INTO g2b_notice_list (number, revision, opening_revision, collected_at, is_mock, fields, posted, change_version)
  SELECT NEW.number, NEW.revision, NEW.opening_revision, desired.collected_at, desired.is_mock, desired.fields, desired.posted,
    desired.change_version
  FROM desired
  WHERE NOT EXISTS (
    SELECT 1 FROM g2b_notice_list listed WHERE listed.number = NEW.number AND listed.revision = NEW.revision
      AND listed.opening_revision = NEW.opening_revision
      AND (listed.collected_at, listed.is_mock, listed.fields, listed.posted, listed.change_version)
        IS NOT DISTINCT FROM (desired.collected_at, desired.is_mock, desired.fields, desired.posted, desired.change_version)
  )
  ON CONFLICT (number, revision, opening_revision) DO UPDATE
  SET collected_at = excluded.collected_at, is_mock = excluded.is_mock, fields = excluded.fields, posted = excluded.posted,
    change_version = excluded.change_version;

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

-- 원본의 변경 번호만 갱신하는 경우에도 현재 목록과 같은 값을 유지한다.
CREATE OR REPLACE TRIGGER g2b_notice_list_saved_update
AFTER UPDATE OF number, revision, data, query_data, collected_at, change_version ON notices
  FOR EACH ROW EXECUTE FUNCTION apply_g2b_notice_list_saved_update();

-- 목록 생성 시 기존 지역 키와 함께 참가가능지역 코드 키를 삽입한다.
CREATE OR REPLACE FUNCTION apply_g2b_notice_region_keys_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO g2b_notice_region_keys
    SELECT 0, '', NEW.number, NEW.revision, NEW.opening_revision
      WHERE (NEW.fields::jsonb #>> '{unrestrictedRegion}') IN ('1', 'true')
    UNION
    SELECT 1, entry.value, NEW.number, NEW.revision, NEW.opening_revision  FROM g2b_projection_array(NEW.fields::jsonb #> '{regions}') entry WHERE entry.kind = 'string'
    UNION
    -- 가공이 완료된 참가가능지역 코드만 기존 지역 키 색인에 추가한다.
    SELECT 2, entry.value, NEW.number, NEW.revision, NEW.opening_revision
      FROM g2b_projection_array(NEW.fields::jsonb #> '{eligibleRegionCodes}') entry WHERE entry.kind = 'string';
  RETURN NULL;
END;
$$;

-- 지역 코드만 변경된 경우에도 기존 지역 키와 함께 목록의 지역 집합을 갱신한다.
CREATE OR REPLACE FUNCTION apply_g2b_notice_region_keys_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number IS DISTINCT FROM NEW.number OR OLD.revision IS DISTINCT FROM NEW.revision
      OR OLD.opening_revision IS DISTINCT FROM NEW.opening_revision
      OR (OLD.fields::jsonb #>> '{regions}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{regions}')
      OR (OLD.fields::jsonb #>> '{unrestrictedRegion}') IS DISTINCT FROM (NEW.fields::jsonb #>> '{unrestrictedRegion}')
      OR (OLD.fields::jsonb #> '{eligibleRegionCodes}') IS DISTINCT FROM (NEW.fields::jsonb #> '{eligibleRegionCodes}') THEN
  DELETE FROM g2b_notice_region_keys WHERE number = OLD.number
  AND revision = OLD.revision AND opening_revision = OLD.opening_revision;
  -- 이전 키를 지운 뒤 같은 목록 키의 새 지역 집합을 반영한다.
  INSERT INTO g2b_notice_region_keys
    SELECT 0, '', NEW.number, NEW.revision, NEW.opening_revision
      WHERE (NEW.fields::jsonb #>> '{unrestrictedRegion}') IN ('1', 'true')
    UNION
    SELECT 1, entry.value, NEW.number, NEW.revision, NEW.opening_revision  FROM g2b_projection_array(NEW.fields::jsonb #> '{regions}') entry WHERE entry.kind = 'string'
    UNION
    -- 가공이 완료된 참가가능지역 코드만 기존 지역 키 색인에 추가한다.
    SELECT 2, entry.value, NEW.number, NEW.revision, NEW.opening_revision
      FROM g2b_projection_array(NEW.fields::jsonb #> '{eligibleRegionCodes}') entry WHERE entry.kind = 'string';
  END IF;
  RETURN NULL;
END;
$$;

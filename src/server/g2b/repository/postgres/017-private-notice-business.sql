-- 목록 파생값을 만드는 상세 데이터 맵과 같은 우선순위로 저장된 업무구분 코드를 읽는다.
WITH source AS (
  SELECT number, revision, public.g2b_search_json(query_data) AS lookup,
    public.g2b_search_json(data) -> 'payload' AS payload
  FROM notices
  WHERE data IS JSON AND query_data IS JSON OBJECT
), codes AS (
  -- 통합 상세는 객체일 때 우선하며, 나머지는 일반 상세와 외자 상세 순서로 선택한다.
  SELECT number, revision, lookup,
    regexp_replace((CASE
      WHEN jsonb_typeof(payload -> 'dlUntyBidPbancM') = 'object' THEN payload -> 'dlUntyBidPbancM'
      ELSE COALESCE(NULLIF(payload -> 'dmItemMap', 'null'::jsonb), payload -> 'dlBidPbancM')
    END) ->> 'prcmBsneSeCd', '^[[:space:]]+|[[:space:]]+$', '', 'g') AS business_code
  FROM source
)
-- 기존 목록 트리거가 파생 목록을 갱신하도록 조회값만 변경한다.
-- 기존 JSON 속성은 그대로 복사해 조회용 JSONB 변환이 다른 값에 영향을 주지 않게 한다.
UPDATE notices AS notice
SET query_data = (
  SELECT json_object_agg(key, value)::text
  FROM (
    SELECT key, value FROM json_each(notice.query_data::json) WHERE key <> 'fields'
    UNION ALL
    SELECT 'fields', json_object_agg(key, value)
    FROM (
      -- 기존 업무구분만 대체하고 필드 맵이 없는 저장 건에는 새 맵을 만든다.
      SELECT key, value
      FROM json_each(CASE WHEN jsonb_typeof(codes.lookup -> 'fields') = 'object'
        THEN notice.query_data::json -> 'fields' ELSE '{}'::json END)
      WHERE key <> 'business'
      UNION ALL
      SELECT 'business', to_json(codes.business_code)
    ) AS field_entries
  ) AS lookup_entries
)
FROM codes
-- 현재 저장 규칙과 일치하는 세 코드만 처리하고 이미 올바른 행은 건너뛴다.
WHERE notice.number = codes.number AND notice.revision = codes.revision
  AND codes.business_code IN ('21', '22', '24')
  AND codes.lookup #> '{fields,business}' IS DISTINCT FROM to_jsonb(codes.business_code);

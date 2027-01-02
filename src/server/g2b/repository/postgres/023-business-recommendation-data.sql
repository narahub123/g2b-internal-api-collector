-- 기존 사업자는 정상 수집으로 버전을 발급할 때까지 추천 버전을 비워 둔다.
ALTER TABLE public.businesses ADD COLUMN recommendation_data_version TEXT;

-- 네 원본 저장소의 행과 추천 비교 객체를 함께 제공해 해시와 검색 준비가 동일한 필드를 사용하게 한다.
CREATE FUNCTION public.g2b_business_recommendation_items(target_business_id bigint)
RETURNS TABLE (kind text, payload text, comparison jsonb)
LANGUAGE sql STABLE STRICT AS $$
  -- 각 원본의 사업자 범위만 읽고 같은 코드나 같은 비교값을 가진 복수 행도 유지한다.
  SELECT source.kind, source.payload, projected.comparison
  FROM (
    -- 기본 정보에서 사업자등록번호, 법인 구분, 지역, 본·지사 구분을 읽는다.
    SELECT 'basic'::text AS kind, b.payload,
      ARRAY['bizno', 'corpBsnsDivCd', 'rgnCd', 'hdoffceDivNm'] AS fields
    FROM public.business_basic b WHERE b.business_id = target_business_id
    UNION ALL
    -- 업종 행마다 업종코드, 유효기간 만료일, 대표 업종 여부를 읽는다.
    SELECT 'industry', i.payload, ARRAY['indstrytyCd', 'vldPrdExprtDt', 'rprsntIndstrytyYn']
    FROM public.business_industry i WHERE i.business_id = target_business_id
    UNION ALL
    -- 물품 행마다 세부품명번호, 제조 여부, 대표 물품 여부를 읽는다.
    SELECT 'product', p.payload, ARRAY['dtilPrdctClsfcNo', 'mnfctYn', 'rprsntPrdctClsfcNoNmYn']
    FROM public.business_product p WHERE p.business_id = target_business_id
    UNION ALL
    -- 제재 행마다 진행 상태와 시작일·종료일을 읽는다.
    SELECT 'sanction', s.payload, ARRAY['rsttProgrsNm', 'rsttBgnDate', 'rsttEndDate']
    FROM public.business_sanction s WHERE s.business_id = target_business_id
  ) source
  -- 실제 들어 있는 키만 집계하므로 누락, 명시적 null과 빈 문자열을 구분한다.
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_object_agg(field.key,
      -- 같은 JSON 숫자는 소수점 뒤의 불필요한 0을 제거해 같은 비교값을 갖게 한다.
      CASE WHEN jsonb_typeof(field.value) = 'number'
        THEN to_jsonb(trim_scale((field.value #>> '{}')::numeric))
        ELSE field.value
      END), '{}'::jsonb) AS comparison
    FROM jsonb_each(
      -- JSONB가 받아들일 수 없는 NUL을 비교 사본에서 가역적으로 치환한다.
      -- 실제 U+0001을 먼저 두 번 기록하고 NUL은 U+0001 뒤에 U+0002를 붙여 구분한다.
      -- 리터럴 역슬래시 뒤의 문자와 저장된 원본 payload는 그대로 둔다.
      CASE WHEN strpos(source.payload, $one$\u0001$one$) > 0 OR strpos(source.payload, $zero$\u0000$zero$) > 0
        THEN regexp_replace(
          regexp_replace(source.payload, $pattern$(?<!\\)((?:\\\\)*)\\u0001$pattern$, $replacement$\1\\u0001\\u0001$replacement$, 'g'),
          $pattern$(?<!\\)((?:\\\\)*)\\u0000$pattern$, $replacement$\1\\u0001\\u0002$replacement$, 'g'
        )::jsonb
        ELSE source.payload::jsonb
      END
    ) field
    -- 공통 필드 목록에 있는 값만 비교 객체에 포함한다.
    WHERE field.key = ANY(source.fields)
  ) projected;
$$;

-- 현재 저장된 원본의 추천 비교값을 해시한다. 추천 버전 컬럼의 갱신 시점은 수집 저장에서 결정한다.
CREATE FUNCTION public.g2b_business_recommendation_digest(target_business_id bigint)
RETURNS text LANGUAGE sql STABLE STRICT AS $$
  -- 유형 순서를 고정하고 원본과 수집 시각은 해시에 포함하지 않는다.
  SELECT encode(sha256(convert_to(jsonb_build_array(
    -- 각 유형은 비교값의 바이트 순서로 정렬해 조회 순서에 의존하지 않는다.
    -- 데이터가 없는 유형은 빈 배열을 넣고 비교값이 같은 여러 행도 배열에 모두 남긴다.
    COALESCE(jsonb_agg(item.comparison ORDER BY item.comparison::text COLLATE "C") FILTER (WHERE item.kind = 'basic'), '[]'::jsonb),
    COALESCE(jsonb_agg(item.comparison ORDER BY item.comparison::text COLLATE "C") FILTER (WHERE item.kind = 'industry'), '[]'::jsonb),
    COALESCE(jsonb_agg(item.comparison ORDER BY item.comparison::text COLLATE "C") FILTER (WHERE item.kind = 'product'), '[]'::jsonb),
    COALESCE(jsonb_agg(item.comparison ORDER BY item.comparison::text COLLATE "C") FILTER (WHERE item.kind = 'sanction'), '[]'::jsonb)
  )::text, 'UTF8')), 'hex')
  FROM public.businesses b
  -- 존재하지만 원본이 없는 사업자도 해시할 수 있도록 빈 유형 집합을 유지한다.
  LEFT JOIN LATERAL public.g2b_business_recommendation_items(b.id) item ON true
  -- 존재하지 않는 사업자는 그룹을 만들지 않아 반환값을 NULL로 구분한다.
  WHERE b.id = target_business_id
  GROUP BY b.id;
$$;

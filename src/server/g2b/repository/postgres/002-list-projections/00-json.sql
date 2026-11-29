-- 배열 또는 객체에서 텍스트 값과 JSON 타입을 반환한다. 없는 값은 빈 목록으로 처리한다.
CREATE FUNCTION g2b_projection_array(input jsonb) RETURNS TABLE(value text, kind text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT item #>> '{}', jsonb_typeof(item)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(input) = 'array' THEN input ELSE '[]'::jsonb END) AS item
  UNION ALL
  SELECT item.value #>> '{}', jsonb_typeof(item.value)
  FROM jsonb_each(CASE WHEN jsonb_typeof(input) = 'object' THEN input ELSE '{}'::jsonb END) AS item;
$$;

-- 애플리케이션의 JSON 문자열 키와 일치하도록 공백 없이 배열을 직렬화한다.
CREATE FUNCTION g2b_projection_json_array(VARIADIC items text[]) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT '[' || COALESCE(string_agg(COALESCE(to_json(item)::text, 'null'), ',' ORDER BY position), '') || ']'
  FROM unnest(items) WITH ORDINALITY AS contents(item, position);
$$;

-- 검색 키를 만들 때 문자열의 이스케이프와 JSON null 표기를 유지한다.
CREATE FUNCTION g2b_projection_json_quote(input text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT COALESCE(to_json(input)::text, 'null'); $$;

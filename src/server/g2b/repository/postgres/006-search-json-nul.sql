-- PostgreSQL 텍스트로 표현할 수 없는 JSON NUL을 조회용 사본에서만 구분 문자로 바꾼다.
-- 짝수 개의 역슬래시 뒤에 오는 실제 JSON 이스케이프만 바꾸고 원본 문자열은 그대로 둔다.
CREATE FUNCTION public.g2b_search_json(input text) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN strpos(input, $nul$\u0000$nul$) = 0 THEN input::jsonb
    ELSE regexp_replace(input, $pattern$(?<!\\)((?:\\\\)*)\\u0000$pattern$, $replacement$\1\\u0001$replacement$, 'g')::jsonb END;
$$;

-- 이미 설치한 업무 트리거와 표현식 인덱스에도 같은 조회용 JSON 변환을 적용한다.
DO $migration$
DECLARE
  -- 변환 대상의 고정 열과 테이블 별칭만 찾아 리터럴 및 JSONB 타입 변환은 유지한다.
  column_pattern constant text := '\m(?:[[:alpha:]_][[:alnum:]_]*\.)?(?:data|query_data|fields|input|result|pair)\M';
  cast_pattern constant text := '(' || column_pattern || '|\(\s*' || column_pattern || '\s*\))\s*::\s*jsonb\M';
  -- 업무 트리거 또는 인덱스의 이름과 재생성할 정의를 순서대로 읽는다.
  item record;
BEGIN
  -- 기존 트리거가 가리키는 함수 ID를 유지해 트리거 자체를 다시 만들지 않는다.
  FOR item IN
    SELECT p.oid, pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f'
      AND (starts_with(p.proname, 'apply_g2b_') OR p.proname = 'g2b_unavailable_prior_spec_number')
      AND p.prosrc ~ cast_pattern
    ORDER BY p.proname
  LOOP
    EXECUTE regexp_replace(item.definition, cast_pattern, 'public.g2b_search_json(\1)', 'g');
  END LOOP;

  -- 변경 전과 동일한 이름·조건의 인덱스를 조회용 함수 표현식으로 재생성한다.
  FOR item IN
    SELECT c.relname, pg_get_indexdef(c.oid) AS definition
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'i'
      AND starts_with(c.relname, 'g2b_') AND pg_get_indexdef(c.oid) ~ cast_pattern
    ORDER BY c.relname
  LOOP
    EXECUTE format('DROP INDEX public.%I', item.relname);
    EXECUTE regexp_replace(item.definition, cast_pattern, 'public.g2b_search_json(\1)', 'g');
  END LOOP;
END;
$migration$;

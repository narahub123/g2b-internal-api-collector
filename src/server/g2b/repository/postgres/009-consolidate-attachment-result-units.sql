-- 실행기가 관리하는 버전 트랜잭션에서 잠금 대기를 제한하고 행 보안으로 숨은 데이터를 건너뛰지 않는다.
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

-- 원본은 검사부터 삭제까지 보호하고 대상은 이전 중 다른 세션의 쓰기를 막는다.
LOCK TABLE public.g2b_attachment_result_units IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.g2b_attachment_document_units IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  -- RESTRICT가 자동 제거하는 객체는 초기 스키마의 복합 키, 외래 키, 내부 저장 객체로 제한한다.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS source
    JOIN pg_catalog.pg_depend AS dependency
      ON dependency.refclassid = 'pg_catalog.pg_class'::regclass AND dependency.refobjid = source.oid
    LEFT JOIN pg_catalog.pg_constraint AS attached
      ON dependency.classid = 'pg_catalog.pg_constraint'::regclass AND dependency.objid = attached.oid
    WHERE source.oid = 'public.g2b_attachment_result_units'::regclass AND dependency.deptype <> 'n'
      AND NOT (
        (dependency.deptype = 'i' AND (
          (dependency.classid = 'pg_catalog.pg_type'::regclass AND dependency.objid = source.reltype)
          OR (dependency.classid = 'pg_catalog.pg_class'::regclass AND dependency.objid = source.reltoastrelid)
        ))
        OR (attached.conrelid = source.oid AND (
          (attached.contype = 'p' AND attached.conname = 'g2b_attachment_result_units_pkey')
          OR (attached.contype = 'f' AND attached.conname = 'g2b_attachment_result_units_result_id_fkey')
          -- NOT NULL이 별도 제약으로 기록되는 PostgreSQL 버전의 초기 제약도 허용한다.
          OR (attached.contype = 'n' AND attached.conname IN (
            'g2b_attachment_result_units_result_id_not_null',
            'g2b_attachment_result_units_unit_number_not_null',
            'g2b_attachment_result_units_text_not_null'
          ))
        ))
      ) IS TRUE
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '2BP01', MESSAGE = '구형 첨부 단위에 예상하지 못한 자동 삭제 의존성이 있습니다.';
  END IF;

  -- 본문이 문자열인 함수·프로시저는 카탈로그의 일반 의존성에 없는 직접 참조도 막는다.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc WHERE prosrc ~* '\mg2b_attachment_result_units\M'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '2BP01', MESSAGE = '함수 또는 프로시저가 구형 첨부 단위를 참조합니다.';
  END IF;
END;
$$;

-- 빈 본문도 단위를 유지하고 텍스트는 줄바꿈과 공백을 그대로 직렬화한다.
-- 동일 키에 이미 구조화된 본문이 있으면 기존 미리보기의 우선순위를 유지한다.
INSERT INTO public.g2b_attachment_document_units (result_id, unit_number, payload)
SELECT result_id, unit_number, jsonb_build_object(
  'schemaVersion', 1,
  'blocks', CASE WHEN text = '' THEN '[]'::jsonb ELSE jsonb_build_array(
    jsonb_build_object('id', 'legacy-text', 'kind', 'paragraph', 'text', text)
  ) END
)::text
FROM public.g2b_attachment_result_units
ON CONFLICT (result_id, unit_number) DO NOTHING;

DO $$
BEGIN
  -- 모든 구형 키를 구조화 저장소에서 조회할 수 있을 때만 원본 삭제를 허용한다.
  IF EXISTS (
    SELECT 1 FROM public.g2b_attachment_result_units AS source
    WHERE NOT EXISTS (
      SELECT 1 FROM public.g2b_attachment_document_units AS target
      WHERE target.result_id = source.result_id AND target.unit_number = source.unit_number
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = '이전되지 않은 구형 첨부 단위가 있습니다.';
  END IF;
END;
$$;

-- 다른 객체의 일반 의존성이 남아 있으면 앞선 데이터 이전까지 함께 롤백한다.
DROP TABLE public.g2b_attachment_result_units RESTRICT;

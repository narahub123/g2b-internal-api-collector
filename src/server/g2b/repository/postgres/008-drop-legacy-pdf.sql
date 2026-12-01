-- 버전 적용과 이력 기록을 묶는 실행기 트랜잭션 안에서 잠금 대기를 제한한다.
SET LOCAL lock_timeout = '5s';

-- 행 보안이 데이터를 가릴 수 있는 경우 빈 테이블로 판단하지 않고 실패하게 한다.
SET LOCAL row_security = off;

-- 검사부터 삭제까지 변경을 막고 삭제에 필요한 잠금을 처음부터 확보한다.
LOCK TABLE public.g2b_attachment_jobs, public.g2b_attachment_pdf_pages,
  public.g2b_attachment_pdf_results IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  -- 남은 참조나 데이터가 있으면 오류를 전달하여 버전 전체를 롤백한다.
  IF EXISTS (SELECT 1 FROM public.g2b_attachment_jobs WHERE pdf_result_id IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.g2b_attachment_pdf_pages)
    OR EXISTS (SELECT 1 FROM public.g2b_attachment_pdf_results) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = '구형 PDF 데이터 또는 작업 참조가 남아 있습니다.';
  END IF;

  -- RESTRICT에서도 자동 제거되는 객체는 초기 스키마의 제약과 내부 객체만 허용한다.
  -- 일반 의존성은 아래 DROP에서 검사하여 두 기존 외래 키를 지정된 순서대로 해소한다.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_depend AS dependency
    JOIN pg_catalog.pg_class AS target ON target.oid = dependency.refobjid
    LEFT JOIN pg_catalog.pg_attribute AS target_column
      ON target_column.attrelid = target.oid AND target_column.attnum = dependency.refobjsubid
    WHERE dependency.refclassid = 'pg_catalog.pg_class'::regclass
      AND dependency.deptype <> 'n'
      AND (
        target.oid IN ('public.g2b_attachment_pdf_pages'::regclass, 'public.g2b_attachment_pdf_results'::regclass)
        OR (target.oid = 'public.g2b_attachment_jobs'::regclass AND target_column.attname = 'pdf_result_id')
      )
      AND NOT (
        dependency.deptype = 'i' AND (
          (dependency.classid = 'pg_catalog.pg_type'::regclass AND dependency.objid = target.reltype)
          OR (dependency.classid = 'pg_catalog.pg_class'::regclass AND dependency.objid = target.reltoastrelid)
          OR (dependency.classid = 'pg_catalog.pg_class'::regclass
            AND target.relname = 'g2b_attachment_pdf_results' AND target_column.attname = 'id'
            AND dependency.objid = to_regclass('public.g2b_attachment_pdf_results_id_seq'))
        ) IS TRUE
        OR EXISTS (
          SELECT 1 FROM pg_catalog.pg_constraint AS expected
          WHERE dependency.classid = 'pg_catalog.pg_constraint'::regclass
            AND dependency.objid = expected.oid AND expected.conrelid = target.oid
            AND (
              expected.conname IN (
                'g2b_attachment_jobs_pdf_result_id_fkey',
                'g2b_attachment_pdf_pages_pkey', 'g2b_attachment_pdf_pages_result_id_fkey',
                'g2b_attachment_pdf_results_pkey', 'g2b_attachment_pdf_results_hash_version_key'
              )
              -- PostgreSQL이 NOT NULL을 별도 제약으로 기록하는 버전의 초기 제약을 허용한다.
              OR (expected.contype = 'n' AND expected.conname = target.relname || '_' || target_column.attname || '_not_null'
                AND (
                  (target.relname = 'g2b_attachment_pdf_pages' AND target_column.attname IN ('result_id', 'page_number', 'text'))
                  OR (target.relname = 'g2b_attachment_pdf_results'
                    AND target_column.attname IN ('id', 'hash', 'version', 'page_count', 'character_count'))
                ))
            )
        )
      )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '2BP01', MESSAGE = '구형 PDF 스키마에 예상하지 못한 자동 삭제 의존성이 있습니다.';
  END IF;

  -- 문자열 본문으로 정의한 함수와 프로시저는 카탈로그가 추적하지 않는 참조도 검사한다.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE prosrc ~* '\m(g2b_attachment_pdf_results|g2b_attachment_pdf_pages|pdf_result_id)\M'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '2BP01', MESSAGE = '함수 또는 프로시저가 구형 PDF 스키마를 참조합니다.';
  END IF;
END;
$$;

-- 작업의 구형 외래 키를 제거하고 통합 결과를 가리키는 result_id를 보존한다.
ALTER TABLE public.g2b_attachment_jobs DROP COLUMN pdf_result_id RESTRICT;

-- 페이지의 외래 키를 먼저 제거하여 결과 테이블을 안전하게 삭제할 수 있게 한다.
DROP TABLE public.g2b_attachment_pdf_pages RESTRICT;

-- 남은 외부 의존성이 있으면 앞선 삭제까지 함께 롤백한다.
DROP TABLE public.g2b_attachment_pdf_results RESTRICT;

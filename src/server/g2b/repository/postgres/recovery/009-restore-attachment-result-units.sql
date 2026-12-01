-- 버전 9 적용 이후 구버전 웹·워커에 필요한 빈 테이블을 복원한다.
-- 이전한 문서는 구버전도 우선 조회하는 구조화 저장소에 두고 버전 기록을 보존한다.
BEGIN;

-- 마이그레이션 실행기와 복구 작업을 직렬화하고 잠금 대기를 제한한다.
SET LOCAL lock_timeout = '5s';
SELECT pg_catalog.pg_advisory_xact_lock(722152106001::bigint);

-- 원래 결과 외래 키와 단위별 복합 기본 키를 복원한다.
CREATE TABLE public.g2b_attachment_result_units (
  result_id BIGINT NOT NULL REFERENCES public.g2b_attachment_results(id),
  unit_number BIGINT NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (result_id, unit_number)
);

-- 빈 구형 스키마만 확정한다.
COMMIT;

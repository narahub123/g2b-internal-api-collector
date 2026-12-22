-- 일정 상태를 참조하는 사전 작업 테이블을 먼저 제거한다. 소속 인덱스와 작업 ID 시퀀스도 함께 제거된다.
DROP TABLE dictionary_jobs RESTRICT;

-- 작업의 참조가 해제된 뒤 사전별 일정 상태와 소속 인덱스를 제거한다.
DROP TABLE dictionary_schedule_state RESTRICT;

-- 사전 워커 전용 실행권과 디스패치 상태를 제거한다.
DROP TABLE dictionary_worker RESTRICT;

-- 공유 일정 테이블에서 두 사전의 설정만 제거해 공고와 첨부파일 설정을 보존한다.
DELETE FROM collection_schedule_settings
WHERE key IN ('industry-law', 'legal-districts');

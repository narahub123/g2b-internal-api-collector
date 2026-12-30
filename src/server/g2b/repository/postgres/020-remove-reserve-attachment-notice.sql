-- 이 버전에서만 쓸 함수를 만들어 원본 NUL을 보존하면서 지정된 JSON 속성을 제거한다.
CREATE FUNCTION pg_temp.g2b_remove_reserve_attachment_notice(input text) RETURNS text
LANGUAGE sql STRICT AS $migration$
  SELECT CASE
    -- NUL 이스케이프가 없는 일반 저장본은 JSONB의 경로 삭제를 바로 사용한다.
    WHEN strpos(input, $nul$\u0000$nul$) = 0
      THEN (input::jsonb #- '{documents,reserveAttachmentNotice}')::text
    -- 원본 물결표(문자 및 유니코드 이스케이프)는 ~1, NUL 이스케이프는 ~0으로 보호한다.
    -- 역슬래시가 짝수 개 붙은 실제 이스케이프만 바꿔 문자 그대로의 \u0000도 보존한다.
    -- JSONB 경로 삭제 후 ~0과 ~1을 복구해 원래 첨부파일과 나머지 값을 보존한다.
    ELSE replace(
      replace(
        (regexp_replace(
          regexp_replace(replace(input, '~', '~1'),
            $tilde_pattern$(?<!\\)((?:\\\\)*)\\u007[eE]$tilde_pattern$, $tilde_replacement$\1~1$tilde_replacement$, 'g'),
          $nul_pattern$(?<!\\)((?:\\\\)*)\\u0000$nul_pattern$, $nul_replacement$\1~0$nul_replacement$, 'g'
        )::jsonb #- '{documents,reserveAttachmentNotice}')::text,
        '~0', $nul$\u0000$nul$),
      '~1', '~')
  END;
$migration$;

-- 저장소의 조회용 JSON 변환은 대상 판별에만 사용한다. 유효하지 않은 행은 변환하지 않는다.
-- 비축 내자·외자의 정확한 안내문 경로가 존재하는 행만 갱신하며 JSON null 값도 제거한다.
UPDATE notices
SET data = pg_temp.g2b_remove_reserve_attachment_notice(data)
WHERE CASE
  WHEN strpos(data, '"reserveAttachmentNotice"') > 0 AND data IS JSON OBJECT THEN
    (public.g2b_search_json(data) #> '{payload,dlBidPbancM,prcmBsneSeCd}') IN ('"12"'::jsonb, '"13"'::jsonb)
    AND (public.g2b_search_json(data) #> '{documents,reserveAttachmentNotice}') IS NOT NULL
  ELSE false
END;

-- 버전 적용 이후에는 작업 전용 함수를 남기지 않는다.
DROP FUNCTION pg_temp.g2b_remove_reserve_attachment_notice(text);

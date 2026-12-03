-- 공고 원본을 반영한 트랜잭션 안에서 관계 저장만 별도로 되돌릴 수 있게 한다.
CREATE FUNCTION public.g2b_save_notice_relations(
  source_section text, source_number text, source_revision text, source_opening_revision text,
  id_keys jsonb, target_keys jsonb
) RETURNS TABLE(error_code text, error_constraint text) LANGUAGE plpgsql AS $$
BEGIN
  -- 같은 순서로 원본과 대상 식별자를 확보해 동시 등록에서 잠금 순서를 유지한다.
  INSERT INTO g2b_work_ids (section, number, revision, opening_revision)
    SELECT DISTINCT k.section, coalesce(a.plan_number, k.number), k.revision, k.opening_revision
    FROM jsonb_to_recordset(id_keys) AS k(section text, number text, revision text, opening_revision text, is_source boolean)
    LEFT JOIN g2b_order_plan_aliases a ON NOT coalesce(k.is_source, false)
      AND k.section = 'order-plans' AND a.lookup_number = k.number
    ORDER BY 1, 2, 3, 4
    ON CONFLICT (section, number, revision, opening_revision) DO NOTHING;

  -- 확보한 식별자를 읽고 발주계획 별칭·자기 관계·방향별 근거 병합 규칙을 유지한다.
  WITH source AS (
      SELECT id FROM g2b_work_ids WHERE section = source_section AND number = source_number AND revision = source_revision AND opening_revision = source_opening_revision
    ), targets AS (
      SELECT DISTINCT w.id FROM jsonb_to_recordset(target_keys)
        AS k(section text, number text, revision text, opening_revision text)
      LEFT JOIN g2b_order_plan_aliases a ON k.section = 'order-plans' AND a.lookup_number = k.number
      JOIN g2b_work_ids w ON (w.section, w.number, w.revision, w.opening_revision)
        = (k.section, coalesce(a.plan_number, k.number), k.revision, k.opening_revision)
    )
    INSERT INTO g2b_work_relations (lower_id, upper_id, evidence)
    SELECT least(source.id, targets.id), greatest(source.id, targets.id),
      CASE WHEN source.id < targets.id THEN 1 ELSE 2 END
    FROM source CROSS JOIN targets WHERE source.id <> targets.id
    ORDER BY 1, 2
    ON CONFLICT (lower_id, upper_id) DO UPDATE SET evidence = g2b_work_relations.evidence | excluded.evidence
    WHERE (g2b_work_relations.evidence & excluded.evidence) = 0;
  -- 오류 행이 없으면 관계 저장이 성공했다는 뜻이다.
  RETURN;
EXCEPTION
  WHEN query_canceled OR assert_failure OR OTHERS THEN
    -- 예외 블록에서 관계 SQL만 롤백하고 값이 들어 있는 원문 오류는 앱에 보내지 않는다.
    GET STACKED DIAGNOSTICS error_code = RETURNED_SQLSTATE, error_constraint = CONSTRAINT_NAME;
    RETURN NEXT;
END;
$$;

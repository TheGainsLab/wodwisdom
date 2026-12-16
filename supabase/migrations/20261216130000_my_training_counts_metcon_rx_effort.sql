-- my_training_counts: a metcon counts as training when it has a result, an
-- Rx tap or an effort number (owner, 2026-12-16).
--
-- The rule lives in supabase/functions/_shared/day-trained-rule.ts
-- (blockHasWork); this function is its copy inside the database, used by the
-- Training Log's counts. Until now a metcon counted only with a result, so an
-- interval piece or an EMOM logged with Rx and no result to type did not
-- count. The function is otherwise the one in
-- 20261212100000_my_training_counts_trained_days.sql, unchanged: one line of
-- the worked_blocks rule differs.

CREATE OR REPLACE FUNCTION my_training_counts()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result json;
  uid uuid := auth.uid();
BEGIN
  WITH
    worked_blocks AS (
      SELECT b.id AS block_id, b.block_type, l.id AS log_id, l.source_id,
             COALESCE(b.performed_date, l.workout_date) AS day
      FROM workout_logs l
      JOIN workout_log_blocks b ON b.log_id = l.id
      WHERE l.user_id = uid
        AND l.status IN ('in_progress', 'completed')
        AND CASE
              WHEN b.block_type = 'metcon' THEN (COALESCE(btrim(b.score), '') <> '' OR b.rx IS TRUE OR b.rpe IS NOT NULL)
              ELSE EXISTS (
                SELECT 1 FROM workout_log_entries e
                WHERE e.block_id = b.id AND e.completed IS NOT FALSE
              )
            END
    ),
    prose_logs AS (
      SELECT l.id AS log_id, l.source_id, l.workout_date AS day
      FROM workout_logs l
      WHERE l.user_id = uid
        AND l.status = 'completed'
        AND NOT EXISTS (SELECT 1 FROM workout_log_blocks b WHERE b.log_id = l.id)
    ),
    engine_days AS (
      SELECT s.date AS day
      FROM engine_workout_sessions s
      WHERE s.user_id = uid AND s.completed = true
    ),
    program_days AS (
      SELECT COALESCE(w.source_id::text, 'log:' || w.log_id::text) AS training_day,
             MAX(w.day) AS day
      FROM (
        SELECT log_id, source_id, day FROM worked_blocks
        UNION ALL SELECT log_id, source_id, day FROM prose_logs
      ) w
      GROUP BY 1
    ),
    user_programs AS (
      SELECT id, name, created_at
      FROM programs
      WHERE user_id = uid
      ORDER BY created_at DESC
      LIMIT 3
    ),
    program_blocks AS (
      SELECT wb.block_id, wb.block_type, wb.source_id, pw.program_id
      FROM worked_blocks wb
      JOIN program_workouts pw ON pw.id = wb.source_id
      WHERE pw.program_id IN (SELECT id FROM user_programs)
    ),
    per_program AS (
      SELECT
        up.id, up.name, up.created_at,
        (SELECT COUNT(DISTINCT pb.source_id) FROM program_blocks pb WHERE pb.program_id = up.id) AS days_trained,
        COALESCE(bc.strength_blocks, 0) AS strength_blocks,
        COALESCE(bc.metcon_blocks, 0) AS metcon_blocks,
        COALESCE(bc.skills_blocks, 0) AS skills_blocks,
        COALESCE(bc.accessory_blocks, 0) AS accessory_blocks
      FROM user_programs up
      LEFT JOIN (
        SELECT pb.program_id,
               COUNT(*) FILTER (WHERE pb.block_type = 'strength') AS strength_blocks,
               COUNT(*) FILTER (WHERE pb.block_type = 'metcon') AS metcon_blocks,
               COUNT(*) FILTER (WHERE pb.block_type = 'skills') AS skills_blocks,
               COUNT(*) FILTER (WHERE pb.block_type = 'accessory') AS accessory_blocks
        FROM program_blocks pb
        GROUP BY pb.program_id
      ) bc ON bc.program_id = up.id
    )
  SELECT json_build_object(
    'program_days_total', (SELECT COUNT(*) FROM program_days),
    'program_days_30d', (SELECT COUNT(*) FROM program_days WHERE day >= (CURRENT_DATE - interval '30 days')::date),
    'engine_days_total', (SELECT COUNT(*) FROM engine_days),
    'engine_days_30d', (SELECT COUNT(*) FROM engine_days WHERE day >= (CURRENT_DATE - interval '30 days')::date),
    'days_trained_total', (SELECT COUNT(*) FROM program_days) + (SELECT COUNT(*) FROM engine_days),
    'days_trained_30d', (
      (SELECT COUNT(*) FROM program_days WHERE day >= (CURRENT_DATE - interval '30 days')::date)
      + (SELECT COUNT(*) FROM engine_days WHERE day >= (CURRENT_DATE - interval '30 days')::date)
    ),
    'programs', COALESCE(
      (SELECT json_agg(
         json_build_object(
           'id', pp.id,
           'name', pp.name,
           'created_at', pp.created_at,
           'days_trained', pp.days_trained,
           'strength_blocks', pp.strength_blocks,
           'metcon_blocks', pp.metcon_blocks,
           'skills_blocks', pp.skills_blocks,
           'accessory_blocks', pp.accessory_blocks
         ) ORDER BY pp.created_at DESC
       ) FROM per_program pp),
      '[]'::json
    )
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION my_training_counts() FROM public, anon;
GRANT EXECUTE ON FUNCTION my_training_counts() TO authenticated;

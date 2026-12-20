-- NOT APPLIED BY THE BUILD. Prepared for the owner to run in the SQL editor.
--
-- D114 (owner, 2026-12-19): a day written by the Engine sequencer is stored
-- complete, with its rest in seconds, as a curated day has it. From this
-- release the server does that when it saves the day (completeBlock in
-- supabase/functions/_shared/engine-block-resolve.ts). This statement does
-- the same, once, for the days saved before: 37 blocks on the 58 sequencer
-- days held a rule ("equal_to_work") in place of seconds (read 2026-12-19).
--
-- The multiples are the server's own table (REST_RULES), so the seconds
-- stored here are the seconds members are shown today. What the sequencer
-- wrote is kept beside them as restDurationWritten. Curated days are not
-- touched (none holds a rule). A block whose work is not a number is left
-- as it is (one block, on one day, holds "inherit_from_part_a").
--
-- Safe to run before or after the release: the server reads a number as the
-- rest, and a rule through the same table.

-- 1) Look first: the blocks this will change.
SELECT w.id, w.day_type, n.slot, n.bp->>'workDuration' AS work, n.bp->>'restDuration' AS rest_rule
FROM engine_workouts w
CROSS JOIN LATERAL (VALUES (1, w.block_1_params), (2, w.block_2_params), (3, w.block_3_params), (4, w.block_4_params)) AS n(slot, bp)
WHERE w.program_type LIKE 'gen:%'
  AND jsonb_typeof(n.bp->'restDuration') = 'string'
ORDER BY w.id, n.slot;

-- 2) The change.
CREATE OR REPLACE FUNCTION pg_temp.rest_in_seconds(bp jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  rule text;
  work numeric;
  secs numeric;
BEGIN
  IF bp IS NULL OR jsonb_typeof(bp->'restDuration') <> 'string' OR jsonb_typeof(bp->'workDuration') <> 'number' THEN
    RETURN bp;
  END IF;
  rule := bp->>'restDuration';
  work := (bp->>'workDuration')::numeric;
  secs := CASE rule
    WHEN 'equal_to_work' THEN work
    WHEN 'five_times_work' THEN work * 5
    WHEN 'half_work' THEN round(work / 2)
    WHEN 'half_to_two_thirds_work' THEN round(work * 0.58)
    WHEN 'double_work' THEN work * 2
    WHEN 'one_third_work' THEN round(work / 3)
    WHEN 'two_to_three_times_work' THEN round(work * 2.5)
    WHEN 'one_to_one_point_five_times_work' THEN round(work * 1.25)
    WHEN 'one_point_five_to_three_times_work' THEN round(work * 2.25)
    ELSE NULL
  END;
  IF secs IS NULL THEN
    RETURN bp;
  END IF;
  RETURN bp || jsonb_build_object('restDuration', round(secs)::int, 'restDurationWritten', rule);
END $$;

UPDATE engine_workouts
SET block_1_params = pg_temp.rest_in_seconds(block_1_params),
    block_2_params = pg_temp.rest_in_seconds(block_2_params),
    block_3_params = pg_temp.rest_in_seconds(block_3_params),
    block_4_params = pg_temp.rest_in_seconds(block_4_params)
WHERE program_type LIKE 'gen:%'
  AND (jsonb_typeof(block_1_params->'restDuration') = 'string'
    OR jsonb_typeof(block_2_params->'restDuration') = 'string'
    OR jsonb_typeof(block_3_params->'restDuration') = 'string'
    OR jsonb_typeof(block_4_params->'restDuration') = 'string');

-- 3) Look again: one row is expected to remain (the block with no work in numbers).
SELECT count(*) AS blocks_still_holding_a_rule
FROM engine_workouts w
CROSS JOIN LATERAL (VALUES (w.block_1_params), (w.block_2_params), (w.block_3_params), (w.block_4_params)) AS n(bp)
WHERE w.program_type LIKE 'gen:%'
  AND jsonb_typeof(n.bp->'restDuration') = 'string';

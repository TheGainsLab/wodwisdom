-- NOT APPLIED BY THE BUILD. Prepared for the owner to run in the SQL editor.
--
-- Owner, 2026-12-20: on a descending devour day the rest gets shorter and the
-- work stays the same. Catalog days 409 and 419 are marked that way (work
-- "consistent", rest "decreasing") but also hold a number of seconds to add
-- to the work each round (180 and 120), so the timer played 30 minutes of
-- growing work where the day is 12 and 10 minutes. Their sister days 405 and
-- 415 hold 0. These were the only two of the 778 days with a work increment
-- on a day not marked "increasing" (read 2026-12-20). No member had a saved
-- session on any descending devour day when read.
--
-- The app no longer plays such a number (engine-block-resolve.ts,
-- workIncrement); this puts the catalog itself right.

-- 1) Look first: two rows, increments 180 and 120.
SELECT day_number, day_type,
       block_1_params->>'workProgression'       AS work_progression,
       block_1_params->>'workDurationIncrement' AS work_increment
FROM engine_workouts
WHERE program_type = 'main_5day' AND day_number IN (409, 419);

-- 2) Set the increment to 0, as on days 405 and 415.
UPDATE engine_workouts
SET block_1_params = jsonb_set(block_1_params, '{workDurationIncrement}', '0'::jsonb)
WHERE program_type = 'main_5day'
  AND day_number IN (409, 419)
  AND day_type = 'descending_devour'
  AND block_1_params->>'workProgression' = 'consistent';

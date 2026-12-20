-- NOT APPLIED BY THE BUILD. Prepared for the owner to run in the SQL editor.
--
-- D122 (owner, 2026-12-19): one day written by the Engine sequencer on
-- 2026-08-15 (a Rocket Races B) holds the words "inherit_from_part_a" where
-- its rounds and work seconds should be, so the app plays nothing for it. It
-- stands at day 125 of one member's program (their current day was 123 when
-- read on 2026-12-19); they have not done it.
--
-- This retires it the way an Engine reset retires a sequencer day
-- (archived_at): the member then gets the curated day for that position.
-- Nothing is deleted and nothing they logged changes.

-- 1) Look first: one row, not yet retired, at position 125.
SELECT user_id, program_version, sequence_position, created_at, archived_at
FROM engine_user_day_overrides
WHERE engine_workout_id = 'c440ad6d-aa83-4dfb-9aff-b025b0c4ae8d';

-- 2) Retire it.
UPDATE engine_user_day_overrides
SET archived_at = now()
WHERE engine_workout_id = 'c440ad6d-aa83-4dfb-9aff-b025b0c4ae8d'
  AND archived_at IS NULL;

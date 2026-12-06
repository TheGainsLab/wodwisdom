-- Five tables nothing reads or writes any more (checked 2026-12-06: no
-- function, screen or script names them).
--   modified_workouts, program_modifications : the old "AI Edit" feature (0 rows each)
--   workout_analyses                         : old saved workout analyses (0 rows)
--   program_analyses                         : old program dashboard data (13 rows, Apr-Jun 2026)
--   coaching_guidelines                      : rules for the old generator (11 rows; their
--                                              text stays in 20260263000000_seed_strength_guidelines.sql)
--
-- No CASCADE on purpose: if anything not visible in the repo depends on one
-- of these, the database refuses and the whole change is rolled back.
--
-- claim_subscription_errors is NOT here: it is the live error log of
-- _do_claim_pending_subscription and is empty because no claim has failed.
BEGIN;

DROP TABLE IF EXISTS modified_workouts;      -- references program_modifications, so it goes first
DROP TABLE IF EXISTS program_modifications;
DROP TABLE IF EXISTS workout_analyses;
DROP TABLE IF EXISTS program_analyses;
DROP TABLE IF EXISTS coaching_guidelines;

-- Database functions that only served those tables. Nothing calls them.
DROP FUNCTION IF EXISTS finalize_program_modification(uuid);
DROP FUNCTION IF EXISTS finalize_program_modification(uuid, uuid);
DROP FUNCTION IF EXISTS update_program_analyses_updated_at();

COMMIT;

-- engine_workouts.total_duration_minutes held a hand-entered length for each
-- session. Checked 2026-12-14 against the session the timer actually plays:
-- it matched on about 1 session in 7. No screen read it. A session's length
-- is now always summed from its own structure (sessionSeconds in
-- engine-block-resolve.ts), so the stored copy is removed.
--
-- RUN THIS AFTER the edge functions are deployed. The functions deployed
-- before this release still name the column when they read the catalog.
ALTER TABLE engine_workouts DROP COLUMN IF EXISTS total_duration_minutes;

-- coach_states: no coach state has been made since 2026-12-03 (the evaluation
-- is written straight from the member record). 270 rows, the newest from
-- 2026-12-02. Its last reader, the admin Athlete Model inspector, stopped
-- reading it on 2026-12-06.
--
-- No CASCADE on purpose: if anything not visible in the repo depends on it,
-- the database refuses and nothing is dropped.
DROP TABLE IF EXISTS coach_states;

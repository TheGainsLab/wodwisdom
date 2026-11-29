-- A saved request can now last "this month" (founder, 2026-11-29).
--
-- Members think of a change as today, this week, this month, or forever. A
-- note lasted one week ('next_week') or until removed ('until_removed'); there
-- was nothing that ended with the program month.
--
-- 'this_month' is tied to the program and the month it was made in
-- (program_id, month_number). AI Programming reads it only while writing a
-- week of that same month; when the next month is built it is simply not
-- read, so nothing has to be cleaned up.
--
-- Safe to run before or after the code is deployed: until this runs, the
-- server cannot save a 'this_month' request and tells the coach so.

ALTER TABLE coach_notes DROP CONSTRAINT IF EXISTS coach_notes_horizon_check;
ALTER TABLE coach_notes
  ADD CONSTRAINT coach_notes_horizon_check
  CHECK (horizon IN ('next_week', 'this_month', 'until_removed'));

ALTER TABLE coach_notes ADD COLUMN IF NOT EXISTS month_number int;

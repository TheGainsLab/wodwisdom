-- A saved request ("Tell your coach" note) records the week it was used for
-- (owner, 2026-12-16).
--
-- When AI Programming writes a week with a one-week request in view, the
-- request is marked used (consumed_programming_at). Which week it was used
-- for was not stored: the page guessed it as "the week the note was typed
-- under, plus one". The writer now stores the month and the week of that
-- month it wrote. A month build that writes four weeks at once stores its
-- first week.
--
-- Run this BEFORE deploying the functions of the same release.

ALTER TABLE coach_notes
  ADD COLUMN IF NOT EXISTS used_month_number int,
  ADD COLUMN IF NOT EXISTS used_week_num int;

COMMENT ON COLUMN coach_notes.used_month_number IS 'The program month AI Programming was writing when it used this request. Written by the server only.';
COMMENT ON COLUMN coach_notes.used_week_num IS 'The week of that month (1 to 4). A month build that writes four weeks stores 1. Written by the server only.';

-- Only the server writes what a request was used for. A member's own session
-- may still set the columns an older copy of the app writes (the text, how
-- long it lasts, where it was typed), and no others. Notes are now saved
-- through the coach-notes function; these grants keep an older copy of the
-- app working until it is updated.
REVOKE INSERT, UPDATE ON coach_notes FROM anon, authenticated;
GRANT INSERT (user_id, text, horizon, program_id, week_num, source, expires_at) ON coach_notes TO authenticated;
GRANT UPDATE (horizon, expires_at) ON coach_notes TO authenticated;

-- The two requests already used, from the writing jobs' own records
-- (program_jobs.resume_state.coachNoteIds; read 2026-12-17):
--   159ca4b0-85bf-4c94-b871-d4fe3a6ccd1a: read by the month-2 build of 2026-11-30 (its first week).
--   4859c16b-c5c3-4f1b-9702-321d3867bfcf: read by the job of 2026-12-07 that wrote month 2, week 2.
UPDATE coach_notes SET used_month_number = 2, used_week_num = 1
  WHERE id = '159ca4b0-85bf-4c94-b871-d4fe3a6ccd1a' AND consumed_programming_at IS NOT NULL AND used_month_number IS NULL;
UPDATE coach_notes SET used_month_number = 2, used_week_num = 2
  WHERE id = '4859c16b-c5c3-4f1b-9702-321d3867bfcf' AND consumed_programming_at IS NOT NULL AND used_month_number IS NULL;

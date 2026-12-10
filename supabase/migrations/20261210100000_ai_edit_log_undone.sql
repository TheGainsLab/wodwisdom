-- An Undo is recorded as an Undo (2026-12-10).
--
-- ai_edit_log.outcome allowed only 'accepted' and 'refused', so a change the
-- member undid was saved as 'refused', the same as one that never applied.
-- The coach is now told which of its changes are in force and which the
-- member undid (coach-changes-text.ts), so the two have to be told apart.
--
-- RUN THIS BEFORE deploying apply-block-edit: that function writes 'undone',
-- and the old rule would refuse it.
--
-- The CHECK was declared inline, so it is found by what it constrains rather
-- than by a generated name.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.ai_edit_log'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%refused%'
  LOOP
    EXECUTE format('ALTER TABLE public.ai_edit_log DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.ai_edit_log
  ADD CONSTRAINT ai_edit_log_outcome_check CHECK (outcome IN ('accepted', 'refused', 'undone'));

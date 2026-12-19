-- NOT APPLIED BY THE BUILD. Prepared for the owner to run in the SQL editor.
--
-- D121 (owner, 2026-12-19): when a member puts an Engine day on their
-- calendar, which day of their Engine program it is is saved with it, in the
-- program it belongs to. Until now the calendar kept only the catalog
-- workout, and the day number was worked out afterwards as "the first day of
-- their program that uses it", which can be the wrong day on the programs
-- where one workout is used on several days.
--
-- Rows already on the calendar (59 when read on 2026-12-19, none for today or
-- later) are not changed: nothing saved says which day they were.
--
-- Safe to run before or after the release: the server saves and reads the
-- calendar without these columns until they exist.

ALTER TABLE training_schedule ADD COLUMN IF NOT EXISTS engine_position integer NULL;
ALTER TABLE training_schedule ADD COLUMN IF NOT EXISTS engine_program text NULL;
COMMENT ON COLUMN training_schedule.engine_position IS 'For an Engine day: which day of the member''s Engine program it is (engine_program_mapping.program_sequence_order), saved when it was scheduled. NULL on rows saved before 2026-12-19.';
COMMENT ON COLUMN training_schedule.engine_program IS 'The Engine program engine_position belongs to.';

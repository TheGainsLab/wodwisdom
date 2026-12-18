-- Stage 7e: one member per competition athlete (owner decision, 2026-12-18).
--
-- The server already refuses a link to an athlete another member holds
-- (competition-link). Two saves at the same moment could both pass that
-- check; this rule makes the database refuse the second one.
-- Checked 2026-12-18: 46 members are linked and no athlete is held twice.

CREATE UNIQUE INDEX IF NOT EXISTS athlete_profiles_one_member_per_competition_athlete
  ON public.athlete_profiles (competition_athlete_id)
  WHERE competition_athlete_id IS NOT NULL AND competition_athlete_id <> '';

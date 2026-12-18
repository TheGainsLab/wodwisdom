-- Stage 7e: the lift levels A/B/C are a relic (owner, D53: "Remove them").
-- Nothing has worked them out, saved them or read them since stage 5; no
-- code in the repository names these columns.

ALTER TABLE public.athlete_profiles
  DROP COLUMN IF EXISTS squat_level,
  DROP COLUMN IF EXISTS bench_level,
  DROP COLUMN IF EXISTS deadlift_level,
  DROP COLUMN IF EXISTS snatch_level,
  DROP COLUMN IF EXISTS clean_jerk_level;

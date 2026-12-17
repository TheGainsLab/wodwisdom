-- Stage 4d-2: what the save keeps about a metcon's power.
--
-- body_mass_was_default: true when the power service used its default
--   bodyweight (84 kg men, 64 kg women) because none was on file. Null on
--   results saved before this, and on results with no power.
-- power_skip_reason: why a metcon has no power (no_gender, capped,
--   movement_not_computed, ...). Null when it has power, and on results
--   saved before this.
-- power_skip_detail: the movements of that metcon, and the service's reply
--   when it could not compute every movement.
ALTER TABLE workout_log_blocks
  ADD COLUMN IF NOT EXISTS body_mass_was_default boolean,
  ADD COLUMN IF NOT EXISTS power_skip_reason text,
  ADD COLUMN IF NOT EXISTS power_skip_detail jsonb;

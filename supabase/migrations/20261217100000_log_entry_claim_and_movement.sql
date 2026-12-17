-- The Rx tap moves to the server (stage 4, owner 2026-12-16).
--
-- Until now the tap a member made on a movement (Rx or Modify) was not
-- stored. On reopening a saved block the page compared the saved sets with
-- the plan to work out which it had been, and matched saved sets to written
-- movements by the movement's name.
--
-- Two facts are now stored with every saved set:
--   claim                what was tapped: 'rx' (done as written) or 'mod'
--                        (changed). Null on sets saved before this, and on a
--                        metcon saved with no tap.
--   program_movement_id  the written movement the set belongs to. Null on
--                        sets saved before this. Set to null if that written
--                        movement is later deleted (a coach edit replaces a
--                        block's movements); the set then falls back to the
--                        movement of the same name.
--
-- Old rows are left as they are (owner): they keep showing Rx or Modify by
-- comparison with the plan, now worked out by the server.

ALTER TABLE workout_log_entries
  ADD COLUMN IF NOT EXISTS claim text
    CHECK (claim IS NULL OR claim IN ('rx', 'mod')),
  ADD COLUMN IF NOT EXISTS program_movement_id uuid
    REFERENCES program_movements_v2(id) ON DELETE SET NULL;

COMMENT ON COLUMN workout_log_entries.claim IS
  'What the member tapped for this set''s movement: rx (done as written) or mod (changed). Null on sets saved before 2026-12-17.';
COMMENT ON COLUMN workout_log_entries.program_movement_id IS
  'The written movement this set belongs to. Null on sets saved before 2026-12-17, or once that movement is deleted.';

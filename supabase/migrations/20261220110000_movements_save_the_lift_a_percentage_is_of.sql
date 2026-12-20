-- PREPARED. NOT APPLIED BY THE BUILD. Run in the SQL editor BEFORE the build 17
-- functions are deployed: they read this column.
--
-- A written movement's percentage is a percentage of one named lift's max.
-- Until now the lift was saved only when the movement counted toward it; an
-- accessory loaded off a parent lift (a Romanian deadlift at 65% of the
-- deadlift max) had nowhere to save which lift. This column saves it, so the
-- weight can always be traced to the max it came from.
ALTER TABLE program_movements_v2 ADD COLUMN IF NOT EXISTS load_lift text;

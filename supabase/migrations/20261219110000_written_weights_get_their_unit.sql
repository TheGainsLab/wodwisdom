-- Written program weights with no unit get the member's own unit
-- (owner, 2026-12-19, D109).
--
-- 54 of the 7,784 weights written into members' programs were saved with a
-- number and no unit (counted 2026-12-19). Every reader then had to put a
-- unit in its place, and they did not all pick the same one. The unit a
-- program is written in is the member's own, saved on their profile, so
-- that is what each of these rows is given. All 357 profiles have a unit.
--
-- A row whose owner has no unit saved is left as it is (there are none).
-- Nothing else is changed: the numbers are not touched.
--
-- NOT APPLIED BY THE BUILD. The owner runs it in the Supabase SQL editor.
-- To look first, run the SELECT; then the UPDATE.

-- 1. Look: how many rows, and which unit each would get.
SELECT ap.units AS unit_to_write, COUNT(*) AS weights
FROM program_movements_v2 m
JOIN program_blocks_v2 b ON b.id = m.block_id
JOIN program_workouts w ON w.id = b.program_workout_id
JOIN programs p ON p.id = w.program_id
JOIN athlete_profiles ap ON ap.user_id = p.user_id
WHERE m.weight IS NOT NULL
  AND m.weight_unit IS NULL
GROUP BY ap.units;

-- 2. Write it.
UPDATE program_movements_v2 m
SET weight_unit = ap.units
FROM program_blocks_v2 b
JOIN program_workouts w ON w.id = b.program_workout_id
JOIN programs p ON p.id = w.program_id
JOIN athlete_profiles ap ON ap.user_id = p.user_id
WHERE b.id = m.block_id
  AND m.weight IS NOT NULL
  AND m.weight_unit IS NULL
  AND ap.units IN ('lbs', 'kg');

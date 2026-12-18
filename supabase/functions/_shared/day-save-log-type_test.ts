/**
 * A new day's log always has a type. The day page stopped sending one on
 * 2026-12-17; the save then created the log with none, the database refused
 * it, and no member could save the first block of a new day until this fix.
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert } from "jsr:@std/assert";

Deno.test("the save gives a new log the type \"other\" when the page sends none", () => {
  const s = Deno.readTextFileSync(new URL("../save-workout-block/index.ts", import.meta.url));
  const at = s.indexOf("const workoutType =");
  assert(at > 0, "the save no longer works out the log's type");
  const rule = s.slice(at, s.indexOf(";", at));
  assert(rule.includes("body.workout_type != null"), "a type that was not sent is not caught");
  assert(/:\s*"other"$/.test(rule.trim()), "a missing type does not fall back to \"other\"");
  // The page sends no type, so the server must not depend on one.
  const page = Deno.readTextFileSync(new URL("../../../src/pages/DayPage.tsx", import.meta.url));
  assert(!page.includes("workout_type:"), "the day page sends a type again: check the save still agrees");
});

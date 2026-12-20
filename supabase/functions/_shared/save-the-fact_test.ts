// D95 (owner, 2026-12-18): "If the information is there … save exactly what's
// there. No guessing no inferring no recreating not throwing it away."
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { engineWorkoutOfSession, savedWorkoutIdOf } from "./member-record.ts";

const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test("an Engine session is saved with the workout it was, and that is what is read back", () => {
  assert(read("../engine-session-save/index.ts").includes("workout_id: workout.id,"));
  const saved: Any = { id: "w-saved", day_type: "interval", day_number: 7 };
  const catalog: Any = { id: "w-catalog", day_type: "interval", day_number: 40 };
  const session: Any = { created_at: "2026-12-19T10:00:00Z", program_version: "main_5day", sequence_position: 40, program_day_number: 40, day_type: "interval", workout_data: { workout_id: "w-saved" } };
  assertEquals(savedWorkoutIdOf(session), "w-saved");
  // The saved id is the answer: the catalog day at that position is not looked at.
  assertEquals(engineWorkoutOfSession(session, [], new Map([["w-saved", saved]]), new Map([[40, catalog]])), saved);
  // A saved id whose workout cannot be found gives none; nothing is put in its place.
  assertEquals(engineWorkoutOfSession(session, [], new Map(), new Map([[40, catalog]])), null);
  // A session saved before the id was kept does not say.
  assertEquals(savedWorkoutIdOf({ workout_data: { total_intervals: 5 } }), null);
});

Deno.test("nothing is called what nobody called it", () => {
  const history = read("./training-history.ts");
  assert(history.includes('return "Metcon";') && history.includes('if (/FOR TIME/.test(t)) return "For Time";'));
  const text = read("./member-record-text.ts");
  assert(!text.includes("a standing preference") && text.includes("different dates"));
  assert(!read("./coach-changes-text.ts").includes("In force."));
  const engine = read("./engine-section.ts");
  assert(engine.includes("monthFirstIsTrial(monthFirst)") && engine.includes("no target saved on any of them"));
});

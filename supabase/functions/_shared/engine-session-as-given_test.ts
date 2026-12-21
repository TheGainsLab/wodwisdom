// deno test supabase/functions/_shared/engine-session-as-given_test.ts --no-check --allow-all
//
// A LOGGED ENGINE SESSION IS WRITTEN AS IT WAS GIVEN (founder, 2026-12-09:
// "we need one rule, never 'otherwise'").
//
// The session record saves three totals: how many intervals, total work and
// total rest. The line in the member's text used to divide them, which gave
// 3:00 of rest for a session of 4:00 rests and invented an interval on a
// mixed day. The line now carries the stored workout the session was.
//
//   1. a day of equal intervals is written "5 x (3:00 Work @ 80–110%, 1:00 Rest)",
//      with the intensity the day asked for;
//   2. a mixed day is written block by block, every segment;
//   3. the work and rest are not worked out from the saved totals (the
//      session's length in minutes still is: work plus rest);
//   4. which stored workout a session was: the day the sequencer wrote for
//      that position before the session, else the catalog day, and only a
//      workout of the session's own type;
//   5. the pattern reaches the member's text.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { describeEngineDay, describeEngineDayPattern } from "./engine-day-text.ts";
import { engineWorkoutOfSession, loadMemberRecord } from "./member-record.ts";
import { memberTextFromRecord } from "./member-record-text.ts";
import { formatEngineSession } from "./training-history.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const day = (over: Any): Any => ({
  id: "w", program_type: "main_5day", day_number: 1, day_type: "interval", phase: 1, month: 1, block_count: 1, set_rest_seconds: null,
  block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, ...over,
});
/** Catalog day 279: five 3:00 intervals with 1:00 between. */
const EQUAL = day({ id: "cat279", day_number: 279, block_1_params: { rounds: 5, paceRange: [0.8, 1.1], restDuration: 60, workDuration: 180, workProgression: "consistent" } });
/** Two blocks of different work and rest, 2:00 between them. */
const MIXED = day({
  id: "cat602", day_number: 602, day_type: "atomic", block_count: 2, set_rest_seconds: 120,
  block_1_params: { rounds: 5, paceRange: "max_effort", restDuration: 52, workDuration: 8, workProgression: "consistent" },
  block_2_params: { rounds: 4, paceRange: [0.75, 1], restDuration: 60, workDuration: 120, workProgression: "consistent" },
});

const session = (over: Any = {}): Any => ({
  id: "s1", date: "2026-12-01", created_at: "2026-12-01T10:00:00Z", completed: true,
  program_version: "main_5day", sequence_position: 40, program_day_number: 279, day_type: "interval",
  modality: "c2_row_erg", units: "meters", target_pace: "245.0", actual_pace: "249.1", total_output: "3487", performance_ratio: "1.02",
  average_heart_rate: null, peak_heart_rate: null, perceived_exertion: 7,
  // Saved by the day page: 5 intervals, 15:00 of work, 4:00 of rest.
  workout_data: { total_intervals: 5, total_rest_time: 240, total_work_time: 900, avg_work_rest_ratio: 3.75, intervals_completed: 5 },
  ...over,
});

Deno.test("1. a day of equal intervals is written as it was given", () => {
  const line = formatEngineSession({ ...session(), workout: EQUAL });
  assert(line.includes("5 x (3:00 Work @ 80–110%, 1:00 Rest)"), line);
});

Deno.test("2. a mixed day is written block by block, every segment", () => {
  const line = formatEngineSession({ ...session({ day_type: "atomic" }), workout: MIXED });
  assert(line.includes("5 x (0:08 Max Effort @ MAX, 0:52 Rest); then 2:00 rest between blocks; then 4 x (2:00 Work @ 75–100%, 1:00 Rest)"), line);
  // Eleven segments that do not repeat are all written.
  const ladder = day({ block_count: 4, block_1_params: { rounds: 1, workDuration: 60, restDuration: 0, paceRange: [0.8, 1] }, block_2_params: { rounds: 1, workDuration: 120, restDuration: 0, paceRange: [0.8, 1] }, block_3_params: { rounds: 1, workDuration: 180, restDuration: 0, paceRange: [0.8, 1] }, block_4_params: { rounds: 1, workDuration: 240, restDuration: 0, paceRange: [0.8, 1] } });
  const pattern = describeEngineDayPattern(ladder);
  for (const t of ["1:00 Work", "2:00 Work", "3:00 Work", "4:00 Work"]) assert(pattern.includes(t), pattern);
  assert(!/more segments/.test(pattern), pattern);
});

Deno.test("3. the work and rest are not worked out from the saved totals", () => {
  // The same workout, with saved totals that are wrong in every way.
  const a = formatEngineSession({ ...session(), workout: EQUAL });
  const b = formatEngineSession({ ...session({ workout_data: { total_intervals: 7, total_rest_time: 999, total_work_time: 900, avg_work_rest_ratio: 1, intervals_completed: 3 } }), workout: EQUAL });
  const pattern = (l: string) => l.slice(l.indexOf("5 rounds"), l.indexOf("))") + 2);
  assertEquals(pattern(a), "5 rounds · 3:00 work / 1:00 rest (segment by segment: 5 x (3:00 Work @ 80–110%, 1:00 Rest))");
  assertEquals(pattern(b), pattern(a));
  // The old divided figure, "5x180s/48s", is gone, with or without a workout.
  for (const l of [a, b, formatEngineSession({ ...session(), workout: null })]) assert(!/\d+x\d+s\/\d+s/.test(l), l);
  // What the chat is given on an Engine day is unchanged: targets and the total stay.
  // The screen's own line first (one wording for the member and the Coach), then every segment.
  assertEquals(describeEngineDay(EQUAL), "5 rounds · 3:00 work / 1:00 rest (segment by segment: 5 x (3:00 Work @ 80–110%, 1:00 Rest)); 15:00 of work");
});

Deno.test("4. which stored workout a session was", () => {
  const written = day({ id: "gen1", program_type: "gen:x", day_number: 0, block_1_params: { rounds: 3, paceRange: [0.8, 1], restDuration: 90, workDuration: 240 } });
  const byId = new Map([["gen1", written]]);
  const catalog = new Map([[279, EQUAL]]);
  const at = (created_at: string) => [{ program_version: "main_5day", sequence_position: 40, engine_workout_id: "gen1", created_at }];
  // A day the sequencer wrote stood at that position before the session, and the
  // session does not say which it was: none is given (D115).
  assertEquals(engineWorkoutOfSession(session(), at("2026-11-30T00:00:00Z"), byId, catalog), null);
  // Written after the session was saved: the catalog day.
  assertEquals(engineWorkoutOfSession(session(), at("2026-12-02T00:00:00Z"), byId, catalog)?.id, "cat279");
  // Another position, or another program: the catalog day.
  assertEquals(engineWorkoutOfSession(session({ sequence_position: 41 }), at("2026-11-30T00:00:00Z"), byId, catalog)?.id, "cat279");
  assertEquals(engineWorkoutOfSession(session({ program_version: "main_3day" }), at("2026-11-30T00:00:00Z"), byId, catalog)?.id, "cat279");
  // A session whose type is not the catalog day's: none.
  assertEquals(engineWorkoutOfSession(session({ day_type: "time_trial", sequence_position: null }), [], byId, catalog), null);
});

/** A database that answers each table with the rows given. */
function db(tables: Record<string, unknown[]>) {
  const supa: Any = {
    from(table: string) {
      const answer = (one: boolean) => {
        const rows = tables[table] ?? [];
        return Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
      };
      let none = false;
      const q: Any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (ok: Any, bad: Any) => (none ? Promise.resolve({ data: [], error: null }) : answer(false)).then(ok, bad);
          if (prop === "maybeSingle" || prop === "single") return () => answer(true);
          if (prop === "not") return () => { none = true; return q; };
          return () => q;
        },
      });
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  return supa;
}

Deno.test("5. the pattern reaches the member's text", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const record = await loadMemberRecord(db({
    athlete_profiles: [{ age: 41, gender: "male", units: "lbs", bodyweight: 190, days_per_week: 5, lifts: {}, skills: {}, conditioning: {}, equipment: {}, engine_program_version: "main_5day", engine_current_day: 41 }],
    profiles: [{ timezone: "UTC" }],
    user_entitlements: [{ id: "e1", feature: "engine", expires_at: null }],
    engine_workout_sessions: [session({ date: today, created_at: `${today}T10:00:00Z` })],
    engine_workouts: [EQUAL],
    movements: [{ display_name: "Back Squat" }],
  }), "u", { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS });
  const text = memberTextFromRecord(record).text;
  assert(/Engine Interval: C2 Row Erg[^\n]*5 x \(3:00 Work @ 80–110%, 1:00 Rest\)[^\n]*3487 meters/.test(text), text.split("\n").filter((l) => l.includes("Engine")).join("\n"));
});

Deno.test("the Coach is given the structure in the day screen's own words", async () => {
  const { structureLine, describeWorkout } = await import("./engine-structure.ts");
  // The line the Coach reads is made of the very lines the day page is sent.
  assertEquals(structureLine(EQUAL as never), describeWorkout(EQUAL as never).blocks.map((b) => b.long).join("; "));
  assert(describeEngineDay(EQUAL).startsWith(structureLine(EQUAL as never)));
  assert(structureLine(MIXED as never).startsWith("Block 1: "));
});

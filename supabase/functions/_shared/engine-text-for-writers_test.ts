// deno test supabase/functions/_shared/engine-text-for-writers_test.ts --no-check --allow-all
//
// THE ENGINE TEXT, FOR EVERY READER (founder, 2026-12-09).
//
//   1. a logged Engine session's length is its work time, added up from the
//      stored workout: "15:00 of work", where it used to say "19min" (work
//      and rest together, from the saved totals);
//   2. a session that points at no stored workout has no length written;
//   3. a time trial is a session like any other: it is in what they logged,
//      with its effort and heart rate, and nothing fetches those from elsewhere;
//   4. THEIR ENGINE says of a time trial only what it alone does: the pace in
//      force on each machine. Earlier ones are counted like any session type;
//   5. a program writer is given THEIR ENGINE, the coach's own section, in
//      place of the one-line note;
//   6. the builds read the Engine in full, and the metcon writer's Engine
//      instruction says where it is.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { describeEngineDayWork } from "./engine-day-text.ts";
import { engineSectionText } from "./engine-section.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS, memberTextFromRecord, sectionsText } from "./member-record-text.ts";
import { loadMemberRecord } from "./member-record.ts";
import { METCON_COMPOSER_ENGINE_ADDENDUM } from "./metcon-composer-prompt.ts";
import { formatEngineSession } from "./training-history.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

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

const day = (over: Any): Any => ({
  id: "w", program_type: "main_5day", day_number: 1, day_type: "interval", phase: 1, month: 1, block_count: 1, set_rest_seconds: null,
  block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, ...over,
});
/** Five 3:00 intervals with 1:00 between: 15:00 of work, 4:00 of rest. */
const EQUAL = day({ id: "cat279", day_number: 279, block_1_params: { rounds: 5, paceRange: [0.8, 1.1], restDuration: 60, workDuration: 180, workProgression: "consistent" } });
/** Five 0:08 efforts, then four 2:00 intervals: 8:40 of work. */
const MIXED = day({
  id: "cat602", day_number: 602, day_type: "atomic", block_count: 2, set_rest_seconds: 120,
  block_1_params: { rounds: 5, paceRange: "max_effort", restDuration: 52, workDuration: 8, workProgression: "consistent" },
  block_2_params: { rounds: 4, paceRange: [0.75, 1], restDuration: 60, workDuration: 120, workProgression: "consistent" },
});

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const session = (over: Any = {}): Any => ({
  id: "s1", date: daysAgo(3), created_at: `${daysAgo(3)}T10:00:00Z`, completed: true,
  program_version: "main_5day", sequence_position: 40, program_day_number: 279, program_day: 279, day_type: "interval",
  modality: "c2_row_erg", units: "meters", target_pace: "245.0", actual_pace: "249.1", total_output: "3487", performance_ratio: "1.02",
  average_heart_rate: null, peak_heart_rate: null, perceived_exertion: 7,
  // Saved by the day page: 15:00 of work and 4:00 of rest.
  workout_data: { total_intervals: 5, total_rest_time: 240, total_work_time: 900, avg_work_rest_ratio: 3.75, intervals_completed: 5 },
  ...over,
});

Deno.test("1. a logged session's length is its work time, from the stored workout", () => {
  const line = formatEngineSession({ ...session(), workout: EQUAL });
  assert(line.includes("C2 Row Erg the day as given: 15:00 of work, 5 rounds · 3:00 work / 1:00 rest (segment by segment: 5 x (3:00 Work @ 80–110%, 1:00 Rest)), 3487 meters"), line);
  assert(!line.includes("19min") && !/\d+min\b/.test(line), line);
  assertEquals(describeEngineDayWork(MIXED), "8:40 of work");
  assert(formatEngineSession({ ...session({ day_type: "atomic" }), workout: MIXED }).includes("(segment by segment: 5 x (0:08 Max Effort"));
});

Deno.test("2. a session that points at no stored workout has no length written", () => {
  const line = formatEngineSession({ ...session(), workout: null });
  assert(!line.includes("of work") && !/\d+min\b/.test(line), line);
  // What they did is still there.
  assert(line.includes("3487 meters") && line.includes("RPE 7"), line);
});

// Two time trials on the rower, each saved by the day page as a session too, and one on the bike.
const TRIALS = [
  { modality: "c2_row_erg", units: "meters", calculated_rpm: 251.4, total_output: 2514, date: daysAgo(5), is_current: true, created_at: `${daysAgo(5)}T18:21:12Z` },
  { modality: "c2_row_erg", units: "meters", calculated_rpm: 244, total_output: 2440, date: daysAgo(40), is_current: false, created_at: `${daysAgo(40)}T09:00:03Z` },
  { modality: "echo_bike", units: "cal", calculated_rpm: 14.2, total_output: 142, date: daysAgo(9), is_current: true, created_at: `${daysAgo(9)}T07:00:00Z` },
];
const TRIAL_SESSION = session({
  id: "tt1", date: daysAgo(5), created_at: `${daysAgo(5)}T18:21:10Z`, day_type: "time_trial", target_pace: null, performance_ratio: null,
  actual_pace: "251.4", total_output: "2514", perceived_exertion: 9, average_heart_rate: 171, peak_heart_rate: 184, workout_data: null,
});
const OLD_TRIAL_SESSION = session({
  id: "tt0", date: daysAgo(40), created_at: `${daysAgo(40)}T09:00:01Z`, day_type: "time_trial", target_pace: null, performance_ratio: null,
  actual_pace: "244", total_output: "2440", perceived_exertion: 8, workout_data: null,
});

const PROFILE = {
  age: 41, gender: "male", units: "lbs", bodyweight: 190, days_per_week: 5, session_length_minutes: 60,
  lifts: { back_squat: 300 }, skills: {}, conditioning: {}, equipment: {},
  engine_program_version: "main_5day", engine_current_day: 41, engine_ai_sequencing: false, engine_goal: null,
};
const TABLES = {
  athlete_profiles: [PROFILE],
  profiles: [{ timezone: "UTC" }],
  user_entitlements: [{ id: "e1", feature: "engine", expires_at: null }],
  engine_workout_sessions: [session(), TRIAL_SESSION, OLD_TRIAL_SESSION],
  engine_time_trials: TRIALS,
  engine_programs: [{ id: "main_5day", name: "Year of the Engine", total_days: 720 }],
  movements: [{ display_name: "Back Squat" }],
};
const settings = { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS };
const record = await loadMemberRecord(db(TABLES), "u", settings, ["engine_detail"]);
const count = (text: string, what: string) => text.split(what).length - 1;

Deno.test("3. a time trial is a session like any other: it is in what they logged, with its effort and heart rate", () => {
  const file = memberTextFromRecord(record, { reader: "coach" });
  const logged = file.sections.find((s) => s.key === "logged")!.text;
  const line = logged.split("\n").find((l) => /Engine Time Trial: C2 Row Erg/.test(l)) ?? "";
  assert(line.includes("2514 meters") && line.includes("@251.4 meters/min") && line.includes("HR avg 171/peak 184") && line.includes("RPE 9"), logged);
  // The text has no rule that fetches a time trial's effort from somewhere else.
  const section = read("./engine-section.ts");
  for (const gone of ["perceived_exertion", "heart_rate", "created_at", "SAVED_TOGETHER"]) assert(!section.includes(gone), gone);
  assert(!read("./training-history.ts").includes("withoutEngineTimeTrials"));
});

Deno.test("4. THEIR ENGINE says of a time trial only what it alone does: the pace in force on each machine", () => {
  const text = engineSectionText(PROFILE as Any, record.sections.engine_detail!.data);
  const lines = text.split("\n");
  const at = lines.indexOf("The time-trial pace in force, by machine and unit (it sets every target on that machine and unit):");
  assert(at > 0, text);
  assertEquals(lines.slice(at + 1, at + 3).sort(), [`- c2 row erg in meters: 251.4 meters/min, from ${daysAgo(5)}`, `- echo bike in cal: 14.2 cal/min, from ${daysAgo(9)}`].sort());
  // Earlier time trials are not listed again here: like any session type, they are counted and averaged.
  assert(!text.includes("before it") && !text.includes("244 ("), text);
  const counted = lines.find((l) => l.startsWith("- Time Trial on c2 row erg:") || l.startsWith("- time trial on c2 row erg:")) ?? "";
  assert(counted.includes("2 sessions; no target saved on any of them; best pace 251.4 meters/min; average pace 247.7 meters/min"), text);
});

Deno.test("5. a program writer is given THEIR ENGINE, the coach's own section, in place of the one-line note", () => {
  const builder = memberTextFromRecord(record), coach = memberTextFromRecord(record, { reader: "coach" });
  const of = (f: typeof builder) => f.sections.find((s) => s.key === "engine");
  assert(of(builder) && of(builder)!.text.startsWith("Program: Year of the Engine."));
  assertEquals(of(builder), of(coach));
  const text = sectionsText(builder, BUILDER_SECTIONS);
  assertEquals(count(text, "=== THEIR ENGINE ==="), 1);
  // With no add-on saved the section says so (D117); the one-line Engine note is not in it.
  assert(!text.includes("They also train the Engine") && text.includes("=== ADD-ONS ===\nNone on file."), "the one-line Engine note is still written");
  // The open-day sections stay the chat's.
  for (const k of ["engine_day", "program_day", "evaluation"]) assert(!(BUILDER_SECTIONS as readonly string[]).includes(k), k);
});

Deno.test("6. the builds read the Engine in full, and the metcon writer's instruction says where it is", () => {
  const text = read("./member-record-text.ts"), build = read("../generate-program-v3/index.ts");
  assert(text.includes('{ blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["engine_detail"]);'));
  assert(build.includes('{ blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["engine_detail"]);'));
  assert(METCON_COMPOSER_ENGINE_ADDENDUM.includes("THEIR ENGINE") && /what they logged/.test(METCON_COMPOSER_ENGINE_ADDENDUM));
});

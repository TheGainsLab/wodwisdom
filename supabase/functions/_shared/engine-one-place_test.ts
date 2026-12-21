// deno test supabase/functions/_shared/engine-one-place_test.ts --no-check --allow-all
//
// WHAT AN AI IS TOLD ABOUT A MEMBER'S ENGINE IS IN ONE PLACE, ONE TIME
// (founder, 2026-12-09: "info should be in one place, one time").
//
// The one place is THEIR ENGINE in the member's text (engine-section.ts),
// with their sessions in what they logged. The chat and the briefing used
// to be given the same facts again: an Engine card, "their Engine so far",
// a signals block with energy-system tags, an analytics block and a session
// history.
//
//   1. the chat builds no Engine card, signals, analytics or session history;
//   2. the briefing is handed no Engine text of its own;
//   3. the code that wrote those blocks is gone, and so are the lines that
//      told a reader what to do with them;
//   4. on an Engine day the chat adds only what is on the member's screen;
//   5. how a target is worked out is written once, in the product facts;
//   6. a member's Engine facts are each in the coach's text once.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildEngineDayOnScreen } from "./engine-chat-context.ts";
import { engineSectionText } from "./engine-section.ts";
import { COACH_SECTIONS, memberTextFromRecord, sectionsText } from "./member-record-text.ts";
import { loadMemberRecord } from "./member-record.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

/** The headings and marks of the blocks that repeated the member's Engine. */
const OLD_BLOCKS = [
  "ENGINE ATHLETE CONTEXT", "THEIR ENGINE SO FAR", "ENGINE CONDITIONING SIGNALS", "ENGINE ANALYTICS", "CURRENT TIME TRIAL BASELINES", "Current time-trial baselines",
  "UPCOMING DAYS", "sessions, most recent first", "trains[", "No labels are applied", "HOW A TARGET PACE IS WORKED OUT", "rolling ratio",
];

Deno.test("1. the chat builds no Engine card, signals, analytics or session history", () => {
  const chat = read("../chat/index.ts"), ctx = read("./engine-chat-context.ts");
  for (const gone of [...OLD_BLOCKS, "buildEngineAthleteCard", "coachConditioning", "conditioningRules", "ENGINE_CARD_RULES"]) {
    assert(!chat.includes(gone), `chat/index.ts still has "${gone}"`);
    assert(!ctx.includes(gone), `engine-chat-context.ts still has "${gone}"`);
  }
});

Deno.test("2. the briefing is handed no Engine text of its own", () => {
  const briefing = read("../workout-review/index.ts");
  for (const gone of ["coachConditioning", "conditioning.text", "conditioning.rules", "engine:"]) assert(!briefing.includes(gone), `workout-review still has "${gone}"`);
  assert(briefing.includes(`memberTextFromRecord(record, { reader: "coach" })`));
});

Deno.test("3. the code that wrote the repeats is gone, with what told a reader to use them", () => {
  const state = read("./conditioning-state.ts"), analytics = read("./engine-analytics.ts");
  for (const gone of ["formatConditioningState", "SIGNALS_RULES_RAW", "METRIC_EXPLAINER", "DAY_TYPE_META", "coachConditioning", "sessionStructure", "formatEngineAnalytics", "formatSessionHistory"]) {
    assert(!state.includes(gone), `conditioning-state.ts still has ${gone}`);
  }
  for (const gone of ["formatEngineAnalytics", "computeEngineAnalytics", "formatSessionHistory", "SESSION_HISTORY_RULES", "sessionHistory"]) {
    assert(!analytics.includes(gone), `engine-analytics.ts still has ${gone}`);
  }
  // The sequencer still has its curve and its two counts.
  assert(state.includes("export async function sequencerConditioning(") && state.includes("export function formatSequencerSignals("));
});

const day = (over: Any): Any => ({
  id: "w", program_type: "main_5day", day_number: 1, day_type: "interval", phase: 1, month: 2, block_count: 1, set_rest_seconds: null, base_intensity_percent: null,
  block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, ...over,
});
const MAP_DAY = day({ id: "c19", day_number: 119, day_type: "max_aerobic_power", block_1_params: { rounds: 4, paceRange: [0.85, 1.05], restDuration: 240, workDuration: 240 } });
const WRITTEN = day({ id: "gen19", program_type: "gen:x", day_number: 0, day_type: "hybrid_anaerobic", block_1_params: { rounds: 4, paceRange: [1.1, 1.15], restDuration: 135, workDuration: 60 } });
const today = new Date().toISOString().slice(0, 10);
const session = (over: Any = {}): Any => ({
  id: "s", date: today, created_at: `${today}T10:00:00Z`, completed: true, program_version: "main_3day", sequence_position: 18, program_day_number: 119,
  day_type: "max_aerobic_power", modality: "echo_bike", units: "meters", actual_pace: "641.7", target_pace: "622.4", total_output: "10267", performance_ratio: "1.03",
  perceived_exertion: 8, average_heart_rate: null, peak_heart_rate: null, workout_data: { total_work_time: 960, total_rest_time: 720 }, ...over,
});
const PROFILE: Any = { age: 41, gender: "male", units: "lbs", bodyweight: 190, days_per_week: 5, lifts: {}, skills: {}, conditioning: {}, equipment: {}, engine_program_version: "main_3day", engine_current_day: 19, engine_months_unlocked: 2 };
const TABLES: Record<string, unknown[]> = {
  athlete_profiles: [PROFILE],
  profiles: [{ timezone: "UTC" }],
  user_entitlements: [{ id: "e1", feature: "engine", expires_at: null }],
  engine_workout_sessions: [session()],
  engine_time_trials: [{ modality: "echo_bike", units: "meters", calculated_rpm: 635.3, total_output: 6353, date: "2026-11-24", is_current: true }],
  engine_user_performance_metrics: [{ day_type: "max_aerobic_power", modality: "echo_bike", rolling_avg_ratio: 1.0611, rolling_count: 1, last_5_ratios: [1.03], learned_max_pace: 641.7 }],
  engine_user_day_overrides: [{ program_version: "main_3day", sequence_position: 19, engine_workout_id: "gen19", reason: "ZZ-REASON", created_at: "2026-12-02T00:00:00Z", archived_at: null }],
  engine_programs: [{ id: "main_3day", name: "Year of the Engine (3-Day)", total_days: 432 }],
  engine_program_mapping: [{ program_sequence_order: 19, engine_workout_day_number: 119, week_number: 7, month: 2 }],
  engine_day_types: [{ id: "max_aerobic_power", name: "Max Aerobic Power", coaching_intent: "ZZ-INTENT" }, { id: "hybrid_anaerobic", name: "Hybrid Anaerobic", coaching_intent: "ZZ-INTENT" }],
  engine_workouts: [MAP_DAY, WRITTEN],
  movements: [{ display_name: "Back Squat" }],
};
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
const record = () => loadMemberRecord(db(TABLES), "u", { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["engine_detail"]);

// 2026-12-14: the day's length, and whether a time trial exists for the machine picked.
Deno.test("4a. the day on screen gives its length, and says outright when the machine picked has no time trial", async () => {
  const r = await record();
  const at = (modality: string, units: string) => buildEngineDayOnScreen(db({ ...TABLES, engine_workouts: [WRITTEN], engine_day_types: [TABLES.engine_day_types[1]] }), r.sections.engine_detail!.data, "main_3day", 19, modality, units, 19, []);
  // 4 x 1:00 work with 3 rests of 2:15 is 10:45: summed from the session, never stored.
  const has = await at("echo_bike", "meters");
  assert(has.includes("This session runs 10 minutes 45 seconds in total (work plus rest). A warm-up is not part of it and is extra."), has);
  assert(!has.includes("NO TIME TRIAL"), has);
  // Another machine: no time trial there, and why the other one does not carry over.
  const other = await at("c2_row_erg", "cal");
  assert(other.includes("NO TIME TRIAL is recorded on c2 row erg in cal, so this day has NO personal target for them."), other);
  assert(other.includes("They have a time trial on echo bike, not on c2 row erg"), other);
  assert(other.includes("Without a target, this kind of day is paced by feel (the app's own words): very hard on every effort."), other);
  // The same machine in another unit.
  const unit = await at("echo_bike", "cal");
  assert(unit.includes("Their only time trial on echo bike is in meters"), unit);
});

Deno.test("4. on an Engine day the chat adds only what is on the member's screen", async () => {
  const r = await record();
  // The catalog answers the day the sequencer wrote first; the day text must be that one.
  const text = await buildEngineDayOnScreen(db({ ...TABLES, engine_workouts: [WRITTEN], engine_day_types: [TABLES.engine_day_types[1]] }), r.sections.engine_detail!.data, "main_3day", 19, "echo_bike", "meters", 19, ["4 x 1:00 @ 700 meters/min"]);
  for (const kept of ["Day 19", "Hybrid Anaerobic", "ZZ-REASON", "ZZ-INTENT", "4 rounds · 1:00 work / 2:15 rest (segment by segment: 4 x (1:00 Work @ 110–115%, 2:15 Rest))", "echo bike", "4 x 1:00 @ 700 meters/min"]) assert(text.includes(kept), `"${kept}" is missing:\n${text}`);
  // Nothing of the member's Engine that is not on the screen.
  for (const gone of ["635.3", "641.7", "1.03", "Months unlocked", "Year of the Engine", "block_1_params", ...OLD_BLOCKS]) assert(!text.includes(gone), `"${gone}" is in the day text:\n${text}`);
});

Deno.test("5. how a target is worked out is written once, in the product facts", async () => {
  const chat = read("../chat/index.ts");
  // In words, and once. No formula the Coach could work a target out from (2026-12-16).
  assertEquals(chat.split("- Engine pacing: ").length - 1, 1);
  assert(chat.includes("the app works each target out from three things"));
  assert(!chat.includes("- Engine pacing: target = ") && !chat.includes("× the average of their last five"));
  const section = engineSectionText((await record()).sections.profile.data, (await record()).sections.engine_detail!.data);
  assert(!/Target = |How a target/.test(section), section);
  for (const f of ["./engine-chat-context.ts", "./engine-section.ts", "./engine-screen-targets.ts"]) assert(!/\bTarget = |\btarget = /.test(read(f)), `${f} has a second formula`);
});

Deno.test("6. a member's Engine facts are each in the coach's text once", async () => {
  const r = await record();
  const file = memberTextFromRecord(r, { reader: "coach", engineOpenDay: 19, engineDay: await buildEngineDayOnScreen(db({ ...TABLES, engine_workouts: [WRITTEN] }), r.sections.engine_detail!.data, "main_3day", 19, "echo_bike", "meters", 19, []) });
  const text = sectionsText(file, COACH_SECTIONS);
  const times = (t: string) => text.split(t).length - 1;
  // The time trial in force, the last-five average, the next day, the months unlocked, the day's reason.
  for (const once of ["635.3", "last-five average 1.03", "Their next session is Day 19", "Months unlocked", "ZZ-REASON\""]) assertEquals(times(once), 1, `"${once}" is written ${times(once)} times`);
  // The session is in what they logged, and its pace nowhere else but as the best and the average of its type.
  assertEquals(times("@641.7 meters/min"), 1);
  for (const gone of OLD_BLOCKS) assert(!text.includes(gone), `"${gone}" is in the coach's text`);
  assert(!text.includes("MORE ON THEIR ENGINE"));
});

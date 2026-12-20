// deno test supabase/functions/_shared/engine-one-section_test.ts --no-check --allow-all
//
// THEIR ENGINE IS ONE SECTION OF THE MEMBER'S TEXT (founder, 2026-12-09:
// "info should be in one place, one time").
//
// The section is written from the member record alone, and each fact is in
// it once. It holds facts and arithmetic; it never says what a number means.
//
//   1. where they are: the program, the next day, months unlocked, earlier programs;
//   2. time trials by machine and unit: the one in force, then the earlier ones;
//   3. each session type on each machine: sessions, last-five average, best
//      pace, average pace, average output, over every session;
//   4. a session type with no target says so, and gives no average of targets;
//   5. the days ahead as given, a sequenced day with its day-page reason, and
//      the next time trial;
//   6. how a target is worked out is not in it (it is the same for every member);
//   7. no fact is written twice, no number is unrounded, nothing is judged;
//   8. the section is in the member's text the chat and the briefing read,
//      and not in a builder's;
//   9. a logged session's line carries the intensity the day asked for.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { engineSectionText } from "./engine-section.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS, memberTextFromRecord, sectionsText } from "./member-record-text.ts";
import { loadMemberRecord } from "./member-record.ts";
import { formatEngineSession } from "./training-history.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const day = (over: Any): Any => ({
  id: "w", program_type: "main_5day", day_number: 1, day_type: "interval", phase: 1, month: 2, block_count: 1, set_rest_seconds: null,
  block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, ...over,
});
const MAP_DAY = day({ id: "c19", day_number: 119, day_type: "max_aerobic_power", block_1_params: { rounds: 4, paceRange: [0.85, 1.05], restDuration: 240, workDuration: 240 } });
const DEVOUR = day({ id: "c20", day_number: 120, day_type: "devour", block_1_params: { rounds: 4, paceRange: [0.92, 0.96], restDuration: 60, workDuration: 180 } });
const TRIAL = day({ id: "c21", day_number: 121, day_type: "time_trial", block_1_params: { rounds: 1, paceRange: "max_effort", restDuration: 0, workDuration: 600 } });
const WRITTEN = day({ id: "gen19", program_type: "gen:x", day_number: 0, day_type: "hybrid_anaerobic", block_1_params: { rounds: 4, paceRange: [1.1, 1.15], restDuration: 135, workDuration: 60 } });

const session = (over: Any = {}): Any => ({
  id: "s", date: "2026-11-20", created_at: "2026-11-20T10:00:00Z", program_version: "main_3day", sequence_position: 10, program_day_number: 119,
  day_type: "max_aerobic_power", modality: "echo_bike", units: "meters", actual_pace: "640", target_pace: "620", total_output: "10240", performance_ratio: "1.03",
  perceived_exertion: 8, average_heart_rate: null, peak_heart_rate: null, workout_data: null, ...over,
});

const PROFILE: Any = { engine_program_version: "main_3day", engine_current_day: 19, engine_months_unlocked: 2 };
const ENGINE: Any = {
  sessions: [
    session({ id: "s5", date: "2026-12-01", actual_pace: "708.222222222222", total_output: "11331.5555" }),
    session({ id: "s4", date: "2026-11-20" }),
    session({ id: "s3", date: "2026-11-12", day_type: "anaerobic", actual_pace: "887", target_pace: null, total_output: "2600", performance_ratio: "1.4" }),
    session({ id: "s2", date: "2026-11-08", day_type: "time_trial", actual_pace: "601", target_pace: null, total_output: "6010" }),
    session({ id: "s1", date: "2026-10-28", program_version: "main_5day", modality: "c2_ski_erg", day_type: "interval", actual_pace: "232.3", target_pace: "225", total_output: "3484.5" }),
  ],
  timeTrials: [
    { modality: "echo_bike", units: "meters", calculated_rpm: 635.3, total_output: 6353, date: "2026-11-24", is_current: true },
    { modality: "echo_bike", units: "meters", calculated_rpm: 601, total_output: 6010, date: "2026-11-08", is_current: false },
    { modality: "c2_ski_erg", units: "meters", calculated_rpm: 225.4, total_output: 2254, date: "2026-10-28", is_current: true },
  ],
  pacing: [
    { day_type: "max_aerobic_power", modality: "echo_bike", rolling_avg_ratio: 1.0611111, rolling_count: 2, last_5_ratios: [1.03, 1.09], learned_max_pace: 708.222222222222 },
    { day_type: "anaerobic", modality: "echo_bike", rolling_avg_ratio: 1.4, rolling_count: 1, last_5_ratios: [1.4], learned_max_pace: 887 },
    { day_type: "interval", modality: "c2_ski_erg", rolling_avg_ratio: 1.04, rolling_count: 1, last_5_ratios: [1.04], learned_max_pace: 232.3 },
  ],
  preferences: [{ modality: "last_selected", primary_unit: "meters", secondary_unit: "echo_bike" }],
  dayOverrides: [{ program_version: "main_3day", sequence_position: 19, engine_workout_id: "gen19", reason: "Efforts of a minute or two are where you have the most room.", created_at: "2026-12-02T00:00:00Z", archived_at: null }],
  dayOverridesRetired: [],
  sequencedDays: [WRITTEN],
  catalogDays: [MAP_DAY],
  program: {
    programs: [{ id: "main_3day", name: "Year of the Engine (3-Day)", total_days: 432 }, { id: "main_5day", name: "Year of the Engine", total_days: 720 }],
    days: [
      { program_sequence_order: 18, engine_workout_day_number: 118, week_number: 6, month: 2 },
      { program_sequence_order: 19, engine_workout_day_number: 119, week_number: 7, month: 2 },
      { program_sequence_order: 20, engine_workout_day_number: 120, week_number: 7, month: 2 },
      { program_sequence_order: 21, engine_workout_day_number: 121, week_number: 7, month: 2 },
      { program_sequence_order: 22, engine_workout_day_number: 119, week_number: 8, month: 3 },
    ],
    daysAhead: [MAP_DAY, DEVOUR, TRIAL],
    // The day that opens month 2 (catalog day 118) is stored as a time trial.
    monthFirstTrialDayNumbers: [118],
    dayTypes: [{ id: "max_aerobic_power", name: "Max Aerobic Power" }, { id: "devour", name: "Devour" }, { id: "time_trial", name: "Time Trial" }, { id: "hybrid_anaerobic", name: "Hybrid Anaerobic" }, { id: "anaerobic", name: "Anaerobic" }, { id: "interval", name: "Interval" }],
  },
};
const TEXT = engineSectionText(PROFILE, ENGINE);
const lineWith = (t: string) => TEXT.split("\n").find((l) => l.includes(t)) ?? "";

Deno.test("1. where they are", () => {
  assert(TEXT.includes("Program: Year of the Engine (3-Day). Their next session is Day 19 of 432 (Month 2, Week 7)."), TEXT);
  assert(TEXT.includes("Months unlocked: 2 (through Day 21)."), TEXT);
  assert(TEXT.includes("On this program: 4 completed sessions, 2026-11-08 to 2026-12-01."), TEXT);
  assert(TEXT.includes("On another program (Year of the Engine): 1 completed session, 2026-10-28."), TEXT);
  assert(TEXT.includes("Machine they chose last: echo bike, in meters."), TEXT);
});

Deno.test("2. time trials by machine and unit", () => {
  assertEquals(lineWith("- echo bike in meters"), "- echo bike in meters: 635.3 meters/min, from 2026-11-24");
  assertEquals(lineWith("- c2 ski erg in meters"), "- c2 ski erg in meters: 225.4 meters/min, from 2026-10-28");
  // A machine trained on with no time trial is said to have none.
  const more = engineSectionText(PROFILE, { ...ENGINE, sessions: [...ENGINE.sessions, session({ id: "s6", modality: "rower" })] });
  assert(more.includes("- rower: none"), more);
});

Deno.test("3. each session type on each machine, with its arithmetic", () => {
  assertEquals(
    lineWith("- Max Aerobic Power on echo bike"),
    "- Max Aerobic Power on echo bike: 2 sessions; last-five average 1.09; best pace 708.2 meters/min; average pace 674.1 meters/min; average output 10785.8 meters",
  );
  // Sessions on an earlier program count too.
  assert(lineWith("- Interval on c2 ski erg").includes("1 session; last-five average 1.03; best pace 232.3 meters/min"), TEXT);
  // A time trial is a session type like any other (2026-12-09): counted here, with no target.
  assert(/^- time trial on echo bike: 1 session; no target saved on any of them; best pace 601 meters\/min/im.test(TEXT), TEXT);
});

Deno.test("4. a session type with no target says so", () => {
  const line = lineWith("- Anaerobic on echo bike");
  assert(line.includes("1 session; no target saved on any of them; best pace 887 meters/min"), line);
  assert(!line.includes("last-five"), line);
});

Deno.test("5. the days ahead, and the next time trial", () => {
  // The day the sequencer wrote is the one written, with what their day page says.
  assert(TEXT.includes(`- Day 19 (Month 2, Week 7): Hybrid Anaerobic — 4 rounds · 1:00 work / 2:15 rest (segment by segment: 4 x (1:00 Work @ 110–115%, 2:15 Rest)); 4:00 of work; 10 minutes 45 seconds in total (work plus rest). Written for them by the AI sequencer; their day page says: "Efforts of a minute or two are where you have the most room."`), TEXT);
  assert(TEXT.includes("- Day 20 (Month 2, Week 7): Devour — 4 rounds · 3:00 work / 1:00 rest (segment by segment: 4 x (3:00 Work @ 92–96%, 1:00 Rest)); 12:00 of work"), TEXT);
  // Each day's length is summed from the session itself, work plus rest (2026-12-14).
  assert(TEXT.includes("12:00 of work; 15 minutes in total (work plus rest)"), TEXT);
  assert(TEXT.includes("Next scheduled time trial: Day 21."), TEXT);
  // Days before their next one are not written.
  assert(!TEXT.includes("- Day 18 "), TEXT);
});

Deno.test("6. how a target is worked out is not in the section", () => {
  assert(!/Target = |How a target|Max-effort work has no target/.test(TEXT), TEXT);
  // The day page open on their screen is written in its own section, not here.
  const open = engineSectionText(PROFILE, ENGINE, { openDay: 19 });
  assert(open.includes("- Day 19 (Month 2, Week 7): the day page open on their screen now"), open);
  assert(!open.includes("Efforts of a minute or two"), open);
});

Deno.test("7. each fact once, rounded, and nothing judged", () => {
  // The time trial in force, the best pace and the next day are each written once.
  for (const once of ["635.3", "708.2", "Their next session is Day 19", "Next scheduled time trial"]) {
    assertEquals(TEXT.split(once).length - 1, 1, `"${once}" is written ${TEXT.split(once).length - 1} times`);
  }
  // No number runs past one decimal place (the ratio has two).
  assert(!/\d\.\d{3,}/.test(TEXT), TEXT.match(/\S*\d\.\d{3,}\S*/)?.[0]);
  // No energy-system tags, no list of single ratios, no verdicts.
  for (const judged of [/trains\[/, /\broot\b/, /\[\d\.\d\d,/, /\b(strong|weak|lagging|behind|ahead|stale|uncalibrated)\b/i]) {
    assert(!judged.test(TEXT), `${judged} is in the section`);
  }
});

Deno.test("a member with no Engine has no section", () => {
  assertEquals(engineSectionText({}, { ...ENGINE, sessions: [], timeTrials: [], pacing: [], preferences: [], dayOverrides: [], sequencedDays: [], catalogDays: [], program: { programs: [], days: [], daysAhead: [], dayTypes: [] } }), "");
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

Deno.test("8. the section is in the coach's text and a builder's, in the same words, read from the record", async () => {
  const tables = {
    athlete_profiles: [{ age: 41, gender: "male", units: "lbs", bodyweight: 190, days_per_week: 5, lifts: {}, skills: {}, conditioning: {}, equipment: {}, ...PROFILE }],
    profiles: [{ timezone: "UTC" }],
    user_entitlements: [{ id: "e1", feature: "engine", expires_at: null }],
    engine_workout_sessions: ENGINE.sessions,
    engine_time_trials: ENGINE.timeTrials,
    engine_user_performance_metrics: ENGINE.pacing,
    engine_programs: ENGINE.program.programs,
    engine_program_mapping: ENGINE.program.days,
    engine_day_types: ENGINE.program.dayTypes,
    engine_workouts: [MAP_DAY, DEVOUR, TRIAL],
    movements: [{ display_name: "Back Squat" }],
  };
  const settings = { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS };
  const record = await loadMemberRecord(db(tables), "u", settings, ["engine_detail"]);
  const file = memberTextFromRecord(record, { reader: "coach" });
  const coach = sectionsText(file, COACH_SECTIONS);
  assert(coach.includes("=== THEIR ENGINE ===\nProgram: Year of the Engine (3-Day). Their next session is Day 19 of 432"), coach.slice(0, 400));
  assert(coach.includes("- echo bike in meters: 635.3 meters/min, from 2026-11-24"), coach);
  // A program writer is given the same section (2026-12-09), not a one-line note.
  const builder = memberTextFromRecord(record);
  assertEquals(builder.sections.find((s) => s.key === "engine"), file.sections.find((s) => s.key === "engine"));
  assert(sectionsText(builder, BUILDER_SECTIONS).includes("=== THEIR ENGINE ===\nProgram: Year of the Engine (3-Day)."));
  assert(!builder.text.includes("They also train the Engine"));
  // A record read without the Engine in full has no such section.
  const plain = memberTextFromRecord(await loadMemberRecord(db(tables), "u", settings));
  assert(!plain.sections.some((s) => s.key === "engine"));
});

Deno.test("9. a logged session's line carries the intensity the day asked for", () => {
  const line = formatEngineSession({ ...session(), workout: MAP_DAY });
  assert(line.includes("4 x (4:00 Work @ 85–105%, 4:00 Rest)"), line);
});

// 2026-12-14: a brand-new member's section said nothing about time trials.
Deno.test("11. a member with no time trial is told so outright, with the time-trial day of their month", () => {
  const none = engineSectionText(PROFILE, { ...ENGINE, timeTrials: [] });
  assert(none.includes("NO TIME TRIAL RECORDED YET, on any machine. Until they do one there is no personal target on any day."), none);
  assert(/The time trial of the month they are in is Day \d+\./.test(none), none);
  // The month's time trial is said only when the day stored there IS one (D95):
  // read and something else, or not read, and the line is not written.
  for (const program of [{ ...ENGINE.program, monthFirstTrialDayNumbers: [] }, { ...ENGINE.program, monthFirstTrialDayNumbers: undefined }]) {
    assert(!/The time trial of the month/.test(engineSectionText(PROFILE, { ...ENGINE, program })));
  }
  // With one on record, the machines without one are said to have none.
  assert(TEXT.includes("A machine or a unit not listed above has NO time trial recorded: there is no personal target on it."), TEXT);
  assert(!TEXT.includes("NO TIME TRIAL RECORDED YET"), TEXT);
});

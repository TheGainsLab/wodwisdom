import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { recordReads } from "./engine-chat-context.ts";
import type { EngineDetailRows } from "./member-record.ts";

const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
const session = (n: number, program: string, modality = "echo_bike") => ({
  id: `s${n}`, date: day(n).slice(0, 10), created_at: day(n), program_version: program, sequence_position: 50 - n, program_day_number: 100 - n,
  day_type: "endurance", modality, units: "cal", performance_ratio: 1, perceived_exertion: 6, average_heart_rate: 150,
  workout_data: { big: true },
});

function engine(over: Partial<EngineDetailRows> = {}): EngineDetailRows {
  return {
    // newest first, as the record holds them
    sessions: [...Array.from({ length: 20 }, (_, i) => session(i + 1, "main")), session(30, "other", "c2_row"), session(120, "main", "ski")],
    timeTrials: [
      { modality: "echo_bike", units: "cal", total_output: 150, calculated_rpm: 15, date: "2026-11-20", is_current: true, created_at: "2026-11-20T10:00:00+00:00" },
      { modality: "echo_bike", units: "cal", total_output: 140, calculated_rpm: 14, date: "2026-09-01", is_current: false, created_at: "2026-09-01T10:00:00+00:00" },
    ],
    pacing: [],
    preferences: [{ modality: "last_selected", primary_unit: "cal", secondary_unit: "echo_bike" }, { modality: "echo_bike", primary_unit: "cal", secondary_unit: null }],
    assessments: [],
    dayOverrides: [
      { program_version: "main", sequence_position: 12, engine_workout_id: "w12", reason: "eased after a hard week" },
      { program_version: "other", sequence_position: 12, engine_workout_id: "x12", reason: null },
      { program_version: "main", sequence_position: 14, engine_workout_id: "w14", reason: null },
    ],
    dayOverridesRetired: [],
    sequencedDays: [],
    ...over,
  };
}

Deno.test("the record's Engine reads: the last 14 sessions of THIS program, with only the columns the block uses", async () => {
  const reads = recordReads("u", { engine_program_version: "main" }, engine(), "main", {});
  const recent = await reads.recentSessions();
  assertEquals(recent.length, 14);
  assertEquals(recent[0].program_day_number, 99);
  assertEquals(Object.keys(recent[0]).sort(), ["average_heart_rate", "date", "day_type", "perceived_exertion", "performance_ratio", "program_day_number", "sequence_position"]);
  assertEquals(recent[0].sequence_position, 49, "the member's own day number is carried");
  const src = await Deno.readTextFile(new URL("./engine-chat-context.ts", import.meta.url));
  assert(src.includes("const dayNumber = s.sequence_position ?? s.program_day_number;"), "the coach is shown the member's day number, not the catalog's");
});

Deno.test("the record's Engine reads: rewritten days are those of this program only", async () => {
  const reads = recordReads("u", { engine_program_version: "main" }, engine(), "main", {});
  assertEquals(await reads.scopedOverride(12), { engine_workout_id: "w12", reason: "eased after a hard week" });
  assertEquals(await reads.scopedOverride(13), null);
  assertEquals(await reads.overridesAt([12, 13, 14]), [{ sequence_position: 12, engine_workout_id: "w12", reason: "eased after a hard week" }, { sequence_position: 14, engine_workout_id: "w14", reason: null }]);
});

Deno.test("the days the sequencer wrote for the member come from the record, by id", () => {
  const reads = recordReads("u", { engine_program_version: "main" }, engine({ sequencedDays: [{ id: "w12", day_type: "endurance" }, { id: "w14", day_type: "anaerobic" }] }), "main", {});
  assertEquals(reads.sequencedDays(["w12"]), [{ id: "w12", day_type: "endurance" }]);
  assertEquals(reads.sequencedDays(["nope"]), []);
});

Deno.test("the record's Engine reads: current baselines, the last chosen machine, and machines of the last 90 days", async () => {
  const reads = recordReads("u", { engine_program_version: "main" }, engine(), "main", {});
  assertEquals(await reads.currentTrials(), [{ modality: "echo_bike", total_output: 150, calculated_rpm: 15, units: "cal", date: "2026-11-20" }]);
  assertEquals(await reads.lastSelected(), { primary_unit: "cal", secondary_unit: "echo_bike" });
  const machines = (await reads.modalities90()).map((m) => m.modality);
  assertEquals(machines.length, 21, "every program counts; the session from 120 days ago does not");
  assert(machines.includes("c2_row") && !machines.includes("ski"));
});

Deno.test("the record's Engine reads: a member with nothing gives no conditioning text and asks for no rewrite", async () => {
  let asked = 0;
  const reads = recordReads("u", { engine_program_version: "main" }, engine({ sessions: [], timeTrials: [], preferences: [], dayOverrides: [] }), "main", {}, () => { asked++; });
  assertEquals(await reads.conditioning(), "");
  assertEquals(asked, 0);
});

Deno.test("the two Engine blocks read no member table themselves", async () => {
  const src = await Deno.readTextFile(new URL("./engine-chat-context.ts", import.meta.url));
  const builders = src.slice(src.indexOf("export async function buildEngineCoachingContext("));
  for (const table of ["engine_workout_sessions", "engine_time_trials", "engine_user_day_overrides", "engine_user_modality_preferences", "engine_assessments", "athlete_profiles", "engine_user_performance_metrics"]) {
    assert(!builders.includes(`"${table}"`), `${table} is read inside a block builder`);
  }
  assert(!builders.includes("userId"), "the builders are not given the member's id: they cannot read the member");
});

Deno.test("session history: one line per day type per machine, newest first, older sessions summarised", async () => {
  const { formatSessionHistory, sessionHistory } = await import("./engine-analytics.ts");
  const s = (date: string, pace: number, day_type = "anaerobic", modality = "echo_bike") =>
    ({ date, day_type, modality, units: "cal", actual_pace: pace, total_output: pace * 4, performance_ratio: 1.1, perceived_exertion: 7, workout_data: date === "2026-11-20" ? { total_intervals: 4, intervals_completed: 4, total_work_time: 960, total_rest_time: 720 } : date === "2026-11-01" ? { total_intervals: 6, intervals_completed: 5, total_work_time: 125 } : null });
  const sessions = [s("2026-11-01", 20), s("2026-11-20", 24), s("2026-10-01", 18), s("2026-09-01", 16), s("2026-11-10", 30, "endurance", "c2_row_erg"), s("2026-11-11", 99, "time_trial")];
  const groups = sessionHistory(sessions);
  assertEquals(groups.map((g) => `${g.modality}/${g.day_type}/${g.sessions.length}`), ["c2_row_erg/endurance/1", "echo_bike/anaerobic/4"], "time trials are not in it");
  assertEquals(groups[1].sessions.map((x) => x.date), ["2026-11-20", "2026-11-01", "2026-10-01", "2026-09-01"]);
  const text = formatSessionHistory(groups, 2);
  assert(text.includes("- echo bike / anaerobic (4): 2026-11-20 96.0 cal 24.0/min ratio 1.10 RPE 7, 4 x 4:00 work, 4:00 rest between (work:rest 1:1); 2026-11-01 80.0 cal 20.0/min ratio 1.10 RPE 7, 5 of 6 intervals, 2:05 work; and 2 earlier (2026-09-01 to 2026-10-01): avg 17.0/min, best 18.0/min"), text);
  assert(text.includes("- c2 row erg / endurance (1): 2026-11-10 120.0 cal 30.0/min ratio 1.10 RPE 7\n"), "a group with nothing older has no summary");
  assertEquals(formatSessionHistory([]), "");
});

Deno.test("only the chat coach is given the session history", async () => {
  const read = (p: string) => Deno.readTextFile(new URL(p, import.meta.url));
  assert((await read("./engine-chat-context.ts")).includes("coachConditioning({ userId, profile, engine }, curves, { history: true })"));
  assert((await read("../workout-review/index.ts")).includes("conditioningForCoach(supa, engineMemberOf(record), { history: false })"));
  // The assessment and the sequencer build their text without it.
  const cs = await read("./conditioning-state.ts");
  assertEquals(cs.split("history: opts.history").length - 1, 1);
  assert(!cs.includes("history: true"));
});

Deno.test("work-to-rest of a past session is worked out for the coach", async () => {
  const { totalsRatio } = await import("./engine-analytics.ts");
  assertEquals(totalsRatio(960, 720), "4:3");
  assertEquals(totalsRatio(900, 900), "1:1");
  assertEquals(totalsRatio(540, 510), "about 1:1");
  assertEquals(totalsRatio(200, 900), "1:4.5");
  assertEquals(totalsRatio(180, 675), "about 1:4");
  assertEquals(totalsRatio(900, 720), "5:4");
});

Deno.test("a past session is written per interval only where every interval is alike", async () => {
  const { sessionStructure } = await import("./engine-analytics.ts");
  const s = (day_type: string, wd: Record<string, number>) => sessionStructure({ date: "2026-11-26", day_type, modality: "echo_bike", units: "cal", actual_pace: 1, total_output: 1, performance_ratio: 1, workout_data: wd });
  // The saved rest is the rest between intervals: 4 intervals, 3 rests.
  assertEquals(s("max_aerobic_power", { total_intervals: 4, intervals_completed: 4, total_work_time: 960, total_rest_time: 720 }), "4 x 4:00 work, 4:00 rest between (work:rest 1:1)");
  assertEquals(s("anaerobic", { total_intervals: 10, intervals_completed: 10, total_work_time: 200, total_rest_time: 900 }), "10 x 0:20 work, 1:40 rest between (work:rest 1:5)");
  // A ladder's totals can divide evenly by chance: its day type is never written per interval.
  assertEquals(s("devour", { total_intervals: 4, intervals_completed: 4, total_work_time: 600, total_rest_time: 180 }), "4 intervals, 10:00 work / 3:00 rest in total");
  assertEquals(s("max_aerobic_power", { total_intervals: 4, intervals_completed: 3, total_work_time: 720, total_rest_time: 480 }), "3 of 4 intervals, 12:00 work / 8:00 rest in total");
  assertEquals(s("endurance", { total_intervals: 1, intervals_completed: 1, total_work_time: 1260 }), "1 interval, 21:00 work");
});

Deno.test("the record's Engine reads: programs trained on, months unlocked, reset and restart", async () => {
  const reads = recordReads(
    "u",
    { engine_program_version: "main", engine_months_unlocked: 3, engine_reset_at: "2026-09-01T00:00:00Z", engine_restarts: { main: "2026-10-01T00:00:00Z", other: "2026-01-01T00:00:00Z" }, engine_targets_v2: false },
    engine(), "main", {},
  );
  const facts = await reads.programFacts();
  assertEquals(facts.monthsUnlocked, 3);
  assertEquals(facts.resetAt, "2026-09-01T00:00:00Z");
  assertEquals(facts.restartAt, "2026-10-01T00:00:00Z", "the restart of THIS program");
  assertEquals(facts.targetsFromCurve, false);
  assertEquals(facts.programs.map((p) => `${p.program}:${p.sessions}`).sort(), ["main:21", "other:1"]);
});

Deno.test("an Engine day in words: repeats are folded, a single pace is not written as a range", async () => {
  const { describeEngineDay } = await import("./engine-day-text.ts");
  const day = (over: Record<string, unknown>) => ({ day_number: 1, day_type: "x", phase: null, month: null, block_count: 1, set_rest_seconds: null, block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, total_duration_minutes: null, ...over });
  assertEquals(describeEngineDay(day({ block_1_params: { rounds: 10, workDuration: 90, restDuration: 90, paceRange: [0.85, 1.05] } })), "10 x (1:30 Work @ 85–105%, 1:30 Rest); 15:00 of work");
  assertEquals(describeEngineDay(day({ block_1_params: { rounds: 1, workDuration: 1260, paceRange: [0.7, 0.7], workProgression: "continuous" } })), "21:00 Work @ 70%; 21:00 of work");
  assertEquals(describeEngineDay(day({})), "");
});

// ── "Equipment" means one thing: the profile's checklist (2026-12-04) ──────
// The Engine blocks called the machines picked for Engine sessions
// "Equipment". A member with a jump rope ticked was told they had none: the
// coach read "Equipment (last 90 days): echo bike, c2 ski erg" as what they own.
Deno.test("the Engine blocks call Engine machines 'machines', never the member's equipment", () => {
  const ctx = Deno.readTextFileSync(new URL("./engine-chat-context.ts", import.meta.url));
  const analytics = Deno.readTextFileSync(new URL("./engine-analytics.ts", import.meta.url));
  for (const gone of ["Equipment (last 90 days)", "SELECTED EQUIPMENT FOR TODAY", "Usual equipment:", "equipment-specific"]) {
    if (ctx.includes(gone)) throw new Error(`engine-chat-context.ts still says "${gone}"`);
  }
  if (analytics.includes("Sessions by equipment")) throw new Error("engine-analytics.ts still says Sessions by equipment");
  if (!ctx.includes("NOT the list of equipment they own, which is the Equipment checklist in MEMBER PROFILE")) throw new Error("the machines line does not point at the checklist");
});

// The Engine day laid out on the server (owner, 2026-12-19, C1): the parts the
// timer plays, the totals and the lines, with no number standing in for one
// that is not stored. And the page: it expands nothing and looks nothing up.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dayLayout, lengthWords } from "./engine-day-layout.ts";
import { dayOpened, targetLine } from "./engine-day-opened.ts";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import type { OpenEngineDay } from "./engine-day-load.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const day = (over: Partial<CatalogEngineDay>, ...blocks: Record<string, unknown>[]): CatalogEngineDay => ({
  day_number: 1, day_type: "interval", phase: 1, month: 1, block_count: blocks.length, set_rest_seconds: null,
  block_1_params: blocks[0] ?? null, block_2_params: blocks[1] ?? null, block_3_params: blocks[2] ?? null, block_4_params: blocks[3] ?? null, ...over,
});

Deno.test("intervals: the parts, the totals and the lines", () => {
  const l = dayLayout(day({}, { rounds: 4, workDuration: 180, restDuration: 90, paceRange: [0.9, 0.9] }));
  assertEquals(l.parts.map((p) => `${p.type}:${p.duration}`), ["work:180", "rest:90", "work:180", "rest:90", "work:180", "rest:90", "work:180"]);
  assertEquals(l.parts[0], { type: "work", duration: 180, blockIndex: 0, roundIndex: 0, label: "Work", intensity: "90%" });
  assertEquals([l.work_seconds, l.total_seconds, l.work_minutes, l.block_count], [720, 990, 12, 1]);
  assertEquals(l.header, "12 min work");
  assertEquals(l.structure, [{ label: null, text: "4 rounds · 3:00 work / 1:30 rest" }]);
  assertEquals(l.summary, [{ label: null, text: "4 rounds · 3min work / 1m 30s rest" }]);
  assertEquals(l.time_trial_line, null);
});

Deno.test("a rest rule is turned into seconds once, by the one resolver", () => {
  const l = dayLayout(day({}, { rounds: 2, workDuration: 60, restDuration: "double_work", paceRange: [0.8, 0.9] }));
  assertEquals(l.parts.map((p) => `${p.type}:${p.duration}`), ["work:60", "rest:120", "work:60"]);
  assertEquals(l.parts[0].intensity, "80–90%");
  assertEquals(l.summary[0].text, "2 rounds · 1min work / 2min rest");
});

Deno.test("two blocks: block rest between them, each line numbered", () => {
  const l = dayLayout(day({ set_rest_seconds: 120 }, { rounds: 2, workDuration: 60, restDuration: 60 }, { rounds: 1, workDuration: 300 }));
  assertEquals(l.parts.map((p) => p.type), ["work", "rest", "work", "block-rest", "work"]);
  assertEquals([l.work_seconds, l.total_seconds, l.block_count], [420, 600, 2]);
  assertEquals(l.header, "7 min work · 2 blocks");
  assertEquals(l.structure.map((s) => s.label), ["Block 1", "Block 2"]);
  assertEquals(l.summary.map((s) => s.label), ["Block 1", "Block 2"]);
});

Deno.test("the lines say what the timer plays: constant work, and the last rest that is played", () => {
  // Owner, 2026-12-20: on a descending devour day the rest shortens and the
  // work stays the same. Day 409 as stored also held a 180 s work increment.
  const l = dayLayout(day({ day_type: "descending_devour" }, { rounds: 4, workDuration: 180, restDuration: 180, workProgression: "consistent", workDurationIncrement: 180, restDurationIncrement: -60 }));
  assertEquals(l.parts.filter((p) => p.type === "work").map((p) => p.duration), [180, 180, 180, 180]);
  assertEquals(l.work_seconds, 720);
  // Three rests are played, 3 min, 2 min, 1 min: the line ended at "0s", a rest nobody takes.
  assertEquals(l.summary[0].text, "4 rounds · 3min work / 3min → 1min rest");
});

Deno.test("nothing stands in for what is not stored", () => {
  // No rounds: the page used to play one round. No work: no part at all.
  assertEquals(dayLayout(day({}, { workDuration: 120 })).parts, []);
  assertEquals(dayLayout(day({}, { workDuration: 120 })).summary, []);
  // A rising flux with no start or step shows no percentage (the page used 75% and 5%).
  const flux = dayLayout(day({ day_type: "flux_stages" }, { rounds: 1, workDuration: 720, workProgression: "progressive_flux_intensity", baseDuration: 300, fluxDuration: 60, basePace: [0.7, 0.7] }));
  assertEquals(flux.parts.filter((p) => p.label === "Flux").map((p) => p.intensity), ["", ""]);
  // Bursts with no interval stored are not played every five minutes.
  const burst = dayLayout(day({ day_type: "polarized" }, { rounds: 1, workDuration: 600, workProgression: "continuous_with_bursts", burstTiming: "sometimes", burstDuration: 10, basePace: [0.7, 0.7] }));
  assert(!burst.parts.some((p) => p.label === "BURST"));
  // A time trial with no length stored has no "All-out effort for 10min." line.
  assertEquals(dayLayout(day({ day_type: "time_trial" }, { rounds: 1 })).time_trial_line, null);
  assertEquals(dayLayout(day({ day_type: "time_trial" }, { rounds: 1, workDuration: 600, paceRange: "max_effort" })).time_trial_line, "All-out effort for 10min.");
  assertEquals([lengthWords(45), lengthWords(90), lengthWords(600)], ["45s", "1m 30s", "10min"]);
});

const place = { inProgram: true, month: 2, programLength: 60, next: { position: 22, day_type: "threshold" }, timeTrialPosition: 21, reason: "Because you asked for more rowing.", typeNames: { time_trial: "Time Trial", threshold: "Threshold" } };
const opened = (over: Any = {}): OpenEngineDay => ({
  userId: "u", profile: null, version: "main_3day", flag: false, position: 21, trials: [], rocketA: null, sessions: [],
  workout: { id: "w1", program_type: "main_5day", ...day({ day_type: "time_trial" }, { rounds: 1, workDuration: 600, paceRange: "max_effort" }) }, ...over,
});

Deno.test("the day opened: month, lock, next day, time trial and the A day are the server's", () => {
  const a = dayOpened({ position: 21, profile: { engine_current_day: 19, engine_months_unlocked: 2 }, place, day: opened() });
  assertEquals([a.current_day, a.months_unlocked, a.month, a.locked, a.not_found, a.program_length], [19, 2, 2, false, false, 60]);
  assertEquals(a.workout, { id: "w1", day_type: "time_trial", set_rest_seconds: null });
  assertEquals(a.next, { position: 22, day_type: "threshold" });
  assertEquals([a.time_trial_position, a.reason], [21, "Because you asked for more rowing."]);
  assertEquals(a.layout?.work_seconds, 600);

  // A month above what the member has: locked, and the day itself is not sent.
  const locked = dayOpened({ position: 21, profile: { engine_current_day: 19, engine_months_unlocked: 1 }, place, day: opened() });
  assertEquals([locked.locked, locked.workout, locked.layout, locked.reason], [true, null, null, null]);
  // The months the member has is not on file: the day is not opened on a number nobody stored.
  assertEquals(dayOpened({ position: 21, profile: {}, place, day: opened() }).locked, true);
  assertEquals(dayOpened({ position: 21, profile: {}, place, day: opened() }).current_day, null);

  // No day at this position.
  assertEquals(dayOpened({ position: 99, profile: { engine_months_unlocked: 2 }, place: { ...place, inProgram: false, month: null, next: null }, day: null }).not_found, true);

  // Rocket Races B: the A day is named whether or not it was raced.
  const b = (pace: number | null) => dayOpened({ position: 21, profile: { engine_months_unlocked: 2 }, place, day: opened({ rocketA: { position: 17, pace } }) }).rocket_a;
  assertEquals(b(null), { position: 17, raced: false });
  assertEquals(b(31.5), { position: 17, raced: true });
});

Deno.test("work grows only on a day marked increasing: days 409 and 419 play constant work", () => {
  // Day 409 as stored: work marked consistent, rest decreasing, and a stray 180 s work increment.
  const d409 = day({ day_type: "descending_devour" }, { rounds: 4, workDuration: 180, restDuration: 180, workProgression: "consistent", restProgression: "decreasing", workDurationIncrement: 180, restDurationIncrement: -60, paceRange: [0.9, 0.9] });
  const l = dayLayout(d409);
  assertEquals(l.parts.filter((p) => p.type === "work").map((p) => p.duration), [180, 180, 180, 180]);
  assertEquals(l.parts.filter((p) => p.type === "rest").map((p) => p.duration), [180, 120, 60]);
  assertEquals([l.work_seconds, l.work_minutes], [720, 12]);
  assert(!JSON.stringify([l.header, l.structure, l.summary]).includes("→ 12"), JSON.stringify(l.summary));
  // A day marked increasing still grows.
  const grows = dayLayout(day({ day_type: "devour" }, { rounds: 4, workDuration: 120, restDuration: 120, workProgression: "increasing", workDurationIncrement: 120, paceRange: [0.85, 0.85] }));
  assertEquals(grows.parts.filter((p) => p.type === "work").map((p) => p.duration), [120, 240, 360, 480]);
  // One rule, used by the timer, the rows, the lines and the score.
  for (const f of ["engine-block-resolve.ts", "engine-day-layout.ts", "engine-day-rows.ts", "engine-structure.ts", "engine-session.ts"]) {
    const src = read("./" + f);
    assert(src.includes("workIncrement("), f);
    assert(!src.includes("bp.workDurationIncrement ?? 0"), f);
  }
});

Deno.test("the saved session and whether it is a best are the server's", () => {
  const s = (o: Any) => ({ id: "s", date: "2026-12-01", created_at: "2026-12-01T10:00:00Z", program_version: "main_3day", sequence_position: 21, day_type: "threshold", modality: "c2_row_erg", units: "meters", actual_pace: 250, total_output: 5000, performance_ratio: 1.02, ...o });
  const at = (sessions: Any[], profile: Any = {}) => dayOpened({
    position: 21, profile: { engine_months_unlocked: 2, ...profile }, place,
    day: opened({ sessions, workout: { id: "w1", program_type: "main_5day", ...day({ day_type: "threshold" }, { rounds: 4, workDuration: 300, restDuration: 60 }) } }),
  });
  // The name on file for the kind of day.
  assertEquals(at([]).day_type_name, "Threshold");
  assertEquals(at([]).saved, null);
  // The only one of its kind on this machine and unit: a best.
  assertEquals(at([s({})]).saved, { id: "s", position: 21, day_type: "threshold", modality: "c2_row_erg", units: "meters", total_output: 5000, actual_pace: 250, performance_ratio: 1.02, target_line: "Held target", is_pr: true });
  // The share card's line against the target: a miss is never printed.
  assertEquals([targetLine(1.12), targetLine(1.05), targetLine(1.049), targetLine(0.95), targetLine(0.949), targetLine(null)], ["12% above target", "5% above target", "Held target", "Held target", null, null]);
  // A faster one elsewhere, of the same kind, machine and unit: not a best. Equal is not a best either.
  assertEquals(at([s({}), s({ id: "o", sequence_position: 9, actual_pace: 260 })]).saved?.is_pr, false);
  assertEquals(at([s({}), s({ id: "o", sequence_position: 9, actual_pace: 250 })]).saved?.is_pr, false);
  assertEquals(at([s({}), s({ id: "o", sequence_position: 9, actual_pace: 240 })]).saved?.is_pr, true);
  // Another machine, unit or kind of day is not compared.
  assertEquals(at([s({}), s({ id: "o", sequence_position: 9, actual_pace: 900, modality: "echo_bike" }), s({ id: "p", sequence_position: 8, actual_pace: 900, units: "cal" }), s({ id: "q", sequence_position: 7, actual_pace: 900, day_type: "endurance" })]).saved?.is_pr, true);
  // No pace stored: never called a best. No total stored: no card.
  assertEquals(at([s({ actual_pace: null })]).saved?.is_pr, false);
  assertEquals(at([s({ total_output: null })]).saved, null);
  // A session from before the restart is not this pass's session.
  assertEquals(at([s({})], { engine_restarts: { main_3day: "2026-12-10T00:00:00Z" } }).saved, null);
  // The newest of two on the day is the one shown.
  assertEquals(at([s({ id: "new", actual_pace: 240 }), s({ id: "old" })]).saved?.id, "new");
  // A locked day sends neither.
  const locked = dayOpened({ position: 21, profile: { engine_months_unlocked: 1 }, place, day: opened({ sessions: [s({})] }) });
  assertEquals([locked.saved, locked.day_type_name], [null, null]);

  const review = read("../../../src/pages/EngineTrainingDayReviewPage.tsx");
  for (const gone of ["getProgramMapping", "loadWorkoutForDay", "getWorkoutSessionByDay", "isPersonalBestSession", "loadUserProgress", ".from('engine_day_types')"]) assert(!review.includes(gone), gone);
  assert(review.includes("supabase.functions.invoke('engine-day-open', { body: { position: programDay } })"));
  const service = read("../../../src/lib/engineService.ts");
  for (const gone of ["isPersonalBestSession", "getBestPaceForDayType", "getWorkoutSessionByDay"]) assert(!service.includes(gone), gone);
});

Deno.test("the day page expands nothing and looks nothing up", () => {
  const page = read("../../../src/pages/EngineTrainingDayPage.tsx");
  for (const gone of ["generateSegments", "resolveRest(", "parseBurstTiming", "calculateWorkDuration", "describeWorkout", "getProgramMapping", "loadDayOverride", "timeTrialPositionInMonth", "findPrecedingRocketRacesA", "loadUserProgress", "block_1_params", "workout.block_count", "workout?.block_count", "fluxStartIntensity", "?? 0.75", ", 600)", "dayMonth > monthsUnlocked"]) {
    assert(!page.includes(gone), gone);
  }
  assert(page.includes("supabase.functions.invoke('engine-day-open', { body: { position: dayNumber } })"));
  assert(page.includes("layout?.parts") && page.includes("layout.header") && page.includes("layout?.summary"));
  const service = read("../../../src/lib/engineService.ts");
  for (const gone of ["calculateWorkDurationSeconds", "findPrecedingRocketRacesA", "timeTrialPositionInMonth", "loadDayOverride"]) assert(!service.includes(gone), gone);
  // The day loader has no stand-in program and no stand-in day.
  const load = read("./engine-day-load.ts");
  assert(!load.includes('?? "main_5day"') && !load.includes("engine_current_day as number | null) ?? 1"));
});

import { baselineLine, partGoals } from "./engine-day-rows.ts";

Deno.test("the baseline line is written by the server, for the machine the trial is on", () => {
  assertEquals(baselineLine({ total_output: 2550, calculated_rpm: 255, units: "meters" }, "c2_row_erg"),
    { total: "2550 meters", pace: "255.0 meters/min", extra: "1:58/500m", figures: "2550 meters · 255.0 meters/min · 1:58/500m" });
  assertEquals(baselineLine({ total_output: 121, calculated_rpm: 12.1, units: "cal" }, "echo_bike")?.figures, "121 cal · 12.1 cal/min · ≈60 RPM");
  // Watts are already a pace: the figure is said once.
  assertEquals(baselineLine({ total_output: 243, calculated_rpm: 243, units: "watts" }, "echo_bike")?.figures, "243 watts · ≈60 RPM");
  // A machine with no reading of its own has none; a trial with no unit or no pace has no line.
  assertEquals(baselineLine({ total_output: 100, calculated_rpm: 10, units: "cal" }, "assault_bike")?.extra, null);
  assertEquals(baselineLine({ total_output: 100, calculated_rpm: 10, units: null }, "echo_bike"), null);
  assertEquals(baselineLine({ total_output: 100, calculated_rpm: null, units: "cal" }, "echo_bike"), null);
});

Deno.test("the live goal of each timer part is the goal of the same Workout Details row", () => {
  const row = (kind: "work" | "rest", durationSeconds: number, goal: number | null) => ({ key: "k", kind, label: "", durationSeconds, goal, text: null, goal_text: null, goal_main: null, goal_sub: null, goal_share: null });
  const rows = [{ blockIdx: 0, pace: "", rows: [row("work", 60, 28), row("rest", 30, null), row("work", 60, 32.5)] }, { blockIdx: 1, pace: "", rows: [row("work", 120, null), row("work", 90, 40)] }];
  const part = (type: string, block_index: number, duration_seconds: number) => ({ type, block_index, duration_seconds });
  assertEquals(partGoals([part("work", 0, 60), part("rest", 0, 30), part("work", 0, 60), part("block-rest", 0, 120), part("work", 1, 120), part("work", 1, 60)], rows, "cal"),
    ["Goal: ~28 cal", null, "Goal: ~32.5 cal", null, null, null]); // the last part's length disagrees with its row: no goal rather than another part's
});

Deno.test("the day opened: done on this pass, and the history read for each session's own machine", () => {
  const s = (over: Any) => ({ id: "s", date: "2026-12-01", created_at: "2026-12-01T10:00:00Z", program_version: "main_3day", sequence_position: 5, day_type: "time_trial", modality: "c2_row_erg", units: "meters", actual_pace: 255, perceived_exertion: 7, ...over });
  const sessions = [s({ id: "a", sequence_position: 21 }), s({ id: "b", modality: "echo_bike", units: "cal", actual_pace: 12.1, perceived_exertion: null }), s({ id: "c", day_type: "interval" }), ...Array.from({ length: 11 }, (_, i) => s({ id: `x${i}`, actual_pace: null }))];
  const a = dayOpened({ position: 21, profile: { engine_months_unlocked: 2 }, place, day: opened({ sessions }) });
  assertEquals(a.done, true);
  assertEquals([a.history?.count, a.history?.rows.length, a.history?.more], [13, 10, 3]);
  assertEquals(a.history?.rows[0], { id: "a", date: "2026-12-01", machine: "C2 Rowing Erg", pace_text: "255.0 meters/min · 1:58/500m", effort: 7 });
  assertEquals(a.history?.rows[1].pace_text, "12.1 cal/min · ≈60 RPM");
  assertEquals(a.history?.rows[2].pace_text, null);
  // A session before the member restarted the program, or in another program, is not "done".
  const before = dayOpened({ position: 21, profile: { engine_months_unlocked: 2, engine_restarts: { main_3day: "2026-12-10T00:00:00Z" } }, place, day: opened({ sessions }) });
  assertEquals(before.done, false);
  assertEquals(dayOpened({ position: 21, profile: { engine_months_unlocked: 2 }, place, day: opened({ sessions: [s({ sequence_position: 21, program_version: "main_5day" })] }) }).done, false);

  const page = read("../../../src/pages/EngineTrainingDayPage.tsx");
  for (const gone of ["ECHO_BIKE_TABLE", "ergSplit", "echoRpm", "baselineSummary", "loadTimeTrialBaselines", "getSessionsByDayType", "getWorkoutSessionByDay", "workRowAt", "toFixed(1)} {s.units"]) assert(!page.includes(gone), gone);
});

import { partsSummary, resultVerdict } from "./engine-session.ts";

Deno.test("the parts typed: the total and the first-to-last change are the server's working", () => {
  // Every part filled: the sum; for watts, the average. One decimal.
  assertEquals(partsSummary([28, 32, 36.25], "cal"), { total: 96.3, fade: { first: 28, last: 36.25, text: "+29%" } });
  assertEquals(partsSummary([300, 280, 260], "watts").total, 280);
  // A part not filled: no total, and the change is between the first and last that are.
  assertEquals(partsSummary([30, null, 24], "cal"), { total: null, fade: { first: 30, last: 24, text: "-20%" } });
  assertEquals(partsSummary([30, null, null], "cal"), { total: null, fade: null });
  assertEquals(partsSummary([], "cal"), { total: null, fade: null });
  assertEquals(partsSummary("x", "cal"), { total: null, fade: null });
  // A first score of zero has no change to state.
  assertEquals(partsSummary([0, 10], "cal").fade, null);
});

Deno.test("the colour of the result line is the server's call; the session's date is the member's own", () => {
  assertEquals([resultVerdict(1.05), resultVerdict(1.049), resultVerdict(0.95), resultVerdict(0.949), resultVerdict(null)], ["above", "on", "on", "below", null]);
  const page = read("../../../src/pages/EngineTrainingDayPage.tsx");
  for (const gone of ["ratio >= 1.05", "localDateString", "sum / nums.length", "fadePct"]) assert(!page.includes(gone), gone);
  assert(page.includes("body: { parts: true, units: selectedUnit, interval_scores: scores }"));
  const save = read("../engine-session-save/index.ts");
  assert(save.includes("date: memberDay(zoneRead.timezone).date,") && !save.includes("sessionDate(") && !save.includes("body.date"));
  assert(save.includes("new MemberZoneError().message"));
  assert(!save.includes("engine_current_day as number | null) ?? 1"));
});

Deno.test("a day with rests says how long it runs in all and what a rest is for; a day without rests says neither", () => {
  const withRest = dayLayout(day({}, { rounds: 4, workDuration: 180, restDuration: 90, paceRange: [0.9, 0.9] }));
  assertEquals(withRest.length_line, "16 minutes 30 seconds in total (work plus rest)");
  assertEquals(withRest.rest_line, "Rest is rest: stop moving, or move very slowly.");
  const noRest = dayLayout(day({ day_type: "endurance" }, { rounds: 1, workDuration: 1800, paceRange: [0.7, 0.7] }));
  assertEquals([noRest.length_line, noRest.rest_line], [null, null]);
  const page = read("../../../src/pages/EngineTrainingDayPage.tsx");
  assert(page.includes("layout.length_line") && page.includes("layout.rest_line"), "the day page shows both lines");
});

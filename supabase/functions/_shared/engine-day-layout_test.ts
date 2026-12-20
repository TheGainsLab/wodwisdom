// The Engine day laid out on the server (owner, 2026-12-19, C1): the parts the
// timer plays, the totals and the lines, with no number standing in for one
// that is not stored. And the page: it expands nothing and looks nothing up.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dayLayout, lengthWords } from "./engine-day-layout.ts";
import { dayOpened } from "./engine-day-opened.ts";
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

Deno.test("work that grows each round: the work time is what the timer plays", () => {
  // The page's own sum counted growth only on days marked "increasing"; two
  // catalog days grow without that mark and showed 12 minutes for 30 played.
  const l = dayLayout(day({ day_type: "descending_devour" }, { rounds: 4, workDuration: 180, restDuration: 180, workProgression: "consistent", workDurationIncrement: 180, restDurationIncrement: -60 }));
  assertEquals(l.parts.filter((p) => p.type === "work").map((p) => p.duration), [180, 360, 540, 720]);
  assertEquals(l.work_seconds, 1800);
  assertEquals(l.summary[0].text, "4 rounds · 3min → 12min work / 3min → 0s rest");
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

const place = { inProgram: true, month: 2, programLength: 60, next: { position: 22, day_type: "threshold" }, timeTrialPosition: 21, reason: "Because you asked for more rowing." };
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

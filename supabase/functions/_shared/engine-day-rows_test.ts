// deno test supabase/functions/_shared/engine-day-rows_test.ts --no-check --allow-read --allow-env
//
// The "Workout Details" rows of an Engine day are built in ONE place, the
// server (founder, 2026-12-16). The day page draws them and the Coach is given
// the same rows as text. These tests hold the rows, their wording, and the two
// page faults the move removed.
import { assert, assertEquals } from "jsr:@std/assert";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { dayRows, goalDisplay, paceMap, rowLines, shareOfTrial } from "./engine-day-rows.ts";
import { applyRocketB, dayTargets } from "./engine-targets.ts";

const day = (blocks: Record<string, unknown>, extra: Record<string, unknown> = {}): CatalogEngineDay =>
  ({ day_number: 1, day_type: "interval", phase: 1, month: 1, block_count: 1, set_rest_seconds: null, block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, ...blocks, ...extra }) as CatalogEngineDay;
const ctx = (trialPace: number | null, rollingRatio: number | null = null) => ({ trialPace, machineCurve: null, kEffort: null, athleteCurve: null, rollingRatio, isGenerated: false, deliveredFloor: null });
const rowsFor = (d: CatalogEngineDay, modality: string, units: string, trial: number | null, rolling: number | null = null) =>
  dayRows(d, { modality, units, paceOf: paceMap(dayTargets(d, ctx(trial, rolling)), "legacy") });

Deno.test("intervals: one row per round with its target, rest between rounds, and the same rows as text", () => {
  const d = day({ block_1_params: { rounds: 3, workDuration: 120, restDuration: 60, paceRange: [0.85, 0.95] } });
  const rows = rowsFor(d, "assault_bike", "cal", 20)[0].rows;
  assertEquals(rows.map((r) => r.label), ["R1", "REST", "R2", "REST", "R3"]);
  // 20 cal/min x 0.90 x 2 minutes
  assertEquals(rows[0].goal, 36);
  assertEquals(rows[0].goal_text, "~36 cal (18 cal/min)");
  assertEquals([rows[0].goal_main, rows[0].goal_sub], ["~36 cal", "18 cal/min"]);
  assertEquals(rows[1].goal, null);
  assertEquals(rowLines(rowsFor(d, "assault_bike", "cal", 20), null), ["R1 2min: ~36 cal (18 cal/min)", "REST 1min", "R2 2min: ~36 cal (18 cal/min)", "REST 1min", "R3 2min: ~36 cal (18 cal/min)"]);
});

Deno.test("the last five sessions' adjustment is in the target", () => {
  const d = day({ block_1_params: { rounds: 1, workDuration: 600, paceRange: [0.7, 0.7], workProgression: "continuous" } });
  assertEquals(rowsFor(d, "assault_bike", "cal", 20, 1.1)[0].rows[0].goal, 154);
});

Deno.test("rising rounds step up, each with its own target", () => {
  const d = day({ block_1_params: { rounds: 3, workDuration: 120, restDuration: 60, paceRange: [0.7, 0.9], paceProgression: "increasing" } });
  assertEquals(rowsFor(d, "assault_bike", "cal", 20)[0].rows.filter((r) => r.kind === "work").map((r) => r.goal), [28, 32, 36]);
});

Deno.test("with no machine picked the rows carry lengths and labels only", () => {
  const d = day({ block_1_params: { rounds: 2, workDuration: 60, restDuration: 60, paceRange: [0.8, 0.9] } });
  const rows = dayRows(d, null)[0].rows;
  assertEquals(rows.map((r) => [r.label, r.durationSeconds, r.goal, r.text]), [["R1", 60, null, "80–90%"], ["REST", 60, null, null], ["R2", 60, null, "80–90%"]]);
});

Deno.test("with no time trial on the machine there is no target: the row shows its percentage", () => {
  const d = day({ block_1_params: { rounds: 1, workDuration: 60, paceRange: [0.8, 0.9] } });
  const row = rowsFor(d, "c2_row_erg", "meters", null)[0].rows[0];
  assertEquals([row.goal, row.goal_text, row.text], [null, null, "80–90%"]);
});

Deno.test("max effort and bursts never have a number", () => {
  const max = day({ block_1_params: { rounds: 2, workDuration: 30, restDuration: 90, paceRange: "max_effort" } });
  assertEquals(rowsFor(max, "echo_bike", "cal", 20)[0].rows.filter((r) => r.kind === "work").map((r) => [r.goal, r.text]), [[null, "Max Effort"], [null, "Max Effort"]]);
  const polarized = day({ block_1_params: { rounds: 1, workDuration: 620, basePace: [0.7, 0.7], burstTiming: "every_5_minutes", burstDuration: 10, workProgression: "continuous_with_bursts" } }, { day_type: "polarized" });
  const rows = rowsFor(polarized, "echo_bike", "cal", 20)[0].rows;
  assertEquals(rows.map((r) => r.label), ["BASE", "BURST", "BASE", "BURST"]);
  assertEquals(rows.map((r) => r.goal), [70, null, 70, null]);
});

// The page multiplied a flux-stage target in watts by the minutes of the
// stage: 234 watts for 2.5 minutes was shown as 586. Watts is a rate.
Deno.test("flux stages in watts: the target is the watts to hold, not watts times minutes", () => {
  const d = day({ block_1_params: { rounds: 1, workDuration: 960, basePace: [0.7, 0.7], baseDuration: 330, fluxDuration: 150, fluxStartIntensity: 0.75, fluxIncrement: 0.05, workProgression: "progressive_flux_intensity" } }, { day_type: "flux_stages" });
  const rows = rowsFor(d, "assault_bike", "watts", 300)[0].rows;
  assertEquals(rows.map((r) => r.label), ["WORK", "FLUX", "WORK", "FLUX"]);
  assertEquals(rows.map((r) => r.goal), [210, 225, 210, 240]);
  assertEquals(rows[1].goal_text, "~225 watts");
  // In calories the same stages are totals over their length.
  assertEquals(rowsFor(d, "assault_bike", "cal", 20)[0].rows.map((r) => r.goal), [77, 37.5, 77, 40]);
});

// The page's rows on a Rocket Races B day came from the time trial and
// ignored the pace held in A, while the target it saved for the day was A's.
Deno.test("Rocket Races B: every row is the pace held in A", () => {
  const d = day({ block_1_params: { rounds: 2, workDuration: 60, restDuration: 60, paceRange: [0.95, 1.1] } }, { day_type: "rocket_races_b" });
  const targets = applyRocketB(dayTargets(d, ctx(20)), 23.5, 20);
  const rows = dayRows(d, { modality: "assault_bike", units: "cal", paceOf: paceMap(targets, "legacy") })[0].rows;
  assertEquals(rows.filter((r) => r.kind === "work").map((r) => r.goal), [23.5, 23.5]);
});

Deno.test("a target is written with what that machine's monitor shows", () => {
  // Rower in metres: the /500m split leads.
  assertEquals(goalDisplay(1000, 240, "meters", "c2_row_erg"), { text: "2:00/500m · ~1000 meters (250 meters/min)", main: "2:00/500m", sub: "~1000 m · 250 m/min" });
  // BikeErg: /1000m.
  assertEquals(goalDisplay(2000, 240, "meters", "c2_bike_erg").main, "2:00/1000m");
  // Echo Bike in calories and in watts: the RPM to hold.
  assertEquals(goalDisplay(40, 120, "cal", "echo_bike"), { text: "~40 cal (20 cal/min · ≈72 RPM)", main: "~40 cal", sub: "20 cal/min · ≈72 RPM" });
  assertEquals(goalDisplay(243, 120, "watts", "echo_bike"), { text: "~243 watts (≈60 RPM)", main: "~243 watts", sub: "≈60 RPM" });
  // Any other bike: no RPM.
  assertEquals(goalDisplay(40, 120, "cal", "assault_bike").text, "~40 cal (20 cal/min)");
  // A run in metres has no split: the pace per km leads (2026-12-23).
  assertEquals(goalDisplay(800, 240, "meters", "outdoor_run"), { text: "5:00 per km · ~800 meters (200 meters/min)", main: "5:00 per km", sub: "~800 m · 200 m/min" });
});

Deno.test("several blocks are named in the text, with the rest between them", () => {
  const d = day({ block_count: 2, set_rest_seconds: 180, block_1_params: { rounds: 1, workDuration: 60, paceRange: [0.8, 0.8], workProgression: "continuous" }, block_2_params: { rounds: 1, workDuration: 30, paceRange: "max_effort" } });
  assertEquals(rowLines(rowsFor(d, "assault_bike", "cal", 20), d.set_rest_seconds), ["Block 1 WORK 1min: ~16 cal (16 cal/min)", "BLOCK REST 3min", "Block 2 R1 30s: Max Effort"]);
});

// One source: the browser holds no copy of the sums.
Deno.test("the day page and the Coach page work no target out", () => {
  const read = (f: string) => Deno.readTextFileSync(new URL(`../../../src/${f}`, import.meta.url));
  const page = read("pages/EngineTrainingDayPage.tsx");
  for (const gone of ["calculateIntervalGoal", "formatGoalWithPace", "buildBreakdown", "breakdownLines", "curveGoalMap", "screenTargetLines"]) assert(!page.includes(gone), `the day page still has ${gone}`);
  assert(page.includes("supabase.functions.invoke('engine-day-targets', { body: { workout_id: workout.id, rows: true"));
  const lib = read("lib/engineBreakdown.ts");
  assert(!lib.includes("export function buildBreakdown") && !lib.includes("Math.round"), "the browser's row file still does sums");
});

Deno.test("a targeted row says what share of the time trial its target is; rest and untargeted rows say nothing", () => {
  const d = day({ block_1_params: { rounds: 2, workDuration: 120, restDuration: 60, paceRange: [0.85, 0.95] } });
  // The share is the target against the trial, so a rolling adjustment shows in it: 20 x 0.90 x 1.1 = 19.8 a minute.
  const targets = dayTargets(d, ctx(20, 1.1));
  const rows = dayRows(d, { modality: "assault_bike", units: "cal", paceOf: paceMap(targets, "legacy"), trialPace: 20 })[0].rows;
  assertEquals(rows.map((r) => r.goal_share), ["99% of your time trial", null, "99% of your time trial"]);
  // The row's own wording is unchanged: the Coach's lines and the timer's goals read goal_text.
  assertEquals(rows[0].goal_text, "~40 cal (20 cal/min)");
  // No trial handed over, or no target: no share.
  assertEquals(rowsFor(d, "assault_bike", "cal", 20)[0].rows[0].goal_share, null);
  assertEquals(dayRows(d, null)[0].rows[0].goal_share, null);
  assertEquals([shareOfTrial(null, 20), shareOfTrial(18, null), shareOfTrial(18, 0)], [null, null, null]);
});

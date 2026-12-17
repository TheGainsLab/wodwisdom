// Pure-helper tests for the scoring engine's reading rules — the three
// misreads the first acceptance audit caught (2026-11-03), pinned so they
// stay fixed: box height in inches is not travel volume, a varying ladder
// is not endless 3-rep rounds, and a capped piece whose predicted finish
// exceeds the cap scores reps, not a time. The service-dependent pipeline
// is exercised by the scorescale_acceptance action against live data; the
// rules here are the parts that must hold with no service at all.
//
// Run with:
//   deno test supabase/functions/_shared/compute-block-benchmark_test.ts --no-check

import {
  composeEngineVersion,
  isVaryingLadder,
  mergeLoadsWomen,
  repsAtCap,
  SCORE_ENGINE_CODE_VERSION,
  toWorkCalcMovement,
} from "./compute-block-benchmark.ts";
import type { BlockPrescription, MovementPrescription } from "./v2-output-schema.ts";

function expectEq(actual: unknown, expected: unknown, msg: string) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: got ${a}, wanted ${e}`);
}

Deno.test("inches are a box height, not travel volume: falls through to reps", () => {
  // 11.2's box jump — distance 24 "in" plus rep_scheme [15]. Run 1 of the
  // audit nulled the whole block on the unmappable unit.
  const m = { movement: "Box Jump", distance: 24, distance_unit: "in", rep_scheme: [15] } as unknown as MovementPrescription;
  expectEq(toWorkCalcMovement(m, "amrap")?.reps_per_round, 15, "amrap reps_per_round");
  expectEq(toWorkCalcMovement(m, "for_time")?.reps_total, 15, "for_time reps_total");
  expectEq(toWorkCalcMovement(m, "for_time")?.distance_value, undefined, "no distance leaks");
});

Deno.test("mappable distance units still win over reps", () => {
  const m = { movement: "Row", distance: 300, distance_unit: "m" } as unknown as MovementPrescription;
  const out = toWorkCalcMovement(m, "for_time")!;
  expectEq(out.distance_value, 300, "meters value");
  expectEq(out.distance_unit, "meters", "meters unit");
  const lunge = {
    movement: "Dumbbell Front-Rack Walking Lunge",
    distance_scheme: [50, 50, 50, 50],
    distance_unit: "ft",
  } as unknown as MovementPrescription;
  expectEq(toWorkCalcMovement(lunge, "amrap")?.distance_value, 200, "distance_scheme sums");
});

Deno.test("calorie schemes sum; no volume at all is null", () => {
  const row = { movement: "Row", cal_scheme: [27, 21, 15, 9] } as unknown as MovementPrescription;
  expectEq(toWorkCalcMovement(row, "for_time")?.calories, 72, "cal_scheme sums");
  const bare = { movement: "Burpee" } as unknown as MovementPrescription; // 12.1's row
  expectEq(toWorkCalcMovement(bare, "amrap"), null, "volume-less movement is null");
});

Deno.test("varying ladder detection: 3-6-9 yes, fixed rounds no", () => {
  const mk = (rs: number[]): BlockPrescription =>
    ({
      block_type: "metcon",
      movements: [{ movement: "Thruster", rep_scheme: rs }],
    }) as unknown as BlockPrescription;
  expectEq(isVaryingLadder(mk([3, 6, 9, 12, 15, 18, 21])), true, "ascending ladder");
  expectEq(isVaryingLadder(mk([8, 8, 8, 8])), false, "fixed rounds");
  expectEq(isVaryingLadder(mk([15])), false, "single set");
});

Deno.test("reps-at-cap: linear-in-time conversion, only past the cap", () => {
  // predicted 14:50 (890 s) on a 12:00 cap over 300 total reps
  expectEq(repsAtCap(300, 720, 890), 242, "capped prediction converts");
  expectEq(repsAtCap(300, 720, 700), null, "finisher stays a time");
  expectEq(repsAtCap(0, 720, 890), null, "no reps, no conversion");
});

Deno.test("engine version composes code + curve generation", () => {
  expectEq(
    composeEngineVersion("2026-10-30"),
    `${SCORE_ENGINE_CODE_VERSION}+calc:2026-10-30`,
    "with calc_version",
  );
  expectEq(
    composeEngineVersion(null),
    `${SCORE_ENGINE_CODE_VERSION}+calc:unknown`,
    "without calc_version",
  );
});

Deno.test("weight_women splits the gender load slots; absent falls back", () => {
  const m = { movement: "Thruster", rep_scheme: [21], weight: 100, weight_women: 65 } as unknown as MovementPrescription;
  const out = toWorkCalcMovement(m, "for_time")!;
  expectEq(out.load_lbs_men, 100, "men at RX");
  expectEq(out.load_lbs_women, 65, "women at women's RX");
  const single = { movement: "Thruster", rep_scheme: [21], weight: 100 } as unknown as MovementPrescription;
  expectEq(toWorkCalcMovement(single, "for_time")!.load_lbs_women, 100, "no split = status quo");
});

Deno.test("mergeLoadsWomen refuses indices that don't match what was seeded", () => {
  const block = {
    block_type: "metcon",
    movements: [
      { movement: "Thruster", rep_scheme: [21], weight: 100 },
      { movement: "Double-Under", rep_scheme: [42] }, // no weight
    ],
  } as unknown as BlockPrescription;
  const ok = mergeLoadsWomen(block, { "0": 65 });
  expectEq(ok.invalid, [], "valid entry applies");
  expectEq((ok.workout.movements![0] as { weight_women?: number }).weight_women, 65, "weight_women set");
  // reorder/collapse scenarios fail loudly instead of mis-applying:
  expectEq(mergeLoadsWomen(block, { "1": 80 }).invalid, [1], "weightless movement refused");
  expectEq(mergeLoadsWomen(block, { "5": 65 }).invalid, [5], "index beyond array refused");
  expectEq(mergeLoadsWomen(block, { "0": 100 }).invalid, [0], "women >= men refused");
  expectEq(mergeLoadsWomen(block, { "0": 0 }).invalid, [0], "zero refused");
  expectEq(mergeLoadsWomen(block, null).invalid, [], "null loads = no-op");
});

// ── Stage 4d-3 (owner, 2026-12-17): a member's weights and gender ──────────

Deno.test("a member's weight written in kilos reaches the service in pounds; with no unit it is read in the member's own", async () => {
  const jerk = { movement: "Push Jerk", reps: 10, weight: 25, weight_unit: "kg" } as unknown as MovementPrescription;
  const bare = { movement: "Push Jerk", reps: 10, weight: 25 } as unknown as MovementPrescription;
  const lbs = 25 / 0.45359237;
  // Written in kilos for a member.
  expectEq(toWorkCalcMovement(jerk, "for_time", { units: "kg" })?.load_lbs_men, lbs, "kilos converted");
  expectEq(toWorkCalcMovement(jerk, "for_time", { units: "kg" })?.load_lbs_women, lbs, "women's slot converted too");
  // No unit on the weight: the member's.
  expectEq(toWorkCalcMovement(bare, "for_time", { units: "kg" })?.load_lbs_men, lbs, "unit-less, kilo member");
  expectEq(toWorkCalcMovement(bare, "for_time", { units: "lbs" })?.load_lbs_men, 25, "unit-less, pound member");
  expectEq(toWorkCalcMovement({ ...jerk, weight_unit: "lbs" } as MovementPrescription, "for_time", { units: "kg" })?.load_lbs_men, 25, "written in pounds stays");
  // No member (a gym class, a library workout): as before.
  expectEq(toWorkCalcMovement(jerk, "for_time")?.load_lbs_men, 25, "no member: unchanged");
});

Deno.test("a member with no gender on file gets no benchmark; without a member the old path is untouched", async () => {
  const { computeBlockBenchmarkExplained } = await import("./compute-block-benchmark.ts");
  const block = { block_type: "metcon", block_scheme: "For Time", movements: [{ movement: "Burpee", reps: 50 }] } as unknown as BlockPrescription;
  // Decided before any call to the service.
  expectEq(await computeBlockBenchmarkExplained(block, null, { units: "lbs" }), { bench: null, reason: "no_gender" }, "member, no gender");
});

Deno.test("the member paths say who the benchmark is for; the gym path does not", () => {
  const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
  if (!read("../generate-program-v3/index.ts").includes("recomputeBenchmarks(output, gender, [], PACK, undefined, { units: payload.basics.units })")) throw new Error("a written week names its member");
  if (!/computeBlockBenchmark\(proposal, normalizeGender\(gender\), \{ units:/.test(read("./block-edit.ts"))) throw new Error("a Coach edit names its member");
  if (!read("./engine/pipeline.ts").includes("await recomputeBenchmarks(output, resolveGender(payload), [], pack);")) throw new Error("the gym path is as it was");
});

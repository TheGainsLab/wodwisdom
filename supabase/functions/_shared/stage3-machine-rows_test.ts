/**
 * stage3-machine-rows_test.ts — the two checks of a plan against itself
 * (M6, M8). Fixtures are hand-built minimal skeletons.
 */

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SkeletonOutput, WeekSkeleton, DaySkeleton, BlockIntent } from "./v3-output-schema.ts";
import { machineRowM6, machineRowM8 } from "./stage3-machine-rows.ts";

// ============================================================
// Fixture builders
// ============================================================

function day(num: number, overrides: Partial<DaySkeleton> = {}): DaySkeleton {
  return {
    day_num: num,
    day_intent: "heavy squat + short metcon",
    block_types: ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"],
    primary_lift: "Back Squat",
    strength_scheme: "5x5 @75%",
    metcon_focus: "short power couplet (6-8 min)",
    skill_focus: "Skill maintenance EMOM",
    block_intents: [],
    ...overrides,
  };
}

function week(num: number, days: DaySkeleton[], intent = "build"): WeekSkeleton {
  return { week_num: num, weekly_intent: intent, days };
}

/** 4 weeks × 2 days, week 4 deload-marked, placement prose naming week 4. */
function baseSkeleton(intentsPerDay: BlockIntent[]): SkeletonOutput {
  const mkWeek = (n: number, intent: string) =>
    week(n, [day(1, { block_intents: intentsPerDay }), day(2, { block_intents: intentsPerDay })], intent);
  return {
    month_plan: {
      weekly_intent: ["build", "build", "build", "deload"],
      strength_progression: "linear",
      deload_placement: "Week 4 deload — reduced volume before retest.",
    },
    weeks: [mkWeek(1, "build"), mkWeek(2, "build"), mkWeek(3, "build"), mkWeek(4, "deload")],
  };
}

const CONFORMING_INTENTS: BlockIntent[] = [
  { block_type: "strength", focus: "olympic_lifting", purpose: "develop", source_priority_rank: 1 },
  { block_type: "skills", focus: "olympic_lifting", purpose: "develop", source_priority_rank: 1 },
  { block_type: "metcon", focus: "gymnastics_pulling", purpose: "develop", source_priority_rank: 2 },
  { block_type: "accessory", focus: "posterior_chain", purpose: "maintain" },
];

// ============================================================
// M8 — every block says what it is for
// ============================================================

Deno.test("M8 fails on a phantom block: declared in block_types with no matching intent", () => {
  const s = baseSkeleton(CONFORMING_INTENTS);
  // Remove day 1 week 1's metcon intent while the block_type stays declared.
  s.weeks[0].days[0].block_intents = (s.weeks[0].days[0].block_intents ?? []).filter(
    (bi) => bi.block_type !== "metcon",
  );
  const r = machineRowM8(s);
  assertEquals(r.passed, false);
  assertEquals(r.violations.length, 1);
  assertEquals(r.violations[0].includes('"metcon"'), true);
});

Deno.test("M8 passes when every focus-bearing block has an intent (structural blocks exempt)", () => {
  // baseSkeleton days declare warm-up + cool-down with no intents — exempt.
  assertEquals(machineRowM8(baseSkeleton(CONFORMING_INTENTS)).passed, true);
});

// ============================================================
// M6 — progression truthfulness
// ============================================================

Deno.test("M6 fails when the plan promises a lift no day programs", () => {
  const s = baseSkeleton(CONFORMING_INTENTS);
  s.month_plan.strength_progression =
    "Back Squat: W1 5×5 @75% → W3 4×3 @82%. Deadlift: W1 4×4 @75% → W3 3×3 @85%.";
  // baseSkeleton days all have primary_lift "Back Squat" — no deadlift day.
  const r = machineRowM6(s);
  assertEquals(r.passed, false);
  assertEquals(r.violations.length, 1);
  assertEquals(r.violations[0].includes("Deadlift"), true);
});

Deno.test("M6 passes when every promised lift is programmed", () => {
  const s = baseSkeleton(CONFORMING_INTENTS);
  s.month_plan.strength_progression = "Back Squat: W1 5×5 @75% → W3 4×3 @82%.";
  assertEquals(machineRowM6(s).passed, true);
});

Deno.test("M6 ignores incidental lift mentions that aren't progression labels", () => {
  const s = baseSkeleton(CONFORMING_INTENTS);
  s.month_plan.strength_progression =
    "Back Squat: W1 5×5 → W3 4×3. Olympic maintenance: EMOM tech work (Hang Power Clean / Power Snatch variants) at 60-70%, held flat.";
  // Power Clean / Power Snatch appear only inside prose, not as "<Lift>:" labels.
  assertEquals(machineRowM6(s).passed, true);
});

Deno.test("M8: an individual plan has no area tags; each block is accounted for by the planner's own field", () => {
  const s = baseSkeleton([]);
  for (const w of s.weeks) for (const d of w.days) {
    delete (d as { block_intents?: unknown }).block_intents;
    Object.assign(d, { skill_names: ["Pull-Ups"], accessory_focus: "Back Squat: upper back", metcon_time_domain: "short" });
  }
  assertEquals(machineRowM8(s).violations, []);
  // A metcon with no time domain and no tag is caught.
  delete (s.weeks[0].days[0] as { metcon_time_domain?: unknown }).metcon_time_domain;
  assertEquals(machineRowM8(s).violations.length, 1);
});

Deno.test("the rows that compared a plan with the evaluation's lists are gone", async () => {
  const src = await Deno.readTextFile(new URL("./stage3-machine-rows.ts", import.meta.url));
  for (const gone of ["machineRowM2", "machineRowM3", "machineRowM4", "machineRowM5", "runMachineRows", "tdi.priorities"]) {
    assertEquals(src.includes(gone), false, `${gone} is still there`);
  }
});

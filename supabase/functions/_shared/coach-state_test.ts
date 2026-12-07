/**
 * What is left of the coach state's tests (2026-12-06): the focus-area list
 * the program writer and signature workouts share, and the evaluation's
 * instructions. The coach state itself, and the tests of it, are gone.
 * Run: deno test supabase/functions/_shared/coach-state_test.ts --no-check --allow-read
 */

import { assert, assertEquals } from "jsr:@std/assert";

import { FOCUS_AREAS } from "./coach-state.ts";
import { NORMATIVE_KEYS } from "./athlete-model.ts";

Deno.test("no duplicate members in the shared lists", () => {
  assertEquals(new Set(FOCUS_AREAS).size, FOCUS_AREAS.length);
  assertEquals(new Set(NORMATIVE_KEYS).size, NORMATIVE_KEYS.length);
});

Deno.test("locked vocabulary counts (guards accidental edits)", () => {
  assertEquals(FOCUS_AREAS.length, 12); // v1.19: squat_cycling joined (Workout Signatures pilot evidence)
  // 19 blessed 2026-11-03: 6 strength ratios + 5 intra-lift chains
  // (thresholds v2) + 2 pace-retention + 4 bodyweight bars + 2 competition
  // percentiles.
  assertEquals(NORMATIVE_KEYS.length, 19);
});

Deno.test("the coach state's code is gone: only the five shared definitions are left in its file", () => {
  const src = Deno.readTextFileSync(new URL("./coach-state.ts", import.meta.url));
  const exported = [...src.matchAll(/^export (?:const|type|interface|function|async function) ([A-Za-z0-9_]+)/gm)].map((m) => m[1]).sort();
  assertEquals(exported, ["DecisionConfidence", "FOCUS_AREAS", "FocusArea", "RecoveryStance", "StrengthEmphasis"]);
});

Deno.test("the evaluation describes where the athlete stands and what they need, and never speaks about the future program (2026-11-28)", async () => {
  const { EVALUATION_SYSTEM_PROMPT: p } = await import("./evaluation.ts");
  assert(p.includes("DESCRIBE, NEVER PROMISE"));
  assert(p.includes("Naming training needs and priorities is right"));
  assert(p.includes("NEVER say what their program will do or contain"));
  assert(p.includes("Each recommendation states what an area NEEDS, as a need"));
  assert(p.includes("Do NOT say when, or whether, their program will include it."));
  for (const gone of [
    "fold the test into the plan",
    "we'll test your 5k row early in the cycle",
    "what the cycle feels like, what comes later",
    "what it changes about the plan ahead",
    "the plan re-aims around them",
    "recommended_action is the strategy-level move",
  ]) assert(!p.includes(gone), `the evaluation prompt still says "${gone}"`);
});

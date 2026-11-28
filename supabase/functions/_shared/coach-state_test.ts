/**
 * Unit tests for the CoachState layer (coaching-state Step 2). Run with:
 *   deno test supabase/functions/_shared/coach-state_test.ts --no-check
 *
 * Pure coverage: the deterministic EvaluationOutput projection, enum/schema
 * integrity, and the evidence-keyspace sync with the Athlete Model.
 */

import { assert, assertEquals } from "jsr:@std/assert";

import {
  buildEmitCoachStateTool,
  type CoachStateContent,
  COACH_STATE_BUILDER_VERSION,
  EMIT_COACH_STATE_TOOL,
  evaluationFromCoachState,
  FOCUS_AREAS,
  REASON_CODES,
  renderEvaluationForCoach,
} from "./coach-state.ts";
import { NORMATIVE_KEYS } from "./athlete-model.ts";

function sampleCoachState(): CoachStateContent {
  return {
    coach_state_builder_version: COACH_STATE_BUILDER_VERSION,
    headline: "Strong squat base, but the Olympic lifts are the unlock toward your competitor goal.",
    summary: "Your absolute strength is a real asset. The snatch and clean & jerk lag the squat, "
      + "which caps how much of that strength shows up in competition. This cycle leans technical.",
    priorities: [
      {
        focus: "olympic_lifting", rank: 2, confidence: "high",
        reasons: ["oly_imbalance", "supports_stated_goal"],
        evidence: ["snatch_to_back_squat", "clean_jerk_to_back_squat"],
        athlete_facing_rationale: "Your snatch sits well below where your squat says it could be.",
        recommended_action: "Add dedicated snatch technical volume.",
      },
      {
        focus: "aerobic_capacity", rank: 1, confidence: "medium",
        reasons: ["time_domain_weakness", "highest_expected_roi"],
        evidence: ["power_overall_percentile"],
        athlete_facing_rationale: "Long-domain work is your biggest competition gap.",
        recommended_action: "Bias conditioning toward sustained aerobic pieces.",
      },
      {
        focus: "gymnastics_pulling", rank: 3, confidence: "low",
        reasons: ["low_skill_proficiency", "skill_gate_risk"],
        evidence: [], // unlinked / self-reported only → confidence low, no normative
        athlete_facing_rationale: "Muscle-ups are a competition gate you've rated yourself low on.",
        recommended_action: "Build strict pulling strength toward the first muscle-up.",
      },
    ],
    maintain: [
      {
        focus: "powerlifting_strength", reasons: ["already_at_standard"],
        athlete_facing_rationale: "Your squat and deadlift are genuine strengths — we'll keep them sharp.",
      },
    ],
    deprioritize: [
      { focus: "anaerobic_capacity", reasons: ["recovery_budget_limited", "not_goal_relevant"] },
    ],
    recovery_posture: { stance: "standard", confidence: "medium", reasons: ["masters_age"] },
    strength_emphasis: { value: "technical", confidence: "high", reasons: ["oly_imbalance"] },
  };
}

// ============================================================
// Chat render: judgment for every paid tier, lever only for programming
// ============================================================

Deno.test("the coaches read the evaluation the athlete reads, labelled as an assessment, with no ranking and no plan rules", () => {
  const cs = sampleCoachState();
  const text = renderEvaluationForCoach(cs);
  assert(text.includes("THE ATHLETE'S EVALUATION"));
  assert(text.includes("NOT the plan their program follows"));
  assert(text.includes(`Headline: ${cs.headline}`));
  assert(text.includes(`Analysis: ${cs.summary}`));
  for (const p of cs.priorities) {
    assert(text.includes(p.athlete_facing_rationale));
    assert(text.includes(p.recommended_action));
  }
  for (const gone of ["Priorities (ranked)", "ADJUSTMENT RULES", "re-litigate", "Recovery stance", "Strength emphasis", "Deliberately set aside", "work WITHIN this plan", "profile bans"]) {
    assert(!text.includes(gone), `still says "${gone}"`);
  }
  // No focus-area keys and no rank numbers: only the words the athlete reads.
  for (const p of cs.priorities) assert(!text.includes(p.focus), p.focus);
});

// ============================================================
// Deterministic projection → EvaluationOutput
// ============================================================

Deno.test("evaluationFromCoachState projects the legacy eval shape, rank-ordered", () => {
  const ev = evaluationFromCoachState(sampleCoachState());

  assertEquals(ev.headline_takeaway, sampleCoachState().headline);
  assertEquals(ev.detailed_analysis, sampleCoachState().summary);

  // weaknesses_and_priorities = priorities by rank (1 first) → rationale text.
  assertEquals(ev.weaknesses_and_priorities[0], "Long-domain work is your biggest competition gap.");
  assertEquals(ev.weaknesses_and_priorities.length, 3);

  // recommendations = priorities by rank → recommended_action.
  assertEquals(ev.recommendations[0], "Bias conditioning toward sustained aerobic pieces.");

  // strengths = maintain rationales.
  assertEquals(ev.strengths.length, 1);
  assert(ev.strengths[0].includes("genuine strengths"));
});

Deno.test("projection is decision-locked (rationale text never invented)", () => {
  const cs = sampleCoachState();
  const ev = evaluationFromCoachState(cs);
  // Every weakness line is literally a priority's rationale — no drift possible.
  const rationales = cs.priorities.map((p) => p.athlete_facing_rationale);
  for (const w of ev.weaknesses_and_priorities) assert(rationales.includes(w));
});

// ============================================================
// Enum / schema integrity
// ============================================================

Deno.test("tool-schema enums match the as-const arrays (single source of truth)", () => {
  const props = EMIT_COACH_STATE_TOOL.input_schema.properties;
  const focusEnum = props.priorities.items.properties.focus.enum;
  const reasonEnum = props.priorities.items.properties.reasons.items.enum;
  const evidenceEnum = props.priorities.items.properties.evidence.items.enum;

  assertEquals(focusEnum, [...FOCUS_AREAS]);
  assertEquals(reasonEnum, [...REASON_CODES]);
  assertEquals(evidenceEnum, [...NORMATIVE_KEYS]);
});

Deno.test("no duplicate enum members", () => {
  assertEquals(new Set(FOCUS_AREAS).size, FOCUS_AREAS.length);
  assertEquals(new Set(REASON_CODES).size, REASON_CODES.length);
  assertEquals(new Set(NORMATIVE_KEYS).size, NORMATIVE_KEYS.length);
});

Deno.test("locked vocabulary counts (guards accidental edits)", () => {
  assertEquals(FOCUS_AREAS.length, 12); // v1.19: squat_cycling joined (Workout Signatures pilot evidence)
  assertEquals(REASON_CODES.length, 21); // v1.8: observed_progress/observed_plateau retired with the inference layer
  // 19 blessed 2026-11-03: 6 strength ratios + 5 intra-lift chains
  // (thresholds v2) + 2 pace-retention + 4 bodyweight bars + 2 competition
  // percentiles — the guard had been left at 12 through several documented
  // additions and was failing on main, which disarms the tripwire.
  assertEquals(NORMATIVE_KEYS.length, 19);
});

Deno.test("low_skill_proficiency exists — the unlinked-athlete gymnastics gap signal", () => {
  assert((REASON_CODES as readonly string[]).includes("low_skill_proficiency"));
});

// ============================================================
// Step 1.5 — dynamic evidence enum (movement keys join the keyspace)
// ============================================================

Deno.test("buildEmitCoachStateTool sets the evidence enum without mutating the base", () => {
  const keys = [...NORMATIVE_KEYS, "ghd_sit_up_competition_percentile"];
  const tool = buildEmitCoachStateTool(keys);
  const evEnum = tool.input_schema.properties.priorities.items.properties.evidence.items.enum;
  assertEquals(evEnum, keys);
  assert(evEnum.includes("ghd_sit_up_competition_percentile"));

  // The static base tool is untouched (structuredClone, not mutation).
  const baseEnum = EMIT_COACH_STATE_TOOL.input_schema.properties.priorities.items.properties.evidence.items.enum;
  assert(!baseEnum.includes("ghd_sit_up_competition_percentile"));
});

Deno.test("the evaluation describes where the athlete stands and what they need, and never speaks about the future program (2026-11-28)", async () => {
  const { COACH_STATE_SYSTEM_PROMPT: p } = await import("./coach-state-prompt.ts");
  assert(p.includes("DESCRIBE, NEVER PROMISE"));
  assert(p.includes("Naming training needs and priorities is right"));
  assert(p.includes("NEVER say what their program will do or contain"));
  assert(p.includes("recommended_action states what this area NEEDS, as a need"));
  assert(p.includes("Do NOT say when, or whether, their program will include it."));
  for (const gone of [
    "fold the test into the plan",
    "we'll test your 5k row early in the cycle",
    "what the cycle feels like, what comes later",
    "what it changes about the plan ahead",
    "the plan re-aims around them",
    "recommended_action is the strategy-level move",
  ]) assert(!p.includes(gone), `the evaluation prompt still says "${gone}"`);
  // Existing evaluations are not rewritten: the builder version is unchanged, so a
  // stored evaluation is reused until the athlete's own inputs change.
  const { COACH_STATE_BUILDER_VERSION } = await import("./coach-state.ts");
  assertEquals(COACH_STATE_BUILDER_VERSION, "v1.20");
});

/**
 * coach-state.ts
 *
 * What is left of the coach state (2026-12-06). No coach state has been made
 * since 2026-12-03: the evaluation is written straight from the member
 * record, and the table that held coach states is dropped. The shapes, the
 * AI tool, the reason codes, the comparison and the renderers that lived
 * here were deleted with it.
 *
 * Five definitions are still used by live code and stay here under the old
 * file name: the focus areas (the program writer, signature workouts and the
 * gym cohort envelope) and three small value lists the planner's typed input
 * uses.
 */

/** The trainable development axes. Every ALL_SKILL_KEYS skill maps to exactly
 *  one gymnastics/skill axis; conditioning is energy-system, not modality. */
export const FOCUS_AREAS = [
  // strength / lifting
  "olympic_lifting",
  "powerlifting_strength",
  "posterior_chain",
  "upper_body_pressing",
  // gymnastics / skill (pulling = pull-ups/MUs/T2B/rope; pressing = HSPU/dips/
  // wall walks; midline = GHD/L-sit; skill_coordination = DU/pistols/HS walk)
  "gymnastics_pulling",
  "gymnastics_pressing",
  "midline",
  "skill_coordination",
  // squat endurance (v1.19): HIGH-REP squat capacity under fatigue — wall
  // balls, light thrusters, lunge/pistol volume. Leg muscular endurance,
  // NOT maximal squat strength (that's powerlifting_strength).
  "squat_cycling",
  // conditioning (energy systems; modality/time-domain carried by ReasonCode)
  "aerobic_capacity",
  "anaerobic_capacity",
  "mixed_modal_conditioning",
] as const;
export type FocusArea = typeof FOCUS_AREAS[number];


/** Confidence in the DECISION (not in the facts — that's the Athlete Model's
 *  capability confidence). Sometimes the coach knows; sometimes evidence is
 *  mixed. Distinct type so the two meanings never conflate. */
export type DecisionConfidence = "low" | "medium" | "high";

/** Abstract, reusable coaching intent — NOT generator-specific. Step 3's
 *  skeleton maps it onto its concrete strength lever. */
export type StrengthEmphasis = "technical" | "balanced" | "absolute_strength";

export type RecoveryStance = "aggressive" | "standard" | "conservative";

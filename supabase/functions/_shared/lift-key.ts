/**
 * lift-key.ts — which of the athlete's profile lifts a written weight is
 * judged against.
 *
 * THE RULE: the AI that wrote the movement says which profile lift it counts
 * toward (`counts_toward`, see counts-toward.ts) and code reads that. The
 * movement's NAME is never read (2026-12-02): every movement an AI writes
 * carries the tag, and a hand-typed one is tagged within the hour
 * (label-movements). A movement with no tag yet is judged against no lift.
 *
 * Before 2026-11-25 the lift was found by exact, case-sensitive spelling:
 * "Clean And Jerk" (73 weighted entries) missed the list on a capital A and
 * got no limit. From then until 2026-12-02 the spelling list was still the
 * fallback for an untagged movement.
 */
import { isLabelled, liftCountedToward } from "./counts-toward.ts";

/** Exact display name → profile lift key. Used ONLY by the gym-class cohort
 *  scaler (engine/cohort.ts), which is set aside. Not read for a member. */
export const DISPLAY_TO_LIFT_KEY: Record<string, string> = {
  "Back Squat": "back_squat",
  "Front Squat": "front_squat",
  "Overhead Squat": "overhead_squat",
  "Deadlift": "deadlift",
  "Snatch": "snatch",
  "Power Snatch": "power_snatch",
  "Clean": "clean",
  "Clean and Jerk": "clean_and_jerk",
  "Clean & Jerk": "clean_and_jerk",
  "Jerk": "jerk",
  "Power Clean": "power_clean",
  "Push Jerk": "push_jerk",
  "Press": "press",
  "Strict Press": "press",
  "Push Press": "push_press",
  "Bench Press": "bench_press",
};

/**
 * The profile lift this movement's weight is judged against, or undefined.
 * It is the AI's own tag. A weight the writer marked as NOT on a barbell is
 * never judged against a barbell max.
 */
export function liftKeyOf(m: { movement: string; counts_toward?: string | null; on_barbell?: boolean | null }): string | undefined {
  if (!isLabelled(m.counts_toward) || m.on_barbell === false) return undefined;
  return liftCountedToward(m.counts_toward) ?? undefined;
}

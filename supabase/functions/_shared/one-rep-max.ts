/**
 * The estimated one-rep max: ONE rule (Epley + reps in reserve from RPE).
 * Import-free, so the server's readers and the page's types can share it.
 *
 * effective_reps = reps + RIR, where RIR = max(0, 10 - rpe). A set of
 * 5 @ RPE 8 (2 in reserve) implies ~a 7-rep capacity → a higher 1RM than
 * 5 @ RPE 10. No RPE → no RIR bonus (conservative). The Inference Engine,
 * not this function, decides whether the estimate moves a belief.
 *
 * A single with nothing in reserve IS the one-rep max: it estimates as the
 * weight itself (owner, 2026-12-17). The formula used to add a thirtieth to
 * it, so a 400 single read 413.
 *
 * This is the one rule: the stored training summary and the Training Log's
 * estimated-1RM chart (training-strength-answer.ts) both read it.
 */

/** The estimate, not rounded, in the unit the weight is given in. */
export function oneRepMaxEstimate(weight: number, reps: number, rpe: number | null): number {
  const rir = rpe != null && rpe >= 1 && rpe <= 10 ? Math.max(0, 10 - rpe) : 0;
  const effReps = Math.max(1, reps + rir);
  if (effReps <= 1) return weight;
  // Epley; clamp effective reps so a 20-rep set doesn't produce a wild 1RM.
  const capped = Math.min(effReps, 12);
  return weight * (1 + capped / 30);
}

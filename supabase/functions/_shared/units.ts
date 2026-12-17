/**
 * Pounds and kilos: the one factor (owner, 2026-12-17). 1 lb is exactly
 * 0.45359237 kg. No imports, so a page can read it too.
 */
export const KG_PER_LB = 0.45359237;
export const LB_PER_KG = 1 / KG_PER_LB;

/** A stored bodyweight in kilos. The unit is what the profile says ("lbs" or
 *  "kg"); with neither, nothing is assumed and there is no figure. */
export function bodyweightKg(weight: unknown, units: unknown): number | null {
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) return null;
  if (units === "lbs") return weight * KG_PER_LB;
  if (units === "kg") return weight;
  return null;
}

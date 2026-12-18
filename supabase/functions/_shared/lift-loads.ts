/**
 * THEIR LOADS: every percentage of a lift on the member's profile, worked out
 * here and nowhere else, so the Coach quotes a load and never multiplies one
 * out (owner, 2026-12-18: a number about the member comes from their record
 * or from the server's own calculation).
 *
 * One line per 1RM lift on file, 50% to 95% in steps of 5, each rounded to
 * what loads on a barbell (the nearest 5 lb, or 2.5 kg): the same rounding a
 * written program weight gets (save-program-v3.ts roundToPlateMath).
 *
 * Pure. "" when no lift is on file.
 */
export const LIFT_LOADS_TITLE =
  "THEIR LOADS (worked out by the app from the 1RM lifts on their profile; each is rounded to what loads on a barbell)";

export const LOAD_PERCENTS = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95] as const;

/** The nearest 5 lb, or 2.5 kg. */
export function barbellLoad(weight: number, unit: "kg" | "lbs"): number {
  const step = unit === "kg" ? 2.5 : 5;
  return Math.round(weight / step) * step;
}

export function liftLoadsText(profile: { lifts?: Record<string, unknown> | null; units?: string | null } | null | undefined): string {
  if (!profile) return "";
  const unit = profile.units === "kg" ? "kg" : "lbs";
  const lines: string[] = [];
  for (const [key, value] of Object.entries(profile.lifts ?? {})) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
    const loads = LOAD_PERCENTS.map((p) => `${p}% ${barbellLoad((value * p) / 100, unit)}`).join(", ");
    lines.push(`${key.replace(/_/g, " ")} (1RM on file ${value} ${unit}): ${loads}`);
  }
  return lines.join("\n");
}

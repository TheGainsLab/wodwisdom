/**
 * units-on-file.ts — the member's weight unit, as saved, with nothing put in
 * its place (owner, 2026-12-19, D109).
 *
 * The profile stores "lbs" or "kg". Until now a reader that found neither
 * wrote the member's weights in pounds. Checked 2026-12-19: all 357 profiles
 * have one of the two saved, so the stand-in never changed an answer; it is
 * removed so that it never can. A text says "not set"; a program writer
 * stops. Pure, no imports.
 */
export type Units = "lbs" | "kg";

/** The unit as saved; null when neither is saved. */
export function unitsOnFile(value: unknown): Units | null {
  return value === "kg" || value === "lbs" ? value : null;
}

/** The unit a program is written in. A writer cannot write a weight without
 *  it, so none saved stops the build; the error is logged by the caller. */
export function requireUnits(value: unknown): Units {
  const u = unitsOnFile(value);
  if (!u) throw new Error("units are not on file: a program cannot be written without knowing whether the member lifts in lbs or kg");
  return u;
}

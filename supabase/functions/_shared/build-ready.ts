/**
 * build-ready — whether a member's saved profile can be written from.
 *
 * A program is written from the member's own saved values and from nothing
 * put in their place (D108, D109), and not from a value the profile form no
 * longer allows (D126, owner 2026-12-19: seven profiles hold one, saved
 * before the limits; what they saved is left as it is and the member is told
 * which field to fix). One rule, read by the builder (the member sees the
 * message) and by the payload every writer is given.
 *
 * Pure. No I/O.
 */
import { PROFILE_LIMITS } from "./profile-save.ts";
import { unitsOnFile } from "./units-on-file.ts";

export interface BuildProblem { code: string; message: string }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The first thing on the profile that stops a program being written; null when nothing does. */
export function buildProblemOf(profile: { days_per_week?: unknown; session_length_minutes?: unknown; units?: unknown } | null | undefined): BuildProblem | null {
  const { min, max } = PROFILE_LIMITS.days;
  const days = num(profile?.days_per_week);
  if (days == null) return { code: "DAYS_PER_WEEK_REQUIRED", message: "Add your training days per week on your profile before building a program." };
  if (!Number.isInteger(days) || days < min || days > max) {
    return { code: "DAYS_PER_WEEK_OUT_OF_RANGE", message: `Your profile says ${days} training days per week. Choose ${min} to ${max} on your profile, save, then build.` };
  }
  // No length saved is the form's own starting value (D108); a saved one must be one the form offers.
  const session = profile?.session_length_minutes;
  if (session != null && !PROFILE_LIMITS.session.includes(num(session) ?? NaN)) {
    return { code: "SESSION_LENGTH_OUT_OF_RANGE", message: `Your profile says ${String(session)} minutes a session. Choose ${PROFILE_LIMITS.session[0]} to ${PROFILE_LIMITS.session[PROFILE_LIMITS.session.length - 1]} minutes on your profile, save, then build.` };
  }
  if (unitsOnFile(profile?.units) == null) return { code: "UNITS_REQUIRED", message: "Choose lbs or kg on your profile before building a program." };
  return null;
}

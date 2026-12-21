/**
 * A competition result a member logs by hand, saved whole by the server
 * (stage 6b). The browser sends the workout entry, the score, the date and a
 * note. Everything else is decided here, in the one save:
 *
 *  - Which field the score is placed in. A workout has one entry for the men's
 *    field and another for the women's. The member's field comes from the
 *    gender on their profile; a result against the other field is refused, and
 *    with no gender on file the member is asked to set it first (owner,
 *    2026-12-18, D68). When the field of the entry cannot be read, nothing is
 *    saved: the check is never skipped.
 *  - The age band, from the age on the profile.
 *  - The date: the member's own date when none is sent, and never a date after
 *    it. Their own zone, not UTC.
 *  - Where the score would have placed (percentile, rank, field size). It is
 *    fetched and stored in the same save. When the placement cannot be had, the
 *    result is saved with those figures empty and the answer says so.
 *  - "Standards met" is stored empty: nobody is asked it (D69).
 */

import type { Gender } from "./compute-benchmarks.ts";

export const SCORE_TYPES = ["time", "reps", "load_lbs", "distance"] as const;
export type ScoreType = (typeof SCORE_TYPES)[number];

export type LoggedResultRefusal =
  | "MISSING_WORKOUT_ID"
  | "INVALID_SCORE_TYPE"
  | "INVALID_SCORE_VALUE"
  | "PROFILE_UNREADABLE"
  | "GENDER_NOT_SET"
  | "WORKOUT_UNREADABLE"
  | "OTHER_FIELD_MEN"
  | "OTHER_FIELD_WOMEN"
  | "PERFORMED_AT_IN_FUTURE";

/** The words a member reads for each refusal. One wording, here. */
export const LOGGED_RESULT_REFUSALS: Record<LoggedResultRefusal, { status: number; error: string }> = {
  MISSING_WORKOUT_ID: { status: 400, error: "Pick a workout to log a result for." },
  INVALID_SCORE_TYPE: { status: 400, error: "This workout's scoring isn't supported for logging yet." },
  INVALID_SCORE_VALUE: { status: 400, error: "Enter a valid score." },
  PROFILE_UNREADABLE: { status: 503, error: "We couldn't read your profile just now, so nothing was saved. Please try again." },
  GENDER_NOT_SET: { status: 409, error: "Set your gender on your profile before logging a competition result. It decides whether your score is placed in the men's or the women's field." },
  WORKOUT_UNREADABLE: { status: 503, error: "We couldn't check this workout just now, so nothing was saved. Please try again." },
  OTHER_FIELD_MEN: { status: 409, error: "This is the men's entry for this workout and your profile says women. Log your result against the women's entry." },
  OTHER_FIELD_WOMEN: { status: 409, error: "This is the women's entry for this workout and your profile says men. Log your result against the men's entry." },
  PERFORMED_AT_IN_FUTURE: { status: 400, error: "Pick a date that is not in the future." },
};

/** A profile's gender as the field it competes in; null when not on file. */
export function fieldOfGender(raw: unknown): Gender | null {
  if (typeof raw !== "string") return null;
  const g = raw.trim().toLowerCase();
  if (g === "men" || g === "male" || g === "m") return "men";
  if (g === "women" || g === "female" || g === "w" || g === "f") return "women";
  return null;
}

/** The competition service's division code as a field: 1 men, 2 women. Any
 *  other value is not a field this save knows. */
export function fieldOfDivision(division: unknown): Gender | null {
  if (division === 1) return "men";
  if (division === 2) return "women";
  return null;
}

/** The division code for a field, for the page's list of workouts. */
export function divisionOfField(field: Gender | null): 1 | 2 | null {
  return field === "men" ? 1 : field === "women" ? 2 : null;
}

/** Why a result may not be logged against this entry, or null when it may. */
export function fieldRefusal(memberField: Gender | null, entryField: Gender | null): LoggedResultRefusal | null {
  if (!memberField) return "GENDER_NOT_SET";
  if (!entryField) return "WORKOUT_UNREADABLE";
  if (memberField === entryField) return null;
  return entryField === "men" ? "OTHER_FIELD_MEN" : "OTHER_FIELD_WOMEN";
}

/** The competition service's seven age bands, from an age in years. */
export function ageBandFor(age: unknown): string | null {
  if (typeof age !== "number" || !Number.isFinite(age) || age <= 0) return null;
  if (age < 18) return "under_18";
  if (age <= 34) return "open_18_34";
  if (age <= 39) return "masters_35_39";
  if (age <= 44) return "masters_40_44";
  if (age <= 49) return "masters_45_49";
  if (age <= 54) return "masters_50_54";
  return "masters_55_plus";
}

/** The date the result is saved under: the one sent, or the member's own date. */
export function performedDate(sent: unknown, memberDate: string): { date: string } | { refusal: LoggedResultRefusal } {
  const date = typeof sent === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sent) ? sent : memberDate;
  return date > memberDate ? { refusal: "PERFORMED_AT_IN_FUTURE" } : { date };
}

export interface Placement {
  field_size: number;
  worldwide_percentile: number;
  worldwide_rank: number;
  cohort?: { age_band?: string; cohort_size?: number; cohort_percentile?: number; cohort_rank?: number; note?: string } | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A placement answer is used only when it carries a worldwide percentile. */
export function readPlacement(payload: unknown): Placement | null {
  const p = payload as Placement | null;
  if (!p || typeof p !== "object" || num(p.worldwide_percentile) == null) return null;
  return p;
}

/** The five stored figures of a placement; all empty when there is none. */
export function placementColumns(p: Placement | null) {
  return {
    worldwide_percentile: p ? num(p.worldwide_percentile) : null,
    worldwide_rank: p ? num(p.worldwide_rank) : null,
    field_size: p ? num(p.field_size) : null,
    cohort_percentile: p ? num(p.cohort?.cohort_percentile) : null,
    cohort_size: p ? num(p.cohort?.cohort_size) : null,
  };
}

/** What the save needs to know about the workout entry. */
export interface WorkoutEntry {
  division: unknown;
  workout_catalog_id: string | null;
  workout_name: string | null;
  movements: string[] | null;
  time_domain: string | null;
  classification: string | null;
}

/** Movement names from a catalog movements array ({name} objects or strings). */
function movementNames(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const names = raw
    .map((m) => (typeof m === "string" ? m : (m as { name?: unknown } | null)?.name))
    .filter((n): n is string => typeof n === "string" && n.trim() !== "");
  return names.length ? names : null;
}

/** The service's answer for one workout entry, as the save reads it. */
export function readWorkoutEntry(json: unknown): WorkoutEntry | null {
  if (!json || typeof json !== "object") return null;
  const top = json as Record<string, unknown>;
  // The detail may be flat or nest the spec under `workout`.
  const spec = (top.workout ?? top) as Record<string, unknown>;
  const td = spec.time_domain as { bucket?: unknown } | null | undefined;
  const id = top.workout_catalog_id;
  return {
    division: top.division ?? spec.division ?? null,
    workout_catalog_id: typeof id === "string" && id ? id : null,
    workout_name: typeof top.workout_name === "string" ? top.workout_name : null,
    movements: movementNames(spec.movements),
    time_domain: typeof td?.bucket === "string" ? td.bucket : null,
    classification: typeof spec.classification === "string" ? spec.classification : null,
  };
}

const TIMEOUT_MS = 8_000;

async function service(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<unknown | null> {
  const baseUrl = Deno.env.get("COMPETITION_SERVICE_BASE_URL");
  const serviceKey = Deno.env.get("COMPETITION_SERVICE_KEY");
  if (!baseUrl || !serviceKey) {
    console.error("[logged-result] missing COMPETITION_SERVICE_* env");
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
      method: init.method,
      headers: { "X-Service-Key": serviceKey, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    if (!resp.ok) {
      console.warn(`[logged-result] ${init.method} ${path} HTTP ${resp.status}`);
      return null;
    }
    return await resp.json().catch(() => null);
  } catch (err) {
    console.warn(`[logged-result] ${init.method} ${path} failed: ${(err as Error).message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The workout entry from the competition service; null when it cannot be read. */
export async function fetchWorkoutEntry(competitionWorkoutId: string): Promise<WorkoutEntry | null> {
  return readWorkoutEntry(await service(`/workouts/${encodeURIComponent(competitionWorkoutId)}`, { method: "GET" }));
}

/** Where a score would have placed; null when the service does not say. */
export async function fetchPlacement(
  competitionWorkoutId: string,
  score: { score_value: number; score_type: ScoreType; finished: boolean | null; age_band: string | null },
): Promise<Placement | null> {
  const body: Record<string, unknown> = { score_value: score.score_value, score_type: score.score_type };
  if (score.finished != null) body.finished = score.finished;
  if (score.age_band) body.age_band = score.age_band;
  return readPlacement(await service(`/workouts/${encodeURIComponent(competitionWorkoutId)}/placement`, { method: "POST", body }));
}

// ── The score as sent (build 20) ─────────────────────────────────────────────

/** "12:00 cap", or "the cap" when its length is not known. */
function capWords(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} cap`;
}

/**
 * The score the member typed, as the number that is saved. A time is sent as
 * the minutes and seconds typed and added up here (the form used to add them
 * up itself). `time_cap_seconds` is the cap the form showed for a workout a
 * member can finish or be capped on: a finished time must be under it.
 */
export function scoreSent(body: Record<string, unknown>): { value: number } | { refusal: "INVALID_SCORE_VALUE" } | { refusal: "TIME_NOT_UNDER_CAP"; error: string } {
  if (body.score_type === "time" && (body.minutes !== undefined || body.seconds !== undefined)) {
    const whole = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
    const m = whole(body.minutes), sec = whole(body.seconds);
    if (m == null || sec == null || sec > 59) return { refusal: "INVALID_SCORE_VALUE" };
    const total = m * 60 + sec;
    if (total <= 0) return { refusal: "INVALID_SCORE_VALUE" };
    const cap = typeof body.time_cap_seconds === "number" && Number.isInteger(body.time_cap_seconds) && body.time_cap_seconds > 0 ? body.time_cap_seconds : null;
    if (body.finished === true && cap != null && total >= cap) {
      return { refusal: "TIME_NOT_UNDER_CAP", error: `If you finished, your time must be under the ${capWords(cap)}.` };
    }
    return { value: total };
  }
  const v = typeof body.score_value === "number" ? body.score_value : NaN;
  return Number.isFinite(v) && v > 0 ? { value: v } : { refusal: "INVALID_SCORE_VALUE" };
}

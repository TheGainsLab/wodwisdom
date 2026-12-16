/**
 * engine-rolling — the rolling average of a session type on a machine: how the
 * member's last five scored sessions of that type went against their targets.
 * It multiplies the next target of that type on that machine.
 *
 * Worked out here, from the saved sessions, for everything that uses or quotes
 * it: the day's targets (engine-day-load) and the Coach (engine-section). It
 * is not stored. Until 2026-12-16 the browser kept a running copy in
 * engine_user_performance_metrics, and on a day with no saved target it put
 * pace ÷ time-trial pace there (about 0.7 on a 70% day), which then multiplied
 * the next target of that type: six members' Polarized targets sat near 50% of
 * their time trial. A session with no target has no score and is not counted
 * (founder, 2026-12-16).
 *
 * Pure. Reads nothing.
 */

/** Session types whose target does not adjust: they move only with the time
 *  trial. Polarized base work is meant to stay easy, and its all-out bursts
 *  count in the output but not in the target (founder, 2026-12-16). */
export const NO_ROLLING_TYPES = new Set(["polarized"]);

/** Session types the browser scored on another basis before the server took
 *  over (Flux: against the fast minutes only, 12-15% high). Only sessions the
 *  server scored count for these. */
export const SERVER_SCORED_ONLY = new Set(["flux"]);

/** The mark the server leaves in workout_data on a session it scored. */
export const SCORED_FROM_ROWS = "rows";

export const ROLLING_WINDOW = 5;

export interface RollingSession {
  day_type?: unknown; modality?: unknown; completed?: unknown;
  target_pace?: unknown; actual_pace?: unknown; created_at?: unknown; workout_data?: unknown;
}

function positive(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The moment pacing last started fresh for a member: their latest restart of
 *  any program, or their Engine reset, whichever is later. Null when neither. */
export function rollingCutoff(profile: { engine_restarts?: unknown; engine_reset_at?: unknown } | null | undefined): string | null {
  const times: string[] = [];
  const restarts = profile?.engine_restarts;
  if (restarts && typeof restarts === "object") {
    for (const v of Object.values(restarts as Record<string, unknown>)) if (typeof v === "string" && Number.isFinite(Date.parse(v))) times.push(v);
  }
  const reset = profile?.engine_reset_at;
  if (typeof reset === "string" && Number.isFinite(Date.parse(reset))) times.push(reset);
  if (!times.length) return null;
  return times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

/** Whether a session counts toward the rolling average of its type. */
export function isScored(s: RollingSession, cutoff: string | null): boolean {
  if (s.completed === false) return false;
  if (positive(s.target_pace) == null || positive(s.actual_pace) == null) return false;
  if (cutoff && !(typeof s.created_at === "string" && Date.parse(s.created_at) > Date.parse(cutoff))) return false;
  if (SERVER_SCORED_ONLY.has(String(s.day_type))) {
    const data = s.workout_data as { scored_from?: unknown } | null | undefined;
    if (data?.scored_from !== SCORED_FROM_ROWS) return false;
  }
  return true;
}

/**
 * The rolling average for one session type on one machine: the mean of pace ÷
 * target over the last five scored sessions. Null when the type does not
 * adjust, or no session of it has a score yet (the target is then unadjusted).
 * `sessions` may hold any of the member's sessions, in any order.
 */
export function rollingRatio(sessions: RollingSession[], dayType: string, modality: string, cutoff: string | null): number | null {
  if (NO_ROLLING_TYPES.has(dayType)) return null;
  const scored = sessions
    .filter((s) => s.day_type === dayType && s.modality === modality && isScored(s, cutoff))
    .sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)))
    .slice(0, ROLLING_WINDOW);
  if (!scored.length) return null;
  return scored.reduce((sum, s) => sum + positive(s.actual_pace)! / positive(s.target_pace)!, 0) / scored.length;
}

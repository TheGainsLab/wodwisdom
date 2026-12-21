/**
 * engine-session — what a finished Engine session comes to: its pace, the
 * target it is scored against, the score, and the question put to the member
 * when the number looks like a slip. Worked out here for the function that
 * saves the session (engine-session-save) and for the form's own pace line,
 * which asks that function. Until 2026-12-16 the day page did these sums in
 * the browser and wrote the results itself (founder, 2026-12-16: every figure
 * about a member is worked out in one place, the server).
 *
 * Pure. Reads nothing, writes nothing.
 */

import { workIncrement } from "./engine-block-resolve.ts";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { type DayRowBlock, isFineUnit, isRateUnit, paceDisplay } from "./engine-day-rows.ts";

function num(v: unknown, fallback = 0): number {
  if (typeof v === "number") return v;
  if (Array.isArray(v) && typeof v[0] === "number") return v[0];
  return fallback;
}

/** The day's work time in seconds, rests left out. */
export function workSeconds(day: CatalogEngineDay): number {
  const params = [day.block_1_params, day.block_2_params, day.block_3_params, day.block_4_params];
  let total = 0;
  for (let b = 0; b < (day.block_count ?? 1); b++) {
    const raw = params[b];
    if (!raw) continue;
    const rounds = num(raw.rounds, 1);
    const work = num(raw.workDuration, 0);
    if (work === 0) continue;
    const progression = raw.workProgression;
    // Flux and polarized: workDuration is the whole continuous time.
    if (progression === "alternating_paces" || progression === "continuous_with_bursts" || progression === "progressive_flux_intensity") total += work;
    // Work that lengthens each round.
    else total += rounds * work + workIncrement(raw) * (rounds * (rounds - 1)) / 2;
  }
  return total;
}

/** The work time in whole minutes: what a session's pace is divided by. */
export function workMinutes(day: CatalogEngineDay): number {
  return Math.round(workSeconds(day) / 60);
}

/** "27:00", "1:02:05". */
export function clock(seconds: number): string {
  if (seconds < 0) seconds = 0;
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const UNIT_LABELS: Record<string, string> = { cal: "Calories", watts: "Watts", meters: "Meters", kilometers: "Kilometers", miles: "Miles" };
/** The unit as the results form names it ("Meters"). */
export function unitLabel(units: string): string {
  return UNIT_LABELS[units] ?? units;
}

export const HEART_RATE_MIN = 30;
export const HEART_RATE_MAX = 230;
/** Below half or above double the target, the number is more likely a slip than a result. */
export const OFF_TARGET_LOW = 0.5;
export const OFF_TARGET_HIGH = 2;
/** A day with no target is held against the time-trial pace; short bursts run well above it. */
export const OFF_BASELINE_HIGH = 3;

export interface SessionScore {
  /** The work time the pace is over, in seconds: the day's own, else the time on the clock. */
  work_seconds: number;
  /** Output per work minute (watts: the output itself). */
  pace: number;
  /** The pace as the form shows it. */
  pace_text: string;
  /** The day's one target on this machine, or null when it has none. */
  target_pace: number | null;
  /** pace ÷ target, or null with no target. */
  performance_ratio: number | null;
  /** The target as an output over the session (watts: the target itself), whole units; null with no target. */
  target_output: number | null;
  /** What to ask before saving, or null when the number raises no question. */
  question: string | null;
}

/**
 * Score a typed output. `averageTarget` is the day's one target on the machine
 * (engine-day-load) and `trialPace` the time-trial pace in force on it; both
 * null when there is none. `elapsedSeconds` is the time on the member's clock,
 * used only for a day with no work time of its own.
 */
export function scoreSession(day: CatalogEngineDay, modality: string, units: string, output: number, averageTarget: number | null, trialPace: number | null, elapsedSeconds: number): SessionScore {
  const ownSeconds = workSeconds(day);
  const minutes = workMinutes(day) || Math.round(elapsedSeconds / 60);
  const pace = isRateUnit(units) ? output : (minutes > 0 ? output / minutes : 0);
  const isTrial = day.day_type === "time_trial";
  const target = !isTrial && averageTarget != null && averageTarget > 0 ? averageTarget : null;
  const ratio = target != null && pace > 0 ? pace / target : null;
  const pace_text = paceDisplay(pace, units, modality);
  const work_seconds = ownSeconds || Math.max(0, Math.round(elapsedSeconds));

  let question: string | null = null;
  if (isTrial) {
    question = `${String(output)} ${unitLabel(units).toLowerCase()} in ${clock(work_seconds)}: ${pace_text}. Every later target is set from this. Save it as your baseline?`;
  } else if (target != null) {
    if (pace > 0 && (ratio! < OFF_TARGET_LOW || ratio! > OFF_TARGET_HIGH)) question = `That is ${Math.round(ratio! * 100)}% of your target. Check the number, then save it if it is right.`;
  } else if (trialPace != null && trialPace > 0 && pace > 0) {
    const against = pace / trialPace;
    if (against < OFF_TARGET_LOW || against > OFF_BASELINE_HIGH) question = `That is ${Math.round(against * 100)}% of your time-trial pace. Check the number, then save it if it is right.`;
  }
  // Whole units, except miles and kilometres: three decimals (a session is a few of them).
  const targetOutput = target == null ? null : isRateUnit(units) ? target : target * (workMinutes(day) || Math.max(elapsedSeconds / 60, 1));
  const target_output = targetOutput == null ? null : isFineUnit(units) ? Math.round(targetOutput * 1000) / 1000 : Math.round(targetOutput);
  return { work_seconds, pace, pace_text, target_pace: target, performance_ratio: ratio, target_output, question };
}

/** What the saved session records about the day's shape, from the day's rows. */
export function sessionShape(rows: DayRowBlock[], blockRestSeconds: number | null | undefined): { intervals_completed: number; total_intervals: number; total_work_time: number; total_rest_time: number; avg_work_rest_ratio: number | null } {
  let work = 0, rest = 0, intervals = 0;
  for (const block of rows) for (const row of block.rows) {
    if (row.kind === "rest") rest += row.durationSeconds;
    else { work += row.durationSeconds; intervals++; }
  }
  if (rows.length > 1 && blockRestSeconds && blockRestSeconds > 0) rest += (rows.length - 1) * blockRestSeconds;
  return { intervals_completed: intervals, total_intervals: intervals, total_work_time: work, total_rest_time: rest, avg_work_rest_ratio: rest > 0 ? work / rest : null };
}

export interface SessionInput { output: number; average_heart_rate: number | null; peak_heart_rate: number | null; perceived_exertion: number | null; interval_scores: Array<number | null> | null }

/** What the form shows from the scores typed for the separate parts. */
export interface PartsSummary {
  /** The session total from the parts, when every part has a score: their sum, or their average for a rate (watts). Null until every part is filled. */
  total: number | null;
  /** "First → last round" as the form states it: the two scores and the change between them. Null with fewer than two scores. */
  fade: { first: number; last: number; text: string } | null;
}

/** The total and the first-to-last change from the scores typed for each
 *  part (owner, 2026-12-19: the typing is on the phone, the working out is
 *  here). `scores` has one slot per work part; a slot not filled is null. */
export function partsSummary(scores: unknown, units: string): PartsSummary {
  const slots = Array.isArray(scores) ? scores.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)) : [];
  const filled = slots.filter((v): v is number => v != null);
  let total: number | null = null;
  if (slots.length > 0 && filled.length === slots.length) {
    const sum = filled.reduce((a, b) => a + b, 0);
    const places = isFineUnit(units) ? 1000 : 10;
    total = Math.round((isRateUnit(units) ? sum / filled.length : sum) * places) / places;
  }
  let fade: PartsSummary["fade"] = null;
  if (filled.length >= 2 && filled[0] > 0) {
    const first = filled[0], last = filled[filled.length - 1];
    const percent = Math.round(((last - first) / first) * 100);
    fade = { first, last, text: `${percent >= 0 ? "+" : ""}${percent}%` };
  }
  return { total, fade };
}

/** How a session went against its target, for the colour of the result line:
 *  5% or more over is "above", within 5% either way is "on", under that is "below". */
export const VERDICT_BAND = 0.05;
export function resultVerdict(ratio: number | null): "above" | "on" | "below" | null {
  if (ratio == null || !Number.isFinite(ratio)) return null;
  return ratio >= 1 + VERDICT_BAND ? "above" : ratio >= 1 - VERDICT_BAND ? "on" : "below";
}

/** Read what the member typed. A problem is a sentence for the form; nothing is saved with one. */
export function readSessionInput(body: Record<string, unknown>, units: string): { input: SessionInput } | { problem: string; field: "output" | "average_heart_rate" | "peak_heart_rate" | "perceived_exertion" } {
  const output = typeof body.total_output === "number" ? body.total_output : NaN;
  if (!Number.isFinite(output) || output <= 0) return { problem: `Enter your ${unitLabel(units).toLowerCase()} for this session.`, field: "output" };
  const heart = (v: unknown): number | null | "bad" => {
    if (v == null) return null;
    return typeof v === "number" && Number.isInteger(v) && v >= HEART_RATE_MIN && v <= HEART_RATE_MAX ? v : "bad";
  };
  const avg = heart(body.average_heart_rate), peak = heart(body.peak_heart_rate);
  if (avg === "bad") return { problem: `Heart rate must be between ${HEART_RATE_MIN} and ${HEART_RATE_MAX}.`, field: "average_heart_rate" };
  if (peak === "bad") return { problem: `Heart rate must be between ${HEART_RATE_MIN} and ${HEART_RATE_MAX}.`, field: "peak_heart_rate" };
  // Effort is saved only when the member chose one: an untouched scale saves nothing (founder, 2026-12-15).
  const rpe = body.perceived_exertion;
  if (rpe != null && !(typeof rpe === "number" && Number.isInteger(rpe) && rpe >= 1 && rpe <= 10)) return { problem: "Effort is a whole number from 1 to 10.", field: "perceived_exertion" };
  const raw = Array.isArray(body.interval_scores) ? body.interval_scores : null;
  const scores = raw ? raw.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)) : null;
  return { input: { output, average_heart_rate: avg, peak_heart_rate: peak, perceived_exertion: (rpe as number | null | undefined) ?? null, interval_scores: scores && scores.some((v) => v != null) ? scores : null } };
}

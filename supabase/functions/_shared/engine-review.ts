/**
 * engine-review.ts — a member's Engine month in review (founder, 2026-12-08).
 *
 * Code only, like the program's (program-review.ts): what the member
 * completed in one month of their Engine program, from their own sessions,
 * worked out each time it is opened. Nothing is saved.
 *
 * The rules, all the founder's:
 *   - Just what they did. The rest is in Analytics.
 *   - No comparison with another month or an earlier result. A session's
 *     target and its percent of target are shown: that comparison is inside
 *     the session itself.
 *   - Machines are listed with the number of sessions on each and no total
 *     of work: one machine can be logged in more than one unit.
 *   - Time trials are their own block and are not repeated among the sessions.
 *   - A session's structure is what was logged for it (its intervals, work
 *     and rest), never the word "continuous".
 *
 * A month is one month of the member's Engine program (engine_program_mapping),
 * by position. A session belongs to it when it was trained at one of the
 * month's positions in the member's current program, since they last
 * restarted it.
 *
 * A session saved with no position is a time trial done to calibrate a
 * machine, started from a day of the program without doing that day. It is
 * shown, as the time trial it was, in the month of the day it was started
 * from. It does not complete that day: the review shows what was done, and
 * the day's own workout was not (founder, 2026-12-08). The Engine dashboard
 * counts a day done by the same test, a session logged at its position, so
 * the dashboard's month cards and this review agree (founder, 2026-12-12).
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { restartAtFor, sinceRestart } from "./engine-restart.ts";
import { type EngineProgramDay, engineSettingsOf, type ProfileRow, pullEngineProgramDays, pullEngineSessions, pullProfileRow } from "./member-record.ts";

// ── What the page is given ───────────────────────────────────────────────────

export interface EngineReviewSession {
  date: string;
  machine: string;
  /** "4 × 3:00 on, 1:30 rest", or "21 min". */
  structure: string;
  /** "5,240 meters". */
  output: string;
  /** "262.0 meters/min", or "". */
  pace: string;
  /** "target 250.0 · 105% of target", or "" when the session had no target. */
  target: string;
  /** The interval scores as logged, or []. */
  intervals: string[];
  effort: number | null;
  /** "avg 150 / peak 171", or "". */
  heartRate: string;
}

export interface EngineReview {
  month: number;
  from: string | null;
  to: string | null;
  attendance: {
    completed: number;
    days: number;
    weeks: Array<{ week: number; days: Array<{ position: number; done: boolean }> }>;
  };
  /** Most-used first. */
  machines: Array<{ name: string; sessions: number }>;
  timeTrials: EngineReviewSession[];
  /** Most-trained first; time trials are not among them. */
  types: Array<{ name: string; sessions: EngineReviewSession[] }>;
  /** Every count the page shows beside a list, counted here (build 20). */
  counts: {
    /** Days completed in each week, by week number. */
    weeks: Record<string, number>;
    machines: number;
    time_trials: number;
    /** Sessions across the types of day (time trials are not among them). */
    sessions: number;
    /** Sessions per type of day, by its name. */
    types: Record<string, number>;
  };
}

// ── The counting ─────────────────────────────────────────────────────────────

export type EngineMappingRow = EngineProgramDay;
export interface EngineSessionRow {
  date: string;
  created_at?: string | null;
  program_version: string | null;
  sequence_position: number | null;
  /** The catalog day the session was done from. */
  program_day_number: number | null;
  day_type: string | null;
  modality: string | null;
  units: string | null;
  actual_pace: number | string | null;
  target_pace: number | string | null;
  total_output: number | string | null;
  performance_ratio: number | string | null;
  perceived_exertion: number | null;
  average_heart_rate: number | null;
  peak_heart_rate: number | null;
  workout_data: Record<string, unknown> | null;
}

const TIME_TRIAL = "time_trial";

const n = (v: unknown): number | null => {
  const x = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(x) ? x : null;
};
/** 5240 → "5,240"; 92.5 → "92.5". */
const amount = (x: number): string => x >= 100 ? Math.round(x).toLocaleString("en-US") : String(Math.round(x * 100) / 100);
const clock = (seconds: number): string => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
/** "c2_row_erg" → "C2 Row Erg"; "max_aerobic_power" → "Max Aerobic Power". */
export const engineLabel = (key: string | null): string =>
  (key ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();

/** What was logged for the session: its intervals, work and rest. */
function structureOf(s: EngineSessionRow): string {
  const wd = s.workout_data ?? {};
  // Every saved session holds these three (checked live 2026-12-19); one that does not has no structure to state.
  const intervals = n(wd.total_intervals);
  const work = n(wd.total_work_time);
  if (intervals == null || work == null) return "";
  const rest = n(wd.total_rest_time) ?? 0;
  if (intervals <= 1) return work > 0 ? `${Math.round(work / 60)} min` : "";
  return `${intervals} × ${clock(work / intervals)} on${rest > 0 ? `, ${clock(rest / Math.max(intervals - 1, 1))} rest` : ""}`;
}

function sessionOf(s: EngineSessionRow): EngineReviewSession {
  const units = s.units ?? "";
  const output = n(s.total_output);
  const pace = n(s.actual_pace);
  const target = n(s.target_pace);
  const ratio = n(s.performance_ratio);
  const scores = Array.isArray(s.workout_data?.interval_scores) ? (s.workout_data!.interval_scores as unknown[]) : [];
  const hr = [
    s.average_heart_rate ? `avg ${s.average_heart_rate}` : "",
    s.peak_heart_rate ? `peak ${s.peak_heart_rate}` : "",
  ].filter(Boolean).join(" / ");
  return {
    date: s.date,
    machine: engineLabel(s.modality),
    structure: structureOf(s),
    output: output != null ? `${amount(output)} ${units}`.trim() : "",
    pace: pace ? `${pace.toFixed(1)} ${units}/min` : "",
    target: target && ratio ? `target ${target.toFixed(1)} · ${Math.round(ratio * 100)}% of target` : "",
    intervals: scores.map((x) => n(x)).filter((x): x is number => x != null).map(amount),
    effort: s.perceived_exertion ?? null,
    heartRate: hr,
  };
}

/** Pure: each session with the position it belongs at and whether it
 *  completed that day. Its own position: it did. Saved with none (34
 *  sessions, all saved 29 April to 24 July 2026, before the position was
 *  kept): it is placed only when the catalog day it names sits at exactly one
 *  position of the program, and completed nothing; where that day sits at
 *  several, which one it was is not on file and the session is placed at none
 *  (D121, owner 2026-12-19). A session that fits no position is left out. */
export function placed(sessions: EngineSessionRow[], mapping: EngineMappingRow[]): Array<EngineSessionRow & { at: number; completedDay: boolean }> {
  const positionsOf = new Map<number, number[]>();
  for (const m of mapping) {
    if (m.engine_workout_day_number != null) positionsOf.set(m.engine_workout_day_number, [...(positionsOf.get(m.engine_workout_day_number) ?? []), m.program_sequence_order]);
  }
  const onlyOf = (day: number): number | undefined => { const at = positionsOf.get(day) ?? []; return at.length === 1 ? at[0] : undefined; };
  const out: Array<EngineSessionRow & { at: number; completedDay: boolean }> = [];
  for (const s of sessions) {
    const at = s.sequence_position ?? (s.program_day_number != null ? onlyOf(s.program_day_number) : undefined);
    if (at != null) out.push({ ...s, at, completedDay: s.sequence_position != null });
  }
  return out;
}

/** Pure: the sessions of the member's current pass through their program. */
export function currentPassSessions(sessions: EngineSessionRow[], profile: ProfileRow | null): EngineSessionRow[] {
  const version = typeof profile?.engine_program_version === "string" ? profile.engine_program_version.trim() : "";
  if (!version) return [];
  return sinceRestart(sessions.filter((s) => s.program_version === version), restartAtFor(profile?.engine_restarts, version));
}

/** Pure: the month in review, from the program's days and the member's
 *  sessions of their current pass. */
export function engineReview(month: number, mapping: EngineMappingRow[], sessions: EngineSessionRow[]): EngineReview {
  const days = mapping.filter((m) => (m.month ?? 1) === month).sort((a, b) => a.program_sequence_order - b.program_sequence_order);
  const positions = new Set(days.map((d) => d.program_sequence_order));
  const mine = placed(sessions, mapping)
    .filter((s) => positions.has(s.at))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.created_at ?? "").localeCompare(b.created_at ?? ""));
  const done = new Set(mine.filter((s) => s.completedDay).map((s) => s.at));

  const machineCount = new Map<string, number>();
  for (const s of mine) machineCount.set(engineLabel(s.modality), (machineCount.get(engineLabel(s.modality)) ?? 0) + 1);

  const byType = new Map<string, EngineReviewSession[]>();
  for (const s of mine.filter((x) => x.day_type !== TIME_TRIAL)) {
    const name = engineLabel(s.day_type);
    byType.set(name, [...(byType.get(name) ?? []), sessionOf(s)]);
  }

  const weekNums = [...new Set(days.map((d) => d.week_number ?? 1))].sort((a, b) => a - b);
  const timeTrials = mine.filter((s) => s.day_type === TIME_TRIAL).map(sessionOf);
  return {
    month,
    from: mine[0]?.date ?? null,
    to: mine[mine.length - 1]?.date ?? null,
    attendance: {
      completed: done.size,
      days: days.length,
      weeks: weekNums.map((week) => ({
        week,
        days: days.filter((d) => (d.week_number ?? 1) === week).map((d) => ({ position: d.program_sequence_order, done: done.has(d.program_sequence_order) })),
      })),
    },
    machines: [...machineCount.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, sessions: count })),
    timeTrials,
    types: [...byType.entries()].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => ({ name, sessions: list })),
    counts: {
      weeks: Object.fromEntries(weekNums.map((week) => [String(week), days.filter((d) => (d.week_number ?? 1) === week && done.has(d.program_sequence_order)).length])),
      machines: machineCount.size,
      time_trials: timeTrials.length,
      sessions: [...byType.values()].reduce((n, list) => n + list.length, 0),
      types: Object.fromEntries([...byType.entries()].map(([name, list]) => [name, list.length])),
    },
  };
}

// ── Which months have a review ───────────────────────────────────────────────

export interface EngineReviewListing { month: number; from: string; to: string; completed: number }

/** Pure: the finished months, newest first. A month is finished once the
 *  member has completed its last day. */
export function engineReviewList(mapping: EngineMappingRow[], sessions: EngineSessionRow[]): EngineReviewListing[] {
  const lastOf = new Map<number, number>();
  const monthOf = new Map<number, number>();
  for (const m of mapping) {
    const month = m.month ?? 1;
    monthOf.set(m.program_sequence_order, month);
    lastOf.set(month, Math.max(lastOf.get(month) ?? 0, m.program_sequence_order));
  }
  const byMonth = new Map<number, Array<EngineSessionRow & { at: number; completedDay: boolean }>>();
  for (const s of placed(sessions, mapping)) {
    const month = monthOf.get(s.at);
    if (month != null) byMonth.set(month, [...(byMonth.get(month) ?? []), s]);
  }
  const out: EngineReviewListing[] = [];
  for (const [month, list] of byMonth) {
    const days = list.filter((s) => s.completedDay);
    if (!days.some((s) => s.at === lastOf.get(month))) continue;
    const dates = list.map((s) => s.date).sort();
    out.push({ month, from: dates[0], to: dates[dates.length - 1], completed: new Set(days.map((s) => s.at)).size });
  }
  return out.sort((a, b) => b.month - a.month);
}

// ── The reads ────────────────────────────────────────────────────────────────

/** The days of the member's Engine program and the sessions of their current
 *  pass through it, both read by the member record. Empty when they have no
 *  Engine program chosen. */
async function pullEngineReviewRows(supa: SupabaseClient, userId: string): Promise<{ mapping: EngineMappingRow[]; sessions: EngineSessionRow[] }> {
  const profile = await pullProfileRow(supa, userId);
  const { track } = engineSettingsOf(profile);
  if (!track) return { mapping: [], sessions: [] };
  const [mapping, sessions] = await Promise.all([pullEngineProgramDays(supa, track), pullEngineSessions(supa, userId)]);
  return { mapping, sessions: currentPassSessions(sessions as unknown as EngineSessionRow[], profile) };
}

/** The member's finished Engine months. */
export async function loadEngineReviewList(supa: SupabaseClient, userId: string): Promise<EngineReviewListing[]> {
  const { mapping, sessions } = await pullEngineReviewRows(supa, userId);
  return engineReviewList(mapping, sessions);
}

/** One finished Engine month in review, or null when that month is not finished. */
export async function loadEngineReview(supa: SupabaseClient, userId: string, month: number): Promise<EngineReview | null> {
  const { mapping, sessions } = await pullEngineReviewRows(supa, userId);
  if (!engineReviewList(mapping, sessions).some((m) => m.month === month)) return null;
  return engineReview(month, mapping, sessions);
}

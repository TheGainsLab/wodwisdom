/**
 * engine-day-opened — the answer the Engine day screen is given for one
 * position (engine-day-open), put together from what was read. Kept apart
 * from the function so it can be tested: a file that calls Deno.serve cannot
 * be imported by a test.
 *
 * Pure. No I/O.
 */

import type { OpenEngineDay } from "./engine-day-load.ts";
import { dayLayout, type DayLayout } from "./engine-day-layout.ts";
import { paceDisplay } from "./engine-day-rows.ts";
import { engineMachineLabel } from "./engine-machine-names.ts";
import { isCurrentPassSession, restartAtFor } from "./engine-restart.ts";
import type { EngineDayPlace } from "./member-record.ts";

/** How many past sessions of the day's type the day screen lists. */
export const HISTORY_SHOWN = 10;

/** One past session of this day's type, as the day screen lists it. */
export interface HistoryRow {
  id: string;
  date: string;
  /** The machine it was done on, named. */
  machine: string;
  /** The pace held, read for the machine it was done on: "255.0 meters/min · 1:58/500m". Null when no pace is stored. */
  pace_text: string | null;
  effort: number | null;
}

/** The share card's line against the target. Never prints a miss. */
export function targetLine(ratio: number | null): string | null {
  if (ratio == null) return null;
  if (ratio >= 1.05) return `${Math.round((ratio - 1) * 100)}% above target`;
  return ratio >= 0.95 ? "Held target" : null;
}

/** The session saved on this day, as the share card shows it. */
export interface SavedSession {
  id: string;
  position: number;
  day_type: string;
  modality: string | null;
  units: string | null;
  total_output: number;
  actual_pace: number | null;
  performance_ratio: number | null;
  /** Against the day's target, as the share card says it: "12% above target"
   *  from 5% over, "Held target" within 5% under, otherwise nothing (a miss
   *  is never printed). Null with no ratio saved. */
  target_line: string | null;
  /** True when its pace is above every other session the member has saved of
   *  this kind of day on this machine in this unit, or it is the only one. */
  is_pr: boolean;
}

export interface DayOpened {
  position: number;
  /** The day the member is on, as stored. Null when it is not on file. */
  current_day: number | null;
  /** Months of the program the member has, as stored. Null when it is not on file. */
  months_unlocked: number | null;
  program_length: number;
  month: number | null;
  /** True when the program has no day at this position. */
  not_found: boolean;
  /** True when the day's month is above the months the member has. A day whose
   *  month is known while the months the member has is not on file is locked:
   *  it is not opened on a number nobody stored. */
  locked: boolean;
  workout: { id: string; day_type: string; set_rest_seconds: number | null } | null;
  /** The name on file for this kind of day. Null when none is on file or the day is not shown. */
  day_type_name: string | null;
  /** The sequencer's line for a day it wrote. */
  reason: string | null;
  layout: DayLayout | null;
  next: { position: number; day_type: string | null } | null;
  time_trial_position: number | null;
  /** Rocket Races B only: the A day before it, and whether it has been raced. */
  rocket_a: { position: number; raced: boolean } | null;
  /** Whether a session is saved on this day in the member's current pass through the program. */
  done: boolean;
  /** The member's past sessions of this day's type, on any machine, newest first. */
  history: { count: number; rows: HistoryRow[]; more: number } | null;
  /** The newest session saved on this day in the current pass, for the share
   *  card. Null when none is saved, it has no total, or the day is a time trial. */
  saved: SavedSession | null;
}

const numOrNull = (v: unknown): number | null => { if (v == null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/** The share card's session for a position. The sessions arrive newest first. */
export function savedSession(sessions: SessionRead[], position: number, version: string, restartAt: string | null): SavedSession | null {
  const s = sessions.find((x) => x.sequence_position === position && isCurrentPassSession(x, version, restartAt));
  const total = numOrNull(s?.total_output);
  if (!s || total == null || !s.day_type || s.day_type === "time_trial") return null;
  const pace = numOrNull(s.actual_pace);
  // Against every other saved session of this kind of day on the same machine
  // and unit, in any program and any pass. A session with no pace, machine or
  // unit stored is not called a best.
  const others = pace != null && s.modality && s.units
    ? sessions.filter((x) => x.id !== s.id && x.day_type === s.day_type && x.modality === s.modality && x.units === s.units).map((x) => numOrNull(x.actual_pace)).filter((n): n is number => n != null)
    : null;
  return {
    id: String(s.id ?? ""),
    position,
    day_type: s.day_type,
    modality: s.modality ?? null,
    units: s.units ?? null,
    total_output: total,
    actual_pace: pace,
    performance_ratio: numOrNull(s.performance_ratio),
    target_line: targetLine(numOrNull(s.performance_ratio)),
    is_pr: others != null && pace != null && others.every((o) => pace > o),
  };
}

export interface SessionRead { total_output?: number | string | null; performance_ratio?: number | string | null; id?: string; date?: string; created_at?: string | null; program_version?: string | null; sequence_position?: number | null; day_type?: string | null; modality?: string | null; units?: string | null; actual_pace?: number | string | null; perceived_exertion?: number | null }

export function dayOpened(input: { position: number; profile: Record<string, unknown> | null; place: EngineDayPlace; day: OpenEngineDay | null }): DayOpened {
  const { position, profile, place, day } = input;
  const stored = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;
  const monthsUnlocked = stored(profile?.engine_months_unlocked);
  const locked = place.month != null && (monthsUnlocked == null || place.month > monthsUnlocked);
  const shown = !locked && day != null;
  const sessions = (day?.sessions ?? []) as unknown as SessionRead[];
  const restartAt = day ? restartAtFor(profile?.engine_restarts, day.version) : null;
  const ofType = shown ? sessions.filter((s) => s.day_type === day.workout.day_type) : [];
  return {
    position,
    current_day: stored(profile?.engine_current_day),
    months_unlocked: monthsUnlocked,
    program_length: place.programLength,
    month: place.month,
    not_found: !place.inProgram || day == null,
    locked,
    workout: shown ? { id: day.workout.id, day_type: day.workout.day_type, set_rest_seconds: day.workout.set_rest_seconds ?? null } : null,
    day_type_name: shown ? place.typeNames[day.workout.day_type] ?? null : null,
    reason: shown ? place.reason : null,
    layout: shown ? dayLayout(day.workout) : null,
    next: place.next,
    time_trial_position: place.timeTrialPosition,
    rocket_a: shown && day.rocketA ? { position: day.rocketA.position, raced: day.rocketA.pace != null } : null,
    done: day != null && sessions.some((s) => s.sequence_position === position && isCurrentPassSession(s, day.version, restartAt)),
    history: shown ? {
      count: ofType.length,
      rows: ofType.slice(0, HISTORY_SHOWN).map((s) => {
        const pace = s.actual_pace != null ? Number(s.actual_pace) : null;
        return {
          id: String(s.id ?? ""),
          date: String(s.date ?? ""),
          machine: s.modality ? engineMachineLabel(s.modality) : "—",
          // Read for the machine the session was done on. The page read it for
          // the machine picked today, so a row from the rower could show a bike's RPM.
          pace_text: pace != null && Number.isFinite(pace) && s.units ? paceDisplay(pace, s.units, s.modality) : null,
          effort: typeof s.perceived_exertion === "number" ? s.perceived_exertion : null,
        };
      }),
      more: ofType.length > HISTORY_SHOWN ? ofType.length - HISTORY_SHOWN : 0,
    } : null,
    saved: shown ? savedSession(sessions, position, day.version, restartAt) : null,
  };
}

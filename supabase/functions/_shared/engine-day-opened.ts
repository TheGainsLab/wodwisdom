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
import type { EngineDayPlace } from "./member-record.ts";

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
  /** The sequencer's line for a day it wrote. */
  reason: string | null;
  layout: DayLayout | null;
  next: { position: number; day_type: string | null } | null;
  time_trial_position: number | null;
  /** Rocket Races B only: the A day before it, and whether it has been raced. */
  rocket_a: { position: number; raced: boolean } | null;
}

export function dayOpened(input: { position: number; profile: Record<string, unknown> | null; place: EngineDayPlace; day: OpenEngineDay | null }): DayOpened {
  const { position, profile, place, day } = input;
  const stored = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;
  const monthsUnlocked = stored(profile?.engine_months_unlocked);
  const locked = place.month != null && (monthsUnlocked == null || place.month > monthsUnlocked);
  const shown = !locked && day != null;
  return {
    position,
    current_day: stored(profile?.engine_current_day),
    months_unlocked: monthsUnlocked,
    program_length: place.programLength,
    month: place.month,
    not_found: !place.inProgram || day == null,
    locked,
    workout: shown ? { id: day.workout.id, day_type: day.workout.day_type, set_rest_seconds: day.workout.set_rest_seconds ?? null } : null,
    reason: shown ? place.reason : null,
    layout: shown ? dayLayout(day.workout) : null,
    next: place.next,
    time_trial_position: place.timeTrialPosition,
    rocket_a: shown && day.rocketA ? { position: day.rocketA.position, raced: day.rocketA.pace != null } : null,
  };
}

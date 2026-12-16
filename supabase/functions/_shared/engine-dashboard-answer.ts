/**
 * engine-dashboard-answer — the Engine dashboard, finished (stage 3d,
 * 2026-12-16). The tiles, the ticks, each day's status, each month's percent
 * and state, which months are listed and whether Start is locked are all
 * worked out here, on the server. The page draws what it is given.
 *
 * Pure: rows in, answer out. No I/O.
 */
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { sinceRestart } from "./engine-restart.ts";
import { workMinutes } from "./engine-session.ts";
import { describeWorkout } from "./engine-structure.ts";

export type DayStatus = "completed" | "current" | "available" | "locked";

/** One position of the member's program, with the day served at it. */
export interface DashboardSlot {
  position: number;
  month: number | null;
  week: number | null;
  /** The catalog day number mapped to the position. */
  day_number: number;
  /** The day served: the sequencer's day when one is in force, else the catalog day. */
  day: CatalogEngineDay & { day_type: string };
}

export interface DashboardSession { program_version?: string | null; sequence_position?: number | null; created_at?: string | null }

export interface DashboardDay { position: number; day_type: string; minutes: string; structure: string; status: DayStatus }
export interface DashboardMonth {
  month: number;
  /** "40% · week 2 of 4", "75% logged", "0%". */
  line: string;
  /** Percent of the month's days logged, unrounded: the bar's length. */
  bar: number;
  current: boolean;
  complete: boolean;
  /** The opened month's header: "40% logged". */
  detail_line: string;
  days: DashboardDay[];
}
export interface DashboardAnswer {
  current_day: number;
  days_trained: number;
  /** Start is replaced by a lock notice when the current day's month is not unlocked. */
  start: { locked: false } | { locked: true; title: string; note: string };
  /** Unlocked months only, in order. */
  months: DashboardMonth[];
}

export interface DashboardInput {
  /** athlete_profiles.engine_program_version, as stored. */
  version: string;
  currentDay: number | null;
  monthsUnlocked: number | null;
  /** When the member last restarted this program, or null. */
  restartAt: string | null;
  /** The program's positions in order, each with its day. */
  slots: DashboardSlot[];
  /** Every completed session of the member, any program. */
  sessions: DashboardSession[];
}

export function dayStatus(position: number, currentDay: number, done: Set<number>, month: number, monthsUnlocked: number): DayStatus {
  // The month lock wins: a locked month's days are never playable, even when
  // the current-day pointer has moved into it.
  if (month > monthsUnlocked) return "locked";
  if (done.has(position)) return "completed";
  if (position === currentDay) return "current";
  return "available";
}

export function dashboardAnswer(input: DashboardInput): DashboardAnswer {
  const currentDay = input.currentDay ?? 1;
  const monthsUnlocked = input.monthsUnlocked ?? 1;

  // A day is ticked when a session was logged at its position on this
  // program since its last restart, and only then.
  const onProgram = sinceRestart(input.sessions.filter((s) => s.program_version === input.version), input.restartAt);
  const done = new Set(onProgram.map((s) => s.sequence_position).filter((n): n is number => n != null));

  const byMonth = new Map<number, DashboardSlot[]>();
  for (const slot of input.slots) {
    const m = slot.month ?? 1;
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m)!.push(slot);
  }

  const months: DashboardMonth[] = Array.from(byMonth.keys()).sort((a, b) => a - b).filter((m) => m <= monthsUnlocked).map((m) => {
    const slots = byMonth.get(m) ?? [];
    const logged = slots.filter((d) => done.has(d.position)).length;
    const pct = slots.length > 0 ? Math.round((logged / slots.length) * 100) : 0;
    const current = slots.some((d) => d.position === currentDay);
    const complete = logged === slots.length && slots.length > 0;
    // Every position is behind the pointer: the member has moved on.
    const past = slots.length > 0 && slots.every((d) => d.position < currentDay);
    const weeks = Array.from(new Set(slots.map((d) => d.week).filter((w): w is number => w != null))).sort((a, b) => a - b);
    const currentWeek = slots.find((d) => d.position === currentDay)?.week ?? null;
    const weekIndex = currentWeek != null ? weeks.indexOf(currentWeek) + 1 : 0;
    return {
      month: m,
      line: past && !complete ? `${pct}% logged` : current && weekIndex > 0 ? `${pct}% · week ${weekIndex} of ${weeks.length}` : `${pct}%`,
      bar: slots.length > 0 ? (logged / slots.length) * 100 : 0,
      current,
      complete,
      detail_line: `${pct}% logged`,
      days: slots.map((d) => ({
        position: d.position,
        day_type: d.day.day_type,
        minutes: `${workMinutes(d.day)} min`,
        structure: describeWorkout(d.day).compact,
        status: dayStatus(d.position, currentDay, done, m, monthsUnlocked),
      })),
    };
  });

  const currentMonth = input.slots.find((d) => d.position === currentDay)?.month ?? 1;
  return {
    current_day: currentDay,
    days_trained: input.sessions.length,
    start: currentMonth > monthsUnlocked
      ? {
        locked: true,
        title: `Day ${currentDay} is in Month ${currentMonth}`,
        note: `You have ${monthsUnlocked} ${monthsUnlocked === 1 ? "month" : "months"} unlocked. Month ${currentMonth} unlocks with your next monthly payment.`,
      }
      : { locked: false },
    months,
  };
}

/** The program's positions with the day served at each: the sequencer's day
 *  where one is in force, else the catalog day. A position whose catalog day
 *  is missing is left out. */
export function dashboardSlots(
  mapping: Array<{ program_sequence_order: number; engine_workout_day_number: number | null; week_number: number | null; month: number | null }>,
  catalog: Array<Record<string, unknown>>,
  overrides: Array<{ sequence_position?: unknown; engine_workout_id?: unknown }>,
  sequenced: Array<Record<string, unknown>>,
): DashboardSlot[] {
  const byDay = new Map(catalog.map((w) => [w.day_number as number, w]));
  const byId = new Map(sequenced.map((w) => [w.id as string, w]));
  const override = new Map(overrides.map((o) => [o.sequence_position as number, o.engine_workout_id as string]));
  const out: DashboardSlot[] = [];
  for (const m of mapping) {
    const base = m.engine_workout_day_number != null ? byDay.get(m.engine_workout_day_number) : undefined;
    if (!base) continue;
    const id = override.get(m.program_sequence_order);
    const day = (id ? byId.get(id) : undefined) ?? base;
    out.push({ position: m.program_sequence_order, month: m.month, week: m.week_number ?? null, day_number: base.day_number as number, day: day as unknown as DashboardSlot["day"] });
  }
  return out;
}

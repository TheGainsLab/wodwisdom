/**
 * The Training Log's calendar, worked out once (stage 4c-1).
 *
 * For each date: was training logged on it, was an outside activity added,
 * is something scheduled, and how many sessions were done. For each logged
 * session: its label, whether it can be edited and where, and the date each
 * of its blocks was done on.
 *
 * The Training Log page used to read the logs, blocks, sets, programs and
 * program days itself and work all of this out in the browser, from the
 * newest 200 logs. This reads everything the member has logged.
 *
 * Rules (owner):
 *  - A date is trained when a block with work in it was done on that date
 *    (day-trained-rule.ts), or an Engine session was completed on it.
 *  - An outside activity marks its date on its own, apart from trained
 *    (D13, 2026-12-16).
 *  - A session with nothing in it is not counted on any date (D20).
 *  - A session's label: "Done" when every counted block of its written day
 *    has work logged, else "In progress" (D15). With no written day to
 *    compare with (the day is no longer stored, or it has no written
 *    blocks) the label is "Logged": done or not cannot be known (D39,
 *    2026-12-17).
 *
 * Pure: no database.
 */

import { blockHasWork, TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";
import { countsTowardDay } from "./day-block-count.ts";

export interface CalendarLog {
  id: string;
  source_id: string | null;
  workout_date: string;
  status: string | null;
}

export interface CalendarBlock {
  id: string;
  log_id: string;
  block_type: string | null;
  sort_order: number;
  score: string | null;
  rx: boolean | null;
  rpe: number | null;
  performed_date: string | null;
  /** Sets logged in the block; a set marked not done is not counted. */
  sets_logged: number;
}

export interface CalendarDay {
  /** program_workouts id. */
  id: string;
  program_id: string;
  archived: boolean;
}

export interface CalendarWrittenBlock {
  program_workout_id: string;
  block_type: string | null;
  sort_order: number;
}

export interface CalendarScheduleRow {
  id: string;
  scheduled_date: string;
  /** A program day's row: is its program archived? Null for an Engine row. */
  archived: boolean | null;
}

export type SessionLabel = "Done" | "In progress" | "Logged";
/** Why a session cannot be edited: its program is archived, or it has no
 *  stored program day to be edited on. */
export type ViewOnly = "archived" | "no_day";

export interface CalendarSession {
  label: SessionLabel;
  /** Work was logged in it. */
  trained: boolean;
  view_only: ViewOnly | null;
  /** The program day the session is edited on; null when view only. */
  edit_day: string | null;
}

export interface CalendarDate {
  trained: boolean;
  outside: boolean;
  scheduled: boolean;
  /** Sessions done that date: logged sessions with work, and Engine sessions. */
  sessions: number;
  /** The logged sessions with a block on this date, each with those blocks,
   *  in the order the blocks were written. */
  logs: Array<{ log_id: string; block_ids: string[] }>;
  /** The schedule rows shown on this date. */
  schedule_ids: string[];
}

export interface CalendarAnswer {
  dates: Record<string, CalendarDate>;
  sessions: Record<string, CalendarSession>;
  /** Saved blocks with work in them. */
  worked_block_ids: string[];
  archived_program_ids: string[];
}

/** Pure: a written day's counted blocks, and whether each has work logged at
 *  its place. The one rule for "every counted block is logged". */
export function dayProgress(
  written: ReadonlyArray<{ block_type: string | null; sort_order: number }>,
  workedAt: ReadonlySet<number>,
): { total: number; logged: number; complete: boolean } {
  const counted = written.filter((b) => b.block_type != null && countsTowardDay(b.block_type));
  const logged = counted.filter((b) => workedAt.has(b.sort_order)).length;
  return { total: counted.length, logged, complete: counted.length > 0 && logged === counted.length };
}

export function calendarAnswer(input: {
  logs: readonly CalendarLog[];
  blocks: readonly CalendarBlock[];
  /** The member's stored program days that a log points at. */
  days: readonly CalendarDay[];
  /** The written blocks of those days. */
  written: readonly CalendarWrittenBlock[];
  archivedProgramIds: readonly string[];
  /** The date of each completed Engine session. */
  engineDates: readonly string[];
  /** The date of each outside activity. */
  activityDates: readonly string[];
  schedule: readonly CalendarScheduleRow[];
  /** The member's own date today, "YYYY-MM-DD". */
  today: string;
}): CalendarAnswer {
  const dates: Record<string, CalendarDate> = {};
  const at = (d: string): CalendarDate =>
    dates[d] ??= { trained: false, outside: false, scheduled: false, sessions: 0, logs: [], schedule_ids: [] };

  const dayById = new Map(input.days.map((d) => [d.id, d]));
  const writtenByDay = new Map<string, CalendarWrittenBlock[]>();
  for (const w of input.written) {
    const list = writtenByDay.get(w.program_workout_id) ?? [];
    list.push(w);
    writtenByDay.set(w.program_workout_id, list);
  }
  const blocksByLog = new Map<string, CalendarBlock[]>();
  for (const b of input.blocks) {
    const list = blocksByLog.get(b.log_id) ?? [];
    list.push(b);
    blocksByLog.set(b.log_id, list);
  }

  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const sessions: Record<string, CalendarSession> = {};
  const worked: string[] = [];

  for (const log of input.logs) {
    const blocks = (blocksByLog.get(log.id) ?? []).slice().sort((a, b) => a.sort_order - b.sort_order);
    const counts = statuses.includes(log.status ?? "");
    const workedAt = new Set<number>();
    const blocksOn = new Map<string, string[]>();
    const trainedOn = new Set<string>();
    for (const b of blocks) {
      const d = b.performed_date || log.workout_date;
      const ids = blocksOn.get(d) ?? [];
      ids.push(b.id);
      blocksOn.set(d, ids);
      if (counts && blockHasWork(b)) {
        workedAt.add(b.sort_order);
        worked.push(b.id);
        trainedOn.add(d);
      }
    }
    // A log with no saved blocks has nothing to show but itself, on its date.
    if (blocks.length === 0) blocksOn.set(log.workout_date, []);
    for (const [d, ids] of blocksOn) at(d).logs.push({ log_id: log.id, block_ids: ids });
    for (const d of trainedOn) {
      const cell = at(d);
      cell.trained = true;
      cell.sessions += 1;
    }

    const day = log.source_id ? dayById.get(log.source_id) : undefined;
    const progress = day ? dayProgress(writtenByDay.get(day.id) ?? [], workedAt) : null;
    const label: SessionLabel = !progress || progress.total === 0 ? "Logged" : progress.complete ? "Done" : "In progress";
    const view_only: ViewOnly | null = !day ? "no_day" : day.archived ? "archived" : null;
    sessions[log.id] = { label, trained: trainedOn.size > 0, view_only, edit_day: view_only ? null : (day as CalendarDay).id };
  }

  for (const d of input.engineDates) {
    const cell = at(d);
    cell.trained = true;
    cell.sessions += 1;
  }
  for (const d of input.activityDates) at(d).outside = true;
  for (const s of input.schedule) {
    // A day of an archived program is never upcoming; a past one stays as a
    // record of what was planned.
    if (s.archived && s.scheduled_date >= input.today) continue;
    const cell = at(s.scheduled_date);
    cell.scheduled = true;
    cell.schedule_ids.push(s.id);
  }

  return { dates, sessions, worked_block_ids: worked, archived_program_ids: [...input.archivedProgramIds] };
}

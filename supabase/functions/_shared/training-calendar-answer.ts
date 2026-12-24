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
import { writtenBlockCounts } from "./day-block-count.ts";
import { scheduledEngineDay } from "./scheduled-engine-day.ts";
import { LB_PER_KG } from "./units.ts";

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
  /** The format saved on the written block (scheme_format.format), when one was. */
  format?: string | null;
  /** The member had the coach hide it: not counted (day-block-count.ts). */
  hidden?: boolean | null;
}

export interface CalendarScheduleRow {
  id: string;
  scheduled_date: string;
  /** A program day's row: is its program archived? Null for an Engine row. */
  archived: boolean | null;
  /** A program day's row. */
  program?: { program_workout_id: string; program_id: string; week_num: number; day_num: number; program_name: string | null } | null;
  /** An Engine day's row, as saved, with its catalog day. */
  engine?: {
    engine_workout_id: string; day_type: string | null; day_number: number | null; program_type: string | null;
    engine_position: number | null; engine_program: string | null;
  } | null;
}

/** A logged set, for the one-line summary of a recent session. */
export interface CalendarEntry {
  block_id: string;
  movement: string;
  sets: number | null;
  reps: number | null;
  reps_completed: number | null;
  hold_seconds: number | null;
  weight: number | null;
  weight_unit: string | null;
  sort_order: number;
}

export interface CalendarEngineSession {
  id: string;
  date: string;
  modality: string | null;
  units: string | null;
  actual_pace: number | null;
  total_output: number | null;
}
export interface CalendarTimeTrial {
  date: string;
  modality: string | null;
  units: string | null;
  calculated_rpm: number | null;
  total_output: number | null;
}

/** A program day on the calendar, ready to show. */
export interface ScheduledProgramDay {
  id: string;
  scheduled_date: string;
  program_id: string;
  program_workout_id: string;
  week_num: number;
  day_num: number;
  /** The program's saved name; null when it has none. */
  program_name: string | null;
  archived: boolean;
}
/** An Engine day on the calendar, ready to show. */
export interface ScheduledEngineDay {
  id: string;
  scheduled_date: string;
  engine_workout_id: string;
  day_type: string | null;
  day_number: number | null;
  /** Which day of their program it is (schedule-text.ts scheduledEngineDay);
   *  null when that was not saved with it and cannot be known. */
  position: number | null;
}

/** One movement's line in a recent session: "225lbs x5", "3 sets x5", or ""
 *  when nothing was recorded for it beyond that it was logged. */
export interface SessionLine { movement: string; detail: string }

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
  /** The date's mark on the month grid, from the three facts above. */
  mark: "trained" | "scheduled" | "both" | null;
  /** A program day is on this date; an Engine day is on this date. One of
   *  each can be put on a date. */
  program_taken: boolean;
  engine_taken: boolean;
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
  /** The member's own date today. Training can be added from this date on;
   *  an outside activity up to and including it. */
  today: string;
  /** The Analytics section is theirs: they hold programming, or have logged a workout. */
  analytics_open: boolean;
  /** Dates with something scheduled, counted per month ("YYYY-MM"). */
  scheduled_in_month: Record<string, number>;
  /** The schedule rows shown, ready to show. */
  schedule: { program: ScheduledProgramDay[]; engine: ScheduledEngineDay[] };
  /** A completed Engine session's figures. A time trial keeps its figures on
   *  its own row: they are given here when exactly one trial was saved for
   *  that date and machine. */
  engine_sessions: Record<string, { output: number | null; pace: number | null; units: string | null }>;
  /** The sessions with work in them, newest first: the Recent workouts list. */
  recent_log_ids: string[];
  /** For a saved block: the metcon's format as it was saved on the written
   *  block (null when none was saved), and the one-line summary of its sets. */
  blocks: Record<string, { metcon_format: string | null; lines: SessionLine[] | null }>;
}

/** The label of a saved metcon format. A format with no label here, or no
 *  saved format, has none: the screen then says only "Metcon". */
const METCON_FORMAT_LABEL: Record<string, string> = {
  amrap: "AMRAP", emom: "EMOM", rft: "For Time", for_time: "For Time", intervals: "Intervals",
};
export function metconFormatLabel(format: string | null | undefined): string | null {
  return format ? METCON_FORMAT_LABEL[format] ?? null : null;
}

const inLbs = (w: number, unit: string | null) => (unit === "kg" ? w * LB_PER_KG : w);

/** One line per movement of a logged block, as Recent workouts shows it.
 *  Strength and accessory: the heaviest set of each movement, in the unit it
 *  was logged in (weightless accessory work keeps its reps). Skills: each
 *  entry's sets, reps and hold. Nothing is written where nothing was logged. */
export function sessionLines(blockType: string | null, entries: readonly CalendarEntry[]): SessionLine[] | null {
  const rows = entries.slice().sort((a, b) => a.sort_order - b.sort_order);
  if (blockType === "skills") {
    return rows.map((e) => {
      const reps = e.reps_completed ?? e.reps;
      const parts: string[] = [];
      if (e.sets != null) parts.push(`${e.sets} set${e.sets !== 1 ? "s" : ""}`);
      if (reps != null) parts.push(`x${reps}`);
      if (e.hold_seconds != null) parts.push(`${e.hold_seconds}s hold`);
      return { movement: e.movement, detail: parts.join(" ") };
    });
  }
  if (blockType !== "strength" && blockType !== "accessory") return null;
  const tops = new Map<string, { weight: number | null; reps: number | null; unit: string | null }>();
  for (const e of rows) {
    const cur = tops.get(e.movement);
    if (e.weight != null && e.weight > 0) {
      if (!cur || cur.weight == null || inLbs(e.weight, e.weight_unit) > inLbs(cur.weight, cur.unit)) tops.set(e.movement, { weight: e.weight, reps: e.reps, unit: e.weight_unit });
    } else if (!cur && blockType === "accessory") {
      tops.set(e.movement, { weight: null, reps: e.reps, unit: null });
    }
  }
  return [...tops.entries()].map(([movement, t]) => ({
    movement,
    detail: [t.weight != null ? `${t.weight}${t.unit ?? ""}` : "", t.reps != null ? `x${t.reps}` : ""].filter(Boolean).join(" "),
  }));
}

/** Pure: a written day's counted blocks, and whether each has work logged at
 *  its place. The one rule for "every counted block is logged". */
export function dayProgress(
  written: ReadonlyArray<{ block_type: string | null; sort_order: number; hidden?: boolean | null }>,
  workedAt: ReadonlySet<number>,
): { total: number; logged: number; complete: boolean } {
  const counted = written.filter(writtenBlockCounts);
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
  /** The completed Engine sessions and the time trials, for the session cards. */
  engineSessions?: readonly CalendarEngineSession[];
  timeTrials?: readonly CalendarTimeTrial[];
  /** The Engine program they are on and its days, for a scheduled Engine day's number. */
  engine?: { track: string | null; days: ReadonlyArray<{ program_sequence_order: number; engine_workout_day_number: number | null }> };
  /** The logged sets of the sessions Recent workouts can show. */
  entries?: readonly CalendarEntry[];
  /** They hold programming (or are an admin). */
  hasProgramming?: boolean;
}): CalendarAnswer {
  const dates: Record<string, CalendarDate> = {};
  const at = (d: string): CalendarDate =>
    dates[d] ??= { trained: false, outside: false, scheduled: false, mark: null, program_taken: false, engine_taken: false, sessions: 0, logs: [], schedule_ids: [] };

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
  const entriesByBlock = new Map<string, CalendarEntry[]>();
  for (const e of input.entries ?? []) {
    const list = entriesByBlock.get(e.block_id) ?? [];
    list.push(e);
    entriesByBlock.set(e.block_id, list);
  }
  const blockFacts: CalendarAnswer["blocks"] = {};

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
    // A metcon's format is the one saved on the written block at its place.
    const writtenAt = new Map((day ? writtenByDay.get(day.id) ?? [] : []).map((w) => [w.sort_order, w]));
    for (const b of blocks) {
      const lines = entriesByBlock.has(b.id) ? sessionLines(b.block_type, entriesByBlock.get(b.id)!) : null;
      const format = b.block_type === "metcon" ? writtenAt.get(b.sort_order)?.format ?? null : null;
      if (b.block_type === "metcon" || lines) blockFacts[b.id] = { metcon_format: metconFormatLabel(format), lines };
    }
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
  const schedule: CalendarAnswer["schedule"] = { program: [], engine: [] };
  for (const s of input.schedule) {
    // A day of an archived program is never upcoming; a past one stays as a
    // record of what was planned.
    if (s.archived && s.scheduled_date >= input.today) continue;
    const cell = at(s.scheduled_date);
    cell.scheduled = true;
    cell.schedule_ids.push(s.id);
    if (s.program) {
      cell.program_taken = true;
      schedule.program.push({ id: s.id, scheduled_date: s.scheduled_date, ...s.program, archived: s.archived === true });
    }
    if (s.engine) {
      cell.engine_taken = true;
      const { position } = scheduledEngineDay(s.engine, s.engine, input.engine?.track ?? null, input.engine?.days ?? []);
      schedule.engine.push({ id: s.id, scheduled_date: s.scheduled_date, engine_workout_id: s.engine.engine_workout_id, day_type: s.engine.day_type, day_number: s.engine.day_number, position });
    }
  }

  const scheduled_in_month: Record<string, number> = {};
  for (const [d, cell] of Object.entries(dates)) {
    cell.mark = cell.trained ? (cell.scheduled ? "both" : "trained") : cell.scheduled ? "scheduled" : null;
    if (cell.scheduled) scheduled_in_month[d.slice(0, 7)] = (scheduled_in_month[d.slice(0, 7)] ?? 0) + 1;
  }

  // A time trial keeps its figures on its own row. They are joined to the
  // session of the same date and machine only when exactly one trial was
  // saved for that date and machine: with two, which one the session is
  // cannot be known.
  const trialsAt = new Map<string, CalendarTimeTrial[]>();
  for (const t of input.timeTrials ?? []) {
    if (!t.modality) continue;
    const key = `${t.date}__${t.modality}`;
    trialsAt.set(key, [...(trialsAt.get(key) ?? []), t]);
  }
  const engine_sessions: CalendarAnswer["engine_sessions"] = {};
  for (const e of input.engineSessions ?? []) {
    const found = e.modality ? trialsAt.get(`${e.date}__${e.modality}`) ?? [] : [];
    const tt = found.length === 1 ? found[0] : null;
    engine_sessions[e.id] = { output: e.total_output ?? tt?.total_output ?? null, pace: e.actual_pace ?? tt?.calculated_rpm ?? null, units: e.units ?? tt?.units ?? null };
  }

  const recent_log_ids = input.logs
    .filter((l) => sessions[l.id]?.trained)
    .slice()
    .sort((a, b) => b.workout_date.localeCompare(a.workout_date) || b.id.localeCompare(a.id))
    .map((l) => l.id);

  return {
    dates, sessions, worked_block_ids: worked, archived_program_ids: [...input.archivedProgramIds],
    today: input.today,
    analytics_open: input.hasProgramming === true || input.logs.length > 0,
    scheduled_in_month, schedule, engine_sessions, recent_log_ids, blocks: blockFacts,
  };
}

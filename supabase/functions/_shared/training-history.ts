/**
 * Formats recent workout logs into a compact text block for AI prompts.
 * Used by profile-analysis and chat to give the AI context about recent training.
 *
 * Outputs one line per block (not per workout) so the AI sees full session structure:
 *   Mon Feb 24 — Strength: Back Squat 5×3 at 275 lbs · RPE 8
 *   Mon Feb 24 — For Time: 4:48 Rx (Thruster, Pull Up)
 *   Mon Feb 24 — AMRAP 7: 6+3 (Burpee, Cal Row)
 */

import { MemberZoneError, validZone } from "./account-status.ts";
import { movementWork, setsOfBlock, setWasDone } from "./logged-block-summary.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { withoutArchivedDays } from "./program-archive.ts";
import { describeEngineDayPattern, describeEngineDayWork } from "./engine-day-text.ts";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { savedTargetsText } from "./engine-saved-targets.ts";
import { unitNumber } from "./engine-day-rows.ts";
import { pullRecentTraining, type RecentTrainingRows } from "./member-record.ts";

export interface WorkoutLogRow {
  id: string;
  workout_date: string;
  workout_text: string;
  workout_type: string;
}

export interface WorkoutLogBlockRow {
  id: string;
  log_id: string;
  block_type: string;
  block_label: string | null;
  block_text: string;
  score: string | null;
  rx: boolean;
  /** Block-level athlete-reported effort (1-10). */
  rpe: number | null;
  /** For-time metcon that hit the cap — score holds the cap time. */
  capped: boolean | null;
  capped_reps: number | null;
  /** The athlete's own free-text note typed at log time. */
  notes: string | null;
  sort_order: number;
  /** The date the block was done, when it differs from the log's date. */
  performed_date?: string | null;
}

export interface WorkoutLogEntryRow {
  log_id: string;
  movement: string;
  sets: number | null;
  reps: number | null;
  weight: number | null;
  weight_unit: string;
  rpe: number | null;
  scaling_note: string | null;
  sort_order?: number;
  block_id: string | null;
  block_label: string | null;
  set_number: number | null;
  // Skills-specific fields
  reps_completed: number | null;
  hold_seconds: number | null;
  distance: number | null;
  distance_unit: string | null;
  calories: number | null;
  quality: string | null;
  variation: string | null;
  faults_observed: string[] | null;
  /** false = the athlete explicitly skipped this set. */
  completed: boolean | null;
  /** 'skipped' = one set; 'block_skipped' = the athlete skipped the whole block. */
  skip_reason: string | null;
  /** The weight written for this set, when one was. */
  prescribed_weight?: number | null;
  /** The profile lift or skill this movement counts toward (counts-toward.ts). */
  counts_toward?: string | null;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatMovementName(canonical: string): string {
  return canonical.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatDate(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  const day = DAY_NAMES[d.getDay()];
  const month = d.toLocaleString("en-US", { month: "short" });
  const date = d.getDate();
  return `${day} ${month} ${date}`;
}

/**
 * The athlete's local calendar anchor. Chat context labels every session date
 * relative to THIS, because the server clock is UTC and an early-morning
 * athlete is often a different calendar day than the server (Sep '26: the
 * coach told a 4 AM athlete his last session was "yesterday (Friday)" on a
 * Tuesday). An unknown/invalid timezone falls back to UTC rather than
 * throwing.
 */
export interface LocalDateAnchor {
  /** YYYY-MM-DD in the athlete's timezone. */
  todayIso: string;
  yesterdayIso: string;
  /** e.g. "Wednesday, Sep 3, 2026" — for the context's anchor line. */
  todayLine: string;
}

export function localDateAnchor(tz: string): LocalDateAnchor {
  const iso = (d: Date, zone: string) => d.toLocaleDateString("en-CA", { timeZone: zone });
  const line = (d: Date, zone: string) =>
    d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric", timeZone: zone });
  const now = new Date();
  const dayBack = new Date(now.getTime() - 86400000);
  // The member's own zone and no other (D96): a zone that is missing or not a
  // real one throws, and the reader says the date could not be worked out.
  if (!validZone(tz)) {
    console.error("[training-history] the member's time zone is not saved or is not a real zone:", JSON.stringify(tz ?? null));
    throw new MemberZoneError();
  }
  return { todayIso: iso(now, tz), yesterdayIso: iso(dayBack, tz), todayLine: line(now, tz) };
}

/** " [TODAY]" / " [YESTERDAY]" marker for a YYYY-MM-DD session date, else "". */
export function relativeDayMarker(dateStr: string | null | undefined, anchor: LocalDateAnchor): string {
  if (!dateStr) return "";
  const day = dateStr.slice(0, 10);
  if (day === anchor.todayIso) return " [TODAY]";
  if (day === anchor.yesterdayIso) return " [YESTERDAY]";
  return "";
}

function getMetconTypeLabel(text: string): string {
  const t = text.toUpperCase();
  if (/AMRAP|AS MANY ROUNDS/.test(t)) return "AMRAP";
  if (/EMOM|E\d+MOM/.test(t)) return "EMOM";
  if (/FOR TIME/.test(t)) return "For Time";
  // The text names no format: none is given. It is not called "For Time" (D95).
  return "Metcon";
}

/** A block's or a log's own text, whole, on one line: nothing is cut (D94). */
function oneLine(text: string | null | undefined): string {
  return (text ?? "").replace(/\s*\n\s*/g, " ").trim();
}

/**
 * Format a single block into a summary string.
 */
function formatBlock(
  block: WorkoutLogBlockRow,
  blockEntries: WorkoutLogEntryRow[]
): string {
  const sorted = blockEntries.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

  // Whole-block skip (Rx-first logger): every entry carries
  // skip_reason 'block_skipped'. One clean fact beats a stack of empty
  // entries — the writer/Coach read "the athlete chose not to do this."
  if (
    sorted.length > 0 &&
    sorted.every((e) => e.skip_reason === "block_skipped")
  ) {
    const label = block.block_type.charAt(0).toUpperCase() + block.block_type.slice(1);
    const what = block.block_text ? ` (${oneLine(block.block_text)})` : "";
    return `${label}: SKIPPED by athlete${what}`;
  }

  // The movements of the block, in the order logged, each with its rows.
  const byMovement = new Map<string, WorkoutLogEntryRow[]>();
  for (const e of sorted) byMovement.set(e.movement, [...(byMovement.get(e.movement) ?? []), e]);
  /** One movement's work in the one summary's words (logged-block-summary.ts),
   *  then what was skipped and the faults they marked. */
  const movementText = (movement: string, rows: WorkoutLogEntryRow[]): string => {
    let p = formatMovementName(movement);
    const work = movementWork(rows, "");
    if (work) p += ` ${work}`;
    // Skipped sets are left out of the work but named: "planned 5, did 4"
    // is coaching signal, not noise.
    const skipped = rows.filter((r) => !setWasDone(r)).length;
    if (skipped > 0 && work) p += ` (skipped ${skipped} set${skipped === 1 ? "" : "s"})`;
    else if (skipped > 0) p += " (skipped)";
    const allFaults = new Set<string>();
    for (const r of rows) if (r.faults_observed) r.faults_observed.forEach((f) => allFaults.add(f));
    if (allFaults.size > 0) p += ` faults: ${[...allFaults].join(", ")}`;
    return p;
  };

  if (block.block_type === "strength") {
    const parts: string[] = [];
    for (const [movement, rows] of byMovement) parts.push(movementText(movement, rows));
    return `Strength: ${parts.join(", ") || oneLine(block.block_text)}`;
  }

  if (block.block_type === "metcon") {
    const typeLabel = getMetconTypeLabel(block.block_text);
    const parts: string[] = [];
    if (block.score) parts.push(block.capped ? `capped at ${block.score}${block.capped_reps != null ? ` (${block.capped_reps} reps in)` : ""}` : block.score);
    if (block.rx) parts.push("Rx");
    if (sorted.length > 0) {
      parts.push(
        "(" +
          sorted
            .map((e) => {
              let s = formatMovementName(e.movement);
              if (e.calories != null) s += ` ${e.calories} cal`;
              if (e.scaling_note) s += ` ${e.scaling_note}`;
              if (e.faults_observed && e.faults_observed.length > 0) s += ` faults: ${e.faults_observed.join(", ")}`;
              return s;
            })
            .join(", ") +
          ")"
      );
    }
    return `${typeLabel}: ${parts.length > 0 ? parts.join(" ") : oneLine(block.block_text)}`;
  }

  if (block.block_type === "warm-up" || block.block_type === "mobility" || block.block_type === "cool-down") {
    const label = block.block_type === "warm-up" ? "Warm-up" : block.block_type === "mobility" ? "Mobility" : "Cool-down";
    return `${label}: ${oneLine(block.block_text)}`;
  }

  if (block.block_type === "skills") {
    if (sorted.length > 0) {
      const parts: string[] = [];
      for (const [movement, rows] of byMovement) {
        let p = movementText(movement, rows);
        // What they said about how it went, as entered, each said once.
        const said = (pick: (r: WorkoutLogEntryRow) => string | null) => [...new Set(rows.map(pick).filter((v): v is string => !!v))];
        const variation = said((r) => r.variation);
        if (variation.length) p += ` (${variation.join(", ")})`;
        const quality = said((r) => r.quality);
        if (quality.length) p += ` Q:${quality.join(", ")}`;
        const scaling = said((r) => r.scaling_note);
        if (scaling.length) p += ` — ${scaling.join("; ")}`;
        parts.push(p);
      }
      return `Skills:\n${parts.join("\n")}`;
    }
    return `Skills:\n${oneLine(block.block_text)}`;
  }

  // accessory / other
  const label = block.block_type === "accessory" ? "Accessory" : "Other";
  if (sorted.length > 0) {
    const parts = [...byMovement].map(([movement, rows]) => movementText(movement, rows));
    return `${label}: ${parts.join(", ")}`;
  }
  return `${label}: ${oneLine(block.block_text)}`;
}

// ─── Engine session formatting ─────────────────────────────────────────

export interface EngineSessionRow {
  id: string;
  date: string;
  day_type: string;
  modality: string;
  units: string;
  target_pace: string | null;
  actual_pace: string | null;
  total_output: string | null;
  performance_ratio: string | null;
  average_heart_rate: number | null;
  peak_heart_rate: number | null;
  perceived_exertion: number | null;
  workout_data: {
    total_intervals: number;
    total_rest_time: number;
    total_work_time: number;
    avg_work_rest_ratio: number | null;
    intervals_completed: number;
  } | null;
  /** The part-by-part targets saved with the session; null on one saved before they were kept. */
  targets?: unknown;
  /** The stored workout this session was (member-record.ts
   *  engineWorkoutOfSession); null when the session points at none. */
  workout?: CatalogEngineDay | null;
}

function formatModality(modality: string): string {
  return modality
    .replace(/_/g, " ")
    .replace(/\bc2\b/gi, "C2")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDayType(dayType: string): string {
  return dayType
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatEngineSession(session: EngineSessionRow): string {
  const dateLabel = formatDate(session.date);
  const dayType = formatDayType(session.day_type);
  const modality = formatModality(session.modality);

  const parts: string[] = [];

  // How long the work was, then the work and rest as the session was given,
  // with the intensity it asked for. Both are read from the stored workout
  // and never worked out from the saved totals: those do not say how a mixed
  // day was split, and their length counted the rest in (2026-12-09).
  // Both are the day AS GIVEN, from the workout saved with the session
  // (D95); the line says so, so they are not read as what was done.
  const work = session.workout ? describeEngineDayWork(session.workout) : "";
  const given = session.workout ? describeEngineDayPattern(session.workout, { intensity: true }) : "";
  if (work || given) parts.push(`the day as given: ${[work, given].filter(Boolean).join(", ")}`);
  // No stored workout is on file for the session: said, so the result is not read as the whole of it (D115).
  if (!session.workout) parts.push("its work and rest as given are not on file");

  // Output
  if (session.total_output) {
    parts.push(`${session.total_output} ${session.units}`);
  }

  // Pace
  if (session.actual_pace) {
    const pace = parseFloat(session.actual_pace);
    if (!isNaN(pace)) {
      parts.push(`@${unitNumber(pace, session.units)} ${session.units}/min`);
    }
  }

  // Target comparison
  if (session.target_pace && session.performance_ratio) {
    const ratio = parseFloat(session.performance_ratio);
    const target = parseFloat(session.target_pace);
    if (!isNaN(ratio) && !isNaN(target)) {
      const pct = Math.round(ratio * 100);
      parts.push(`target ${unitNumber(target, session.units)}, ${pct}% of target`);
      // The targets as they were shown, part by part, when they differ: read from what was saved with the session (D111).
      const shown = savedTargetsText(session.targets, session.units);
      if (shown) parts.push(`targets as shown, ${session.units}/min: ${shown}`);
    }
  }

  // Heart rate
  if (session.average_heart_rate || session.peak_heart_rate) {
    const hrParts: string[] = [];
    if (session.average_heart_rate) hrParts.push(`avg ${session.average_heart_rate}`);
    if (session.peak_heart_rate) hrParts.push(`peak ${session.peak_heart_rate}`);
    parts.push(`HR ${hrParts.join("/")}`);
  }

  // RPE
  if (session.perceived_exertion) {
    parts.push(`RPE ${session.perceived_exertion}`);
  }

  return `${dateLabel} — Engine ${dayType}: ${modality} ${parts.join(", ")}`;
}

/** What fetchAndFormatRecentHistory is asked for. */
export interface RecentHistoryOptions { days?: number; maxLines?: number; hideArchivedPrograms?: boolean; fullNotes?: boolean; /** Logs given elsewhere in the same text, left out here. */ withoutLogIds?: string[] }

/**
 * Pure: the member's recent training as the coach reads it, from the rows
 * member-record.ts read (pullRecentTraining). Includes Engine conditioning
 * sessions alongside regular workout logs, with per-block detail.
 *
 * hideArchivedPrograms (2026-11-21): drop sessions of an ARCHIVED program.
 * Set by the AI Coach only — the training log, workout review and nutrition
 * analysis keep reading every session. Engine sessions are never affected.
 * fullNotes (2026-12-01): the athlete's note on a block is given whole, not
 * cut at 200 characters, and the heading states the days asked for. Set by
 * the member file; every other caller keeps the cut and the exact text it
 * always had, including a heading that says "last 14 days" whatever days it
 * asked for (nutrition-analysis asks for 7, generate-program for its own
 * number). That heading is wrong for them and is left for its own change.
 */
export function recentHistoryFromRows(rows: RecentTrainingRows, options?: RecentHistoryOptions): string {
  const days = options?.days ?? 14;
  const userTz = rows.timezone;
  const anchor = localDateAnchor(userTz);
  // The rows may have been read over a longer window than this reader asks for.
  const cutoffStr = new Date(Date.now() - days * 86400000).toLocaleDateString("en-CA", { timeZone: userTz });
  const inWindow = days < rows.days;

  // Every cut is said (D94): what is left out, and how much.
  let archivedLeftOut = 0;
  let logs: Array<WorkoutLogRow & { source_id?: string | null }> | null =
    inWindow ? rows.logs.filter((l) => l.workout_date >= cutoffStr) : rows.logs;
  const engineSessions = inWindow ? rows.engineSessions.filter((e) => e.date >= cutoffStr) : rows.engineSessions;
  if (options?.hideArchivedPrograms && logs && logs.length > 0) {
    const before = logs.length;
    logs = withoutArchivedDays(logs, new Set(rows.archivedDayIds));
    archivedLeftOut = before - logs.length;
  }
  if (options?.withoutLogIds?.length && logs) {
    const given = new Set(options.withoutLogIds);
    logs = logs.filter((l) => !given.has(l.id));
  }
  const blocks = rows.blocks;
  const entries = rows.entries;

  const hasLogs = logs && (logs as WorkoutLogRow[]).length > 0;
  const hasEngine = engineSessions && (engineSessions as EngineSessionRow[]).length > 0;

  if (!hasLogs && !hasEngine) {
    return archivedLeftOut > 0
      ? `(Nothing else is logged in the last ${days} days: ${archivedLeftOut} logged session${archivedLeftOut === 1 ? " of an archived program is" : "s of an archived program are"} left out.)`
      : "";
  }

  const maxLines = options?.maxLines ?? 30;

  // Format Engine sessions into date-keyed lines
  const engineLines: { date: string; line: string }[] = [];
  if (hasEngine) {
    for (const session of engineSessions as EngineSessionRow[]) {
      engineLines.push({ date: session.date, line: formatEngineSession(session) });
    }
  }

  // Format regular workout logs
  let workoutLines: { date: string; line: string }[] = [];
  if (hasLogs) {
    const logRows = logs as WorkoutLogRow[];
    const blocksByLog = new Map<string, WorkoutLogBlockRow[]>();
    for (const b of (blocks || []) as WorkoutLogBlockRow[]) {
      const list = blocksByLog.get(b.log_id) || [];
      list.push(b);
      blocksByLog.set(b.log_id, list);
    }

    const entriesByLog = new Map<string, WorkoutLogEntryRow[]>();
    for (const e of (entries || []) as WorkoutLogEntryRow[]) entriesByLog.set(e.log_id, [...(entriesByLog.get(e.log_id) ?? []), e]);

    for (const log of logRows) {
      const dateLabel = formatDate(log.workout_date);
      const logBlocks = (blocksByLog.get(log.id) || []).sort(
        (a, b) => a.sort_order - b.sort_order
      );

      if (logBlocks.length === 0) {
        workoutLines.push({
          date: log.workout_date,
          line: `${dateLabel} — ${oneLine(log.workout_text)}`,
        });
        continue;
      }

      for (const block of logBlocks) {
        // Which sets are this block's: the one rule (logged-block-summary.ts).
        const blockEntries = setsOfBlock(entriesByLog.get(log.id) ?? [], block);
        const summary = formatBlock(block, blockEntries);
        // Block RPE and the athlete's own note ride along — the effort signal
        // and their words about how it went are exactly what a coach asks for.
        const rpePart = block.rpe != null ? ` — RPE ${block.rpe}` : "";
        const notePart = block.notes?.trim()
          ? ` — athlete note: "${oneLine(block.notes)}"`
          : "";
        workoutLines.push({
          date: log.workout_date,
          line: `${dateLabel} — ${summary}${rpePart}${notePart}`,
        });
      }
    }
  }

  // Merge and sort by date descending. Each line carries a [TODAY]/[YESTERDAY]
  // marker computed in the ATHLETE'S timezone — the model must never do its
  // own date arithmetic (see localDateAnchor).
  const everyLine = [...workoutLines, ...engineLines].sort((a, b) => b.date.localeCompare(a.date));
  const allLines = everyLine
    .slice(0, maxLines)
    .map((l) => l.line + relativeDayMarker(l.date, anchor));
  if (everyLine.length > maxLines) {
    allLines.push(`(The newest ${maxLines} of ${everyLine.length} lines are shown. The ${everyLine.length - maxLines} older lines, from ${everyLine[everyLine.length - 1].date} to ${everyLine[maxLines].date}, are not shown.)`);
  }
  if (archivedLeftOut > 0) {
    allLines.push(`(${archivedLeftOut} logged session${archivedLeftOut === 1 ? " of an archived program is" : "s of an archived program are"} left out of this list.)`);
  }

  return (
    `RECENT TRAINING (last ${days} days — the athlete's local date today is ${anchor.todayLine}; ` +
    `sessions are marked [TODAY]/[YESTERDAY] relative to it; an Engine session is listed only when it was saved as completed):\n` +
    allLines.join("\n")
  );
}


/**
 * Fetches last N days of workout logs, blocks, and entries for a user and
 * formats them for AI context. The rows are read by member-record.ts; a read
 * that fails reads as nothing logged.
 */
export async function fetchAndFormatRecentHistory(
  supa: SupabaseClient,
  userId: string,
  options?: RecentHistoryOptions,
): Promise<string> {
  let rows: RecentTrainingRows;
  try {
    rows = await pullRecentTraining(supa, userId, options?.days ?? 14);
  } catch {
    return "";
  }
  return recentHistoryFromRows(rows, options);
}

/**
 * Formats recent workout logs into a compact text block for AI prompts.
 * Used by profile-analysis and chat to give the AI context about recent training.
 *
 * Outputs one line per block (not per workout) so the AI sees full session structure:
 *   Mon Feb 24 — Strength: Back Squat 5×3 @275lbs RPE 8
 *   Mon Feb 24 — For Time: 4:48 Rx (Thruster, Pull Up)
 *   Mon Feb 24 — AMRAP 7: 6+3 (Burpee, Cal Row)
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { withoutArchivedDays } from "./program-archive.ts";
import { describeEngineDayPattern, describeEngineDayWork } from "./engine-day-text.ts";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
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
  try {
    return { todayIso: iso(now, tz), yesterdayIso: iso(dayBack, tz), todayLine: line(now, tz) };
  } catch {
    return { todayIso: iso(now, "UTC"), yesterdayIso: iso(dayBack, "UTC"), todayLine: line(now, "UTC") };
  }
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
  return "For Time";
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
    const what = block.block_text ? ` (${block.block_text.slice(0, 60).replace(/\n/g, " ")})` : "";
    return `${label}: SKIPPED by athlete${what}`;
  }

  if (block.block_type === "strength") {
    // Group per-set entries by movement for compact summaries
    const byMovement = new Map<string, WorkoutLogEntryRow[]>();
    for (const e of sorted) {
      const list = byMovement.get(e.movement) || [];
      list.push(e);
      byMovement.set(e.movement, list);
    }

    const parts: string[] = [];
    let count = 0;
    for (const [movement, rows] of byMovement) {
      if (count >= 3) break;
      count++;
      let p = formatMovementName(movement);
      const isPerSet = rows.length > 1 && rows.every((r) => r.set_number != null);
      if (isPerSet) {
        // Skipped sets (completed:false) are excluded from the numbers but
        // named — "planned 5, did 4" is coaching signal, not noise.
        const done = rows.filter((r) => r.completed !== false);
        const skipped = rows.length - done.length;
        const totalSets = done.length;
        const reps = done[0]?.reps ?? null;
        const weights = done.map((r) => r.weight).filter((w) => w != null);
        const rpes = done.map((r) => r.rpe).filter((r) => r != null);
        if (reps != null) p += ` ${totalSets}×${reps}`;
        if (weights.length > 0) {
          const unit = done[0]?.weight_unit === "kg" ? "kg" : "lbs";
          const unique = [...new Set(weights)];
          p += unique.length === 1 ? ` @${unique[0]}${unit}` : ` @${Math.min(...weights)}-${Math.max(...weights)}${unit}`;
        }
        if (rpes.length > 0) {
          const min = Math.min(...rpes);
          const max = Math.max(...rpes);
          p += min === max ? ` RPE ${min}` : ` RPE ${min}-${max}`;
        }
        if (skipped > 0) p += ` (skipped ${skipped} set${skipped === 1 ? "" : "s"})`;
      } else {
        const e = rows[0];
        if (e.sets != null && e.reps != null) p += ` ${e.sets}×${e.reps}`;
        if (e.weight != null) p += ` @${e.weight}${e.weight_unit === "kg" ? "kg" : "lbs"}`;
        if (e.rpe != null) p += ` RPE ${e.rpe}`;
      }
      // Collect unique faults across all sets of this movement
      const allFaults = new Set<string>();
      for (const r of rows) {
        if (r.faults_observed) r.faults_observed.forEach((f) => allFaults.add(f));
      }
      if (allFaults.size > 0) p += ` faults: ${[...allFaults].join(", ")}`;
      parts.push(p);
    }
    return `Strength: ${parts.join(", ") || block.block_text.slice(0, 60).replace(/\n/g, " ")}`;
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
            .slice(0, 3)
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
    return `${typeLabel}: ${parts.length > 0 ? parts.join(" ") : block.block_text.slice(0, 60).replace(/\n/g, " ")}`;
  }

  if (block.block_type === "warm-up" || block.block_type === "mobility" || block.block_type === "cool-down") {
    const label = block.block_type === "warm-up" ? "Warm-up" : block.block_type === "mobility" ? "Mobility" : "Cool-down";
    return `${label}: ${block.block_text.slice(0, 60).replace(/\n/g, " ")}`;
  }

  if (block.block_type === "skills") {
    if (sorted.length > 0) {
      const capped = sorted.slice(0, 4);

      // If every entry shares the same sets count, show it once as a header line
      const setsValues = capped.map((e) => e.sets).filter((s) => s != null);
      const sharedSets =
        setsValues.length === capped.length &&
        new Set(setsValues).size === 1
          ? setsValues[0]
          : null;

      const parts: string[] = [];
      if (sharedSets != null) parts.push(`${sharedSets} sets`);

      for (const e of capped) {
        let p = formatMovementName(e.movement);
        if (e.variation) p += ` (${e.variation})`;
        // Only show per-task sets×reps when sets aren't shared
        if (sharedSets == null) {
          if (e.sets != null && e.reps != null && e.reps_completed != null) {
            p += ` ${e.sets}×${e.reps_completed}/${e.reps}`;
          } else if (e.sets != null && e.reps != null) {
            p += ` ${e.sets}×${e.reps}`;
          }
        } else {
          // Shared sets — still show reps
          if (e.reps != null && e.reps_completed != null) {
            p = `${e.reps_completed}/${e.reps} ${p}`;
          } else if (e.reps != null) {
            p = `${e.reps} ${p}`;
          }
        }
        if (e.hold_seconds != null) p += ` ${e.hold_seconds}s hold`;
        if (e.distance != null) p += ` ${e.distance}${e.distance_unit || "ft"}`;
        if (e.calories != null) p += ` ${e.calories} cal`;
        if (e.weight != null) p += ` @${e.weight}${e.weight_unit === "kg" ? "kg" : "lbs"}`;
        if (e.rpe != null) p += ` RPE ${e.rpe}`;
        if (e.quality) p += ` Q:${e.quality}`;
        if (e.scaling_note) p += ` — ${e.scaling_note}`;
        if (e.faults_observed && e.faults_observed.length > 0) {
          p += ` faults: ${e.faults_observed.join(", ")}`;
        }
        parts.push(p);
      }
      return `Skills:\n${parts.join("\n")}`;
    }
    return `Skills:\n${block.block_text.slice(0, 80)}`;
  }

  // accessory / other
  const label = block.block_type === "accessory" ? "Accessory" : "Other";
  if (sorted.length > 0) {
    const parts = sorted.slice(0, 3).map((e) => {
      let p = formatMovementName(e.movement);
      if (e.sets != null && e.reps != null) p += ` ${e.sets}×${e.reps}`;
      return p;
    });
    return `${label}: ${parts.join(", ")}`;
  }
  return `${label}: ${block.block_text.slice(0, 60).replace(/\n/g, " ")}`;
}

/**
 * Format workout logs with per-block detail.
 *
 * @param logs - Workout logs ordered by workout_date DESC
 * @param blocks - Block rows for those logs
 * @param entries - Entry rows for those logs
 * @param options.maxLines - Cap output length (default 30)
 */
export function formatRecentHistory(
  logs: WorkoutLogRow[],
  blocks: WorkoutLogBlockRow[],
  entries: WorkoutLogEntryRow[],
  options?: { maxLines?: number }
): string {
  if (logs.length === 0) return "";

  const blocksByLog = new Map<string, WorkoutLogBlockRow[]>();
  for (const b of blocks) {
    const list = blocksByLog.get(b.log_id) || [];
    list.push(b);
    blocksByLog.set(b.log_id, list);
  }

  const entriesByBlock = new Map<string, WorkoutLogEntryRow[]>();
  for (const e of entries) {
    // Prefer block_id FK; fall back to log_id + block_label for old data
    const key = e.block_id
      ? `id::${e.block_id}`
      : `${e.log_id}::${e.block_label ?? ""}`;
    const list = entriesByBlock.get(key) || [];
    list.push(e);
    entriesByBlock.set(key, list);
  }

  const lines: string[] = [];
  const maxLines = options?.maxLines ?? 30;

  for (const log of logs) {
    if (lines.length >= maxLines) break;

    const dateLabel = formatDate(log.workout_date);
    const logBlocks = (blocksByLog.get(log.id) || []).sort(
      (a, b) => a.sort_order - b.sort_order
    );

    if (logBlocks.length === 0) {
      // Fallback for logs without blocks
      const line = `${dateLabel} — ${log.workout_text.slice(0, 80).replace(/\n/g, " ")}`;
      lines.push(line);
      continue;
    }

    for (const block of logBlocks) {
      if (lines.length >= maxLines) break;
      // Match entries by block_id FK first, fall back to block_label for old data
      const byId = entriesByBlock.get(`id::${block.id}`) || [];
      const byLabel = entriesByBlock.get(`${log.id}::${block.block_label ?? ""}`) || [];
      const blockEntries = byId.length > 0 ? byId : byLabel;
      const summary = formatBlock(block, blockEntries);
      // Block-level effort — the one RPE signal per block post-redesign.
      const rpeSuffix = block.rpe != null ? ` — block RPE ${block.rpe}` : "";
      lines.push(`${dateLabel} — ${summary}${rpeSuffix}`);
    }
  }

  return "RECENT TRAINING (last 14 days):\n" + lines.join("\n");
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
  const work = session.workout ? describeEngineDayWork(session.workout) : "";
  if (work) parts.push(work);
  const given = session.workout ? describeEngineDayPattern(session.workout, { intensity: true }) : "";
  if (given) parts.push(given);

  // Output
  if (session.total_output) {
    parts.push(`${session.total_output} ${session.units}`);
  }

  // Pace
  if (session.actual_pace) {
    const pace = parseFloat(session.actual_pace);
    if (!isNaN(pace)) {
      parts.push(`@${Math.round(pace * 10) / 10} ${session.units}/min`);
    }
  }

  // Target comparison
  if (session.target_pace && session.performance_ratio) {
    const ratio = parseFloat(session.performance_ratio);
    const target = parseFloat(session.target_pace);
    if (!isNaN(ratio) && !isNaN(target)) {
      const pct = Math.round(ratio * 100);
      parts.push(`target ${Math.round(target * 10) / 10}, ${pct}% of target`);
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
export interface RecentHistoryOptions { days?: number; maxLines?: number; hideArchivedPrograms?: boolean; fullNotes?: boolean; /** Program days whose logs are given elsewhere and are left out here. */ withoutDayIds?: string[]; /** Leave out Engine time trials: the member's text lists them in THEIR ENGINE. */ withoutEngineTimeTrials?: boolean }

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

  let logs: Array<WorkoutLogRow & { source_id?: string | null }> | null =
    inWindow ? rows.logs.filter((l) => l.workout_date >= cutoffStr) : rows.logs;
  const engineInWindow = inWindow ? rows.engineSessions.filter((e) => e.date >= cutoffStr) : rows.engineSessions;
  const engineSessions = options?.withoutEngineTimeTrials
    ? (engineInWindow as EngineSessionRow[]).filter((e) => e.day_type !== "time_trial")
    : engineInWindow;
  if (options?.hideArchivedPrograms && logs && logs.length > 0) {
    logs = withoutArchivedDays(logs, new Set(rows.archivedDayIds));
  }
  if (options?.withoutDayIds?.length && logs) {
    const given = new Set(options.withoutDayIds);
    logs = logs.filter((l) => !(l.source_id && given.has(l.source_id)));
  }
  const blocks = rows.blocks;
  const entries = rows.entries;

  const hasLogs = logs && (logs as WorkoutLogRow[]).length > 0;
  const hasEngine = engineSessions && (engineSessions as EngineSessionRow[]).length > 0;

  if (!hasLogs && !hasEngine) return "";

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

    const entriesByBlock = new Map<string, WorkoutLogEntryRow[]>();
    for (const e of (entries || []) as WorkoutLogEntryRow[]) {
      const key = e.block_id
        ? `id::${e.block_id}`
        : `${e.log_id}::${e.block_label ?? ""}`;
      const list = entriesByBlock.get(key) || [];
      list.push(e);
      entriesByBlock.set(key, list);
    }

    for (const log of logRows) {
      const dateLabel = formatDate(log.workout_date);
      const logBlocks = (blocksByLog.get(log.id) || []).sort(
        (a, b) => a.sort_order - b.sort_order
      );

      if (logBlocks.length === 0) {
        workoutLines.push({
          date: log.workout_date,
          line: `${dateLabel} — ${log.workout_text.slice(0, 80).replace(/\n/g, " ")}`,
        });
        continue;
      }

      for (const block of logBlocks) {
        const byId = entriesByBlock.get(`id::${block.id}`) || [];
        const byLabel = entriesByBlock.get(`${log.id}::${block.block_label ?? ""}`) || [];
        const blockEntries = byId.length > 0 ? byId : byLabel;
        const summary = formatBlock(block, blockEntries);
        // Block RPE and the athlete's own note ride along — the effort signal
        // and their words about how it went are exactly what a coach asks for.
        const rpePart = block.rpe != null ? ` — RPE ${block.rpe}` : "";
        const notePart = block.notes?.trim()
          ? ` — athlete note: "${options?.fullNotes ? block.notes.trim().replace(/\s*\n\s*/g, " ") : block.notes.trim().replace(/\s*\n\s*/g, " ").slice(0, 200)}"`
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
  const allLines = [...workoutLines, ...engineLines]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, maxLines)
    .map((l) => l.line + relativeDayMarker(l.date, anchor));

  return (
    `RECENT TRAINING (last ${options?.fullNotes ? days : 14} days — the athlete's local date today is ${anchor.todayLine}; ` +
    `sessions are marked [TODAY]/[YESTERDAY] relative to it):\n` +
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

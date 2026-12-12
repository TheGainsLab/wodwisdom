/**
 * day-trained — the ONE definition of "this program day was trained".
 *
 * Why (2026-11-23): the weekly job opened the next week when every day had
 * ANY workout log, in progress included, while the evidence the week fill
 * reads (program-evidence.ts) counted only COMPLETED logs. A day that opened
 * the next week could then read as "NOT DONE" in the very fill it opened, and
 * its lifts were not progressed from.
 *
 * The rule, used by every reader (weekly-programming-cron, program-evidence,
 * the member's text): a day counts as trained when it has a workout log, in
 * progress or completed, in which a set was logged or a metcon result was
 * given (founder, 2026-12-08).
 *
 * Until then a saved block was enough. A member who saved every block of a
 * day empty, with the note "Skipped due to travel", read as having trained
 * that day. A saved block is not training: a logged set is, and so is a
 * metcon result. A metcon block's movement lines are saved with the block
 * whether or not the piece was done, so for a metcon only its result counts.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pullTrainedRows } from "./member-record.ts";
import { blockHasWork, type SavedBlock, TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";

// The pure rule lives in day-trained-rule.ts so the app can import it too.
export { blockHasWork, type SavedBlock, TRAINED_LOG_STATUSES };

export interface DayLog {
  id: string;
  /** The program_workouts id the log belongs to. */
  source_id: string;
  workout_date: string | null;
  status: string | null;
}

/**
 * Pure: the log that makes each day trained, keyed by program_workouts id.
 * A log in which nothing was done does not count. When a day has more than
 * one qualifying log, a completed one is preferred to one still in progress.
 */
export function trainedDayLogs(logs: DayLog[], savedBlocks: SavedBlock[]): Map<string, DayLog> {
  const withBlocks = new Set(savedBlocks.filter(blockHasWork).map((b) => b.log_id));
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const out = new Map<string, DayLog>();
  for (const l of logs) {
    if (!l.source_id || !withBlocks.has(l.id)) continue;
    if (!statuses.includes(l.status ?? "")) continue;
    const have = out.get(l.source_id);
    if (!have || (have.status !== "completed" && l.status === "completed")) out.set(l.source_id, l);
  }
  return out;
}

/** The trained days among `workoutIds` for one athlete (see the rule above).
 *  The rows are read by member-record.ts; a read that fails reads as none. */
export async function loadTrainedDayLogs(
  supa: SupabaseClient,
  userId: string,
  workoutIds: string[],
): Promise<Map<string, DayLog>> {
  if (workoutIds.length === 0) return new Map();
  try {
    const rows = await pullTrainedRows(supa, userId, workoutIds);
    return trainedDayLogs(rows.logs, rows.savedBlocks);
  } catch {
    return new Map();
  }
}

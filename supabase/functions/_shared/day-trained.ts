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
import { type DayLog, trainedDayLogs } from "./day-trained-rule.ts";

// The pure rule lives in day-trained-rule.ts so the app can import it too.
export { blockHasWork, type DayLog, type SavedBlock, TRAINED_LOG_STATUSES, trainedDayLogs } from "./day-trained-rule.ts";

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

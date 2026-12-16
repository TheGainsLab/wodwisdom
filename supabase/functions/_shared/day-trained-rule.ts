/**
 * The pure part of the day-trained rule (see day-trained.ts), with no imports,
 * so the app can use the same definition as the server: the training log's
 * calendar and the Analytics counts read it too (founder, 2026-12-12:
 * analytics shows the days on which training occurred).
 *
 * A saved block is training when something was done in it: any block but a
 * metcon has a logged set. A metcon block's movement lines are saved with the
 * block whether or not the piece was done, so they do not count; a metcon
 * counts when the member gave a result, tapped Rx, or gave an effort number
 * (owner, 2026-12-16: an interval piece or an EMOM has no result to type, and
 * the tap is the member saying they did it). A note alone does not count.
 */

/** The log statuses that can make a day trained. */
export const TRAINED_LOG_STATUSES = ["in_progress", "completed"] as const;

/** One saved block of a log, as the rule needs it: its kind, its result and
 *  how many of its sets were logged (a set marked not done is not counted). */
export interface SavedBlock {
  log_id: string;
  block_type: string | null;
  score: string | null;
  sets_logged: number;
  /** A metcon's Rx tap and effort number, when the reader has them. */
  rx?: boolean | null;
  rpe?: number | null;
}

/** Pure: was anything done in this saved block? A metcon: it has a result,
 *  an Rx tap or an effort number. Any other block: it has a logged set. */
export function blockHasWork(b: Pick<SavedBlock, "block_type" | "score" | "sets_logged" | "rx" | "rpe">): boolean {
  if (b.block_type !== "metcon") return b.sets_logged > 0;
  return (b.score ?? "").trim() !== "" || b.rx === true || b.rpe != null;
}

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

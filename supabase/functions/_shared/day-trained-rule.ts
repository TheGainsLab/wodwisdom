/**
 * The pure part of the day-trained rule (see day-trained.ts), with no imports,
 * so the app can use the same definition as the server: the training log's
 * calendar and the Analytics counts read it too (founder, 2026-12-12:
 * analytics shows the days on which training occurred).
 *
 * A saved block is training when something was done in it: a metcon has a
 * result, any other block has a logged set. A metcon block's movement lines
 * are saved with the block whether or not the piece was done, so for a metcon
 * only its result counts.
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
}

/** Pure: was anything done in this saved block? A metcon: it has a result.
 *  Any other block: it has a logged set. */
export function blockHasWork(b: Pick<SavedBlock, "block_type" | "score" | "sets_logged">): boolean {
  return b.block_type === "metcon" ? (b.score ?? "").trim() !== "" : b.sets_logged > 0;
}

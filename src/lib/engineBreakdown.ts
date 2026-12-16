/**
 * The "Workout Details" rows of an Engine day: every part of the session with
 * its duration and its target, exactly as the athlete sees them.
 *
 * The SERVER builds the rows (supabase/functions/_shared/engine-day-rows.ts)
 * and the day page draws them as they arrive (founder, 2026-12-16: every
 * figure about a member is worked out once, on the server). The AI Coach is
 * given the same rows by the same function. This file holds only the shape of
 * a row and the lookup the live timer uses. Until then this file built the
 * rows in the browser from the page's own sums.
 */

export interface BreakdownRow {
  key: string;
  kind: 'work' | 'rest';
  /** Colouring only. */
  variant?: 'flux' | 'burst';
  /** As shown in the label column: WORK, FLUX, BASE, BURST, R1…, REST. */
  label: string;
  durationSeconds: number;
  /** The target for this part (total output, or the rate for watts); null
   *  when the screen shows `text` instead. */
  goal: number | null;
  /** What the screen shows when there is no target: "Max Effort", a
   *  percentage of baseline, or "—". Null on rest rows. */
  text: string | null;
  /** The target written out on one line, and as a number-over-detail pair
   *  for narrow screens. Null when there is no target. */
  goal_text: string | null;
  goal_main: string | null;
  goal_sub: string | null;
  /** Rows of one round share a group (the page wraps them together). */
  group?: number;
}

export interface BreakdownBlock {
  blockIdx: number;
  /** The pace badge beside "Block N" ("MAX", "85%", "80–90%"), or "". */
  pace: string;
  rows: BreakdownRow[];
}

/**
 * The row for the n-th work part of a block (0-based, counting work parts
 * only). The live timer uses it so the goal it shows during a part is the goal
 * Workout Details showed for that part.
 */
export function workRowAt(breakdown: BreakdownBlock[], blockIdx: number, nthWork: number): BreakdownRow | null {
  const block = breakdown.find((b) => b.blockIdx === blockIdx);
  return block?.rows.filter((r) => r.kind === 'work')[nthWork] ?? null;
}

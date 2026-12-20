/**
 * THEIR STRENGTH THIS MONTH, COUNTED: for each lift on the profile, how many
 * days of the latest written month have it in a strength block and the top
 * percentage of its max written for it.
 *
 * Owner, 2026-12-19 (D98): the planner was told to "step UP from that
 * month's top percentage and number of sessions" and found both by reading
 * the month's days and counting. They are counted here, from the saved rows,
 * and the planner reads the two numbers.
 *
 * Only what is saved is counted: a movement counts toward a lift by its saved
 * counts_toward, and a percentage is the saved target_pct_1rm of that lift
 * (a movement whose percentage is of another lift is not that lift's
 * percentage). Pure. "" when the month has no strength movement that counts
 * toward a lift.
 */
import { liftCountedToward } from "./counts-toward.ts";

export const STRENGTH_COUNTS_TITLE =
  "THEIR STRENGTH IN THAT MONTH, COUNTED BY THE APP (from the days as written: the days a lift is in a strength block, and the top percentage of its max written for it)";

interface DayLike { id: string; month_number?: number | null; status?: string | null }
interface BlockLike { id?: string; program_workout_id?: string; block_type: string | null }
interface MovementLike { block_id?: string; counts_toward?: string | null; target_pct_1rm?: number | null; load_lift?: string | null }

export function strengthCountsText(days: DayLike[], blocks: BlockLike[], movements: MovementLike[], month: number): string {
  const inMonth = new Set(days.filter((d) => (d.month_number ?? 1) === month && d.status !== "outline").map((d) => d.id));
  const dayOfBlock = new Map<string, string>();
  for (const b of blocks) {
    if (b.id && b.program_workout_id && b.block_type === "strength" && inMonth.has(b.program_workout_id)) dayOfBlock.set(b.id, b.program_workout_id);
  }
  const byLift = new Map<string, { days: Set<string>; top: number | null }>();
  for (const m of movements) {
    const day = m.block_id ? dayOfBlock.get(m.block_id) : undefined;
    const lift = liftCountedToward(m.counts_toward);
    if (!day || !lift) continue;
    const at = byLift.get(lift) ?? { days: new Set<string>(), top: null };
    at.days.add(day);
    const ofThisLift = m.load_lift == null || m.load_lift === lift;
    if (ofThisLift && typeof m.target_pct_1rm === "number" && m.target_pct_1rm > 0 && (at.top == null || m.target_pct_1rm > at.top)) at.top = m.target_pct_1rm;
    byLift.set(lift, at);
  }
  return [...byLift.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lift, v]) => `${lift.replace(/_/g, " ")}: ${v.days.size} ${v.days.size === 1 ? "day" : "days"}, top ${v.top != null ? `${v.top}% of max` : "percentage not saved"}`)
    .join("\n");
}

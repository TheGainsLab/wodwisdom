/**
 * Which block of the day a briefing's coaching belongs to, and which of its
 * coaching notes belong to each written movement. Worked out once, here.
 *
 * The day page used to do both in the browser: it attached coaching to the
 * first block of the same type (two strength blocks on a day both showed the
 * first one's coaching), and matched "common faults" to a movement by name.
 *
 * Rules:
 *  - A briefing written from 2026-12-20 carries, for each piece of coaching,
 *    the place (sort order) of the block whose text was reviewed.
 *  - One saved before that carries only the block's type. Its coaching
 *    belongs to a block when the day has exactly one block of that type;
 *    with two or more it cannot be known which was reviewed, and it is
 *    attached to none.
 *  - A movement's faults are those of the coaching note with the same name
 *    (letters and digits only, case ignored); failing that, of the first note
 *    whose name contains it or is contained in it, the rule the page used.
 *
 * Pure: no database.
 */

export interface PairingDayBlock { sort_order: number; block_type: string | null; movements: string[] }

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The faults that belong to one written movement, from a block's coaching notes. */
export function faultsOf(cues: ReadonlyArray<{ movement?: unknown; common_faults?: unknown }>, movement: string): string[] {
  const n = plain(movement);
  if (!n) return [];
  const named = cues.filter((c) => typeof c.movement === "string" && plain(c.movement) !== "");
  const hit = named.find((c) => plain(c.movement as string) === n)
    ?? named.find((c) => plain(c.movement as string).includes(n) || n.includes(plain(c.movement as string)));
  return Array.isArray(hit?.common_faults) ? (hit!.common_faults as unknown[]).filter((f): f is string => typeof f === "string") : [];
}

/** The review with each piece of coaching given its block's place and each
 *  written movement's faults. A review with no blocks is returned as it is. */
export function pairReviewWithDay<T extends { blocks?: unknown }>(review: T, day: readonly PairingDayBlock[]): T {
  if (!review || !Array.isArray(review.blocks)) return review;
  const blocks = (review.blocks as Array<Record<string, unknown>>).map((b) => {
    const ofType = day.filter((d) => d.block_type === b.block_type);
    const saved = typeof b.block_order === "number" ? b.block_order : null;
    const block_order = saved ?? (ofType.length === 1 ? ofType[0].sort_order : null);
    const at = block_order != null ? day.find((d) => d.sort_order === block_order) : undefined;
    const cues = Array.isArray(b.cues_and_faults) ? b.cues_and_faults as Array<{ movement?: unknown; common_faults?: unknown }> : [];
    const movement_faults: Record<string, string[]> = {};
    for (const m of at?.movements ?? []) movement_faults[m] = faultsOf(cues, m);
    return { ...b, block_order, movement_faults };
  });
  return { ...review, blocks };
}

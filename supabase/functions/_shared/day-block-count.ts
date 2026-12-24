/**
 * day-block-count.ts — which blocks count toward "this day is done". PURE
 * and import-free: the server (save-workout-block) and the app (the program
 * page's progress counts) use the same list.
 *
 * A day is marked complete when every COUNTED block has a saved log. A block
 * type that has no logger must therefore never be counted, or the day can
 * never complete. (2026-11-24) Active-recovery was counted and has no
 * logger: three real days were stuck "in progress" for good.
 *
 * tests/dayBlockCount.test.ts fails if a counted type has no logger.
 */

/** Block types that do NOT count toward a day being done. */
export const UNCOUNTED_BLOCK_TYPES = ["warm-up", "mobility", "cool-down", "active-recovery"] as const;

/** The same list as a PostgREST `not.in` value. */
export const UNCOUNTED_BLOCK_TYPES_FILTER = `(${UNCOUNTED_BLOCK_TYPES.map((t) => `"${t}"`).join(",")})`;

export const countsTowardDay = (blockType: string): boolean =>
  !(UNCOUNTED_BLOCK_TYPES as readonly string[]).includes(blockType);

/**
 * A WRITTEN block counts toward its day when its type counts and the member
 * has not had it hidden (owner, 2026-12-24). A hidden block is still written
 * and the coach still reads it; it is not shown to the member, so it must not
 * be counted or the day could never be done. Every count of a day's written
 * blocks goes through this.
 */
export const writtenBlockCounts = (b: { block_type: string | null; hidden?: boolean | null }): boolean =>
  b.block_type != null && countsTowardDay(b.block_type) && b.hidden !== true;

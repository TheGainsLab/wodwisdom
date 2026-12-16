/**
 * capped-progress.ts — how far a member got in a piece they did not finish
 * inside the time cap, as total reps (stage 4b-1). Pure.
 *
 * The member types it one of two ways: a plain total ("43"), or rounds and
 * reps ("4+7"). Rounds and reps can only be turned into a total when the
 * written piece has a round of a known size: every movement that counts reps
 * does the same number each round. A chipper or a ladder has no such round,
 * and "4+7" there is not read as some other number: it is null.
 *
 * The day page used to do this sum itself and send the total. It now sends
 * what was typed, and the save works the total out from the written block.
 */

/** Reps in one round of a written piece; null when it has no round of one
 *  size. Movements with no rep scheme (calories, distance) count no reps. */
export function roundSizeOf(movements: ReadonlyArray<{ rep_scheme?: unknown }>): number | null {
  let size = 0;
  for (const m of movements) {
    const scheme = Array.isArray(m.rep_scheme) ? m.rep_scheme as number[] : null;
    if (!scheme || scheme.length === 0) continue;
    if (!scheme.every((n) => n === scheme[0])) return null;
    size += scheme[0];
  }
  return size > 0 ? size : null;
}

/** What was typed, as total reps; null when it cannot be read. */
export function cappedRepsOf(typed: string | null | undefined, roundSize: number | null): number | null {
  const t = (typed ?? "").trim();
  if (!t) return null;
  const plus = t.match(/^(\d+)\s*\+\s*(\d+)$/);
  if (plus) return roundSize == null ? null : parseInt(plus[1], 10) * roundSize + parseInt(plus[2], 10);
  const total = t.match(/^(\d+)\s*(reps?)?$/i);
  return total ? parseInt(total[1], 10) : null;
}

/**
 * What a member logged for a block, as text: one line for the collapsed
 * "Logged" row, and the fuller lines shown when the block is opened.
 * Pure. The server writes the day page's progress card from here
 * (day-log-answer.ts); the program page's logged rows read it too.
 */

/** One saved set, as the lines need it. */
export interface SavedEntrySnapshot {
  movement: string;
  set_number: number | null;
  reps: number | null;
  hold_seconds: number | null;
  distance: number | null;
  /** 'ft' or 'm', as saved with the entry. */
  distance_unit?: string | null;
  weight: number | null;
  rpe: number | null;
  calories: number | null;
  faults_observed: string[] | null;
  completed: boolean | null;
  skip_reason: string | null;
}
/** One saved block with its sets. */
export interface SavedBlockSnapshot {
  rx: boolean;
  rpe: number | null;
  notes: string | null;
  score: string | null;
  capped: boolean;
  entries: SavedEntrySnapshot[];
}

type Units = 'lbs' | 'kg';

export function ordinal(n: number): string {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

// ── THE ONE SUMMARY OF LOGGED SETS (owner, 2026-12-19) ─────────────────────
// Every reader of a logged session gets a movement's work from here: the day
// page's card, the Coach's file, the week writer's evidence and the month in
// review. Sets that are the same, one after another, are said once
// ("3×5 at 245 lbs"); sets that differ are each said, in the order logged.
// Nothing is averaged, and no "top" or "first" set stands for the others.

/** A logged set, as any reader holds it. A row may stand for several sets
 *  (an older log saved "3 sets of 10" as one row with no set number). */
export interface LoggedSetLike {
  set_number?: number | null;
  sets?: number | null;
  reps?: number | null;
  reps_completed?: number | null;
  hold_seconds?: number | null;
  distance?: number | null;
  distance_unit?: string | null;
  calories?: number | null;
  weight?: number | null;
  weight_unit?: string | null;
  rpe?: number | null;
  completed?: boolean | null;
  skip_reason?: string | null;
}

/** Sets that are the same, one after another, with how many there were. */
export interface SetGroup {
  n: number;
  reps: number | null;
  hold_seconds: number | null;
  distance: number | null;
  distance_unit: string | null;
  calories: number | null;
  weight: number | null;
  /** The unit saved with the set; the member's where the set has none. */
  unit: string;
  rpe: number | null;
}

/**
 * The sets that belong to one logged block: those saved with the block's id;
 * a set saved with no block id (older logs) belongs to the block whose label
 * it carries. One rule, for every reader.
 */
export function setsOfBlock<T extends { block_id?: string | null; block_label?: string | null }>(
  sets: T[], block: { id: string; block_label?: string | null },
): T[] {
  return sets.filter((e) => e.block_id === block.id || (e.block_id == null && e.block_label === block.block_label));
}

/** Was the set done? One marked not done, or given a skip reason, was not. */
export function setWasDone(e: LoggedSetLike): boolean {
  return e.completed !== false && !e.skip_reason;
}

/**
 * The sets that were done, in the order logged, with identical neighbours
 * counted together. `units` is the member's unit, for a set saved without
 * one. With `rpe: false` the effort is left out of the comparison and of
 * the groups (for a reader that shows effort on its own).
 */
export function doneSetGroups(sets: readonly LoggedSetLike[], units: string, opts: { rpe?: boolean } = {}): SetGroup[] {
  const withRpe = opts.rpe !== false;
  const ordered = [...sets].filter(setWasDone).sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0));
  const out: SetGroup[] = [];
  for (const e of ordered) {
    const g: SetGroup = {
      // A row with a set number is one set; a row without one carries its own count.
      n: e.set_number != null ? 1 : (e.sets != null && e.sets > 0 ? e.sets : 1),
      reps: e.reps_completed ?? e.reps ?? null,
      hold_seconds: e.hold_seconds ?? null,
      distance: e.distance ?? null,
      distance_unit: e.distance != null ? e.distance_unit ?? null : null,
      calories: e.calories ?? null,
      weight: e.weight ?? null,
      unit: e.weight_unit || units,
      rpe: withRpe ? e.rpe ?? null : null,
    };
    const last = out[out.length - 1];
    const same = last && last.reps === g.reps && last.hold_seconds === g.hold_seconds && last.distance === g.distance &&
      last.distance_unit === g.distance_unit && last.calories === g.calories && last.weight === g.weight &&
      (g.weight == null || last.unit === g.unit) && last.rpe === g.rpe;
    if (same) last.n += g.n; else out.push(g);
  }
  return out;
}

/** What one set of a group was, without the count: "5 reps at 225 lbs · RPE 8". */
function oneSetText(g: SetGroup): string {
  const parts: string[] = [];
  if (g.reps != null) parts.push(`${g.reps} reps`);
  if (g.hold_seconds != null) parts.push(`${g.hold_seconds}s`);
  if (g.distance != null) parts.push(g.distance_unit ? `${g.distance} ${g.distance_unit}` : `${g.distance}`);
  if (g.calories != null) parts.push(`${g.calories} cal`);
  let text = parts.join(' · ');
  // A weight saved with no unit, for a reader that has no member unit to give, is the number alone.
  const weight = g.weight != null ? `${g.weight}${g.unit ? ` ${g.unit}` : ''}` : null;
  if (weight != null) text = text ? `${text} at ${weight}` : weight;
  if (g.rpe != null) text = text ? `${text} · RPE ${g.rpe}` : `RPE ${g.rpe}`;
  return text;
}

/**
 * One group in words. `counted` says the count even for a single set
 * ("1×5 at 255 lbs"), which reads right beside other groups; alone, a single
 * set reads "5 reps at 255 lbs".
 */
export function setGroupText(g: SetGroup, counted: boolean): string {
  const one = oneSetText(g);
  if (g.n === 1 && !counted) return one;
  // Reps alone (with or without a weight) read as sets×reps.
  if (g.reps != null && g.hold_seconds == null && g.distance == null && g.calories == null) {
    return `${g.n}×${g.reps}${one.slice(`${g.reps} reps`.length)}`;
  }
  if (!one) return `${g.n} set${g.n === 1 ? '' : 's'}`;
  return `${g.n} set${g.n === 1 ? '' : 's'} of ${one}`;
}

/**
 * The work logged for one movement: "5×5 at 225 lbs · RPE 7", or, where the
 * sets differ, each in turn: "3×5 at 245 lbs, 1×5 at 255 lbs, 1×3 at 265 lbs".
 * "" when no set was done or nothing was entered for the sets.
 */
export function movementWork(sets: readonly LoggedSetLike[], units: string, opts: { rpe?: boolean } = {}): string {
  const groups = doneSetGroups(sets, units, opts);
  return groups.map((g) => setGroupText(g, groups.length > 1)).filter(Boolean).join(', ');
}

function byMovement(snap: SavedBlockSnapshot): Array<[string, SavedEntrySnapshot[]]> {
  const map = new Map<string, SavedEntrySnapshot[]>();
  for (const e of snap.entries) {
    const list = map.get(e.movement) ?? [];
    list.push(e);
    map.set(e.movement, list);
  }
  return [...map.entries()].map(([name, list]) => [name, [...list].sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0))]);
}

/** "Score: 7:42 · Rx · RPE 8" — the block-level facts. */
export function loggedHead(snap: SavedBlockSnapshot): string {
  const head: string[] = [];
  if (snap.score) head.push(`Score: ${snap.score}${snap.capped ? ' (capped)' : ''}`);
  else if (snap.capped) head.push('Hit the cap');
  if (snap.rx) head.push('Rx');
  if (snap.rpe != null) head.push(`RPE ${snap.rpe}`);
  return head.join(' · ');
}

/** One line per movement, its work as the one summary says it. A set marked
 *  not done has its own line. */
export function loggedLines(snap: SavedBlockSnapshot, units: Units): string[] {
  const lines: string[] = [];
  for (const [name, sets] of byMovement(snap)) {
    for (const s of sets) {
      if (!setWasDone(s)) lines.push(`${name}: not done${s.skip_reason ? ` (${s.skip_reason})` : ''}`);
    }
    const done = sets.filter(setWasDone);
    if (done.length === 0) continue;
    const work = movementWork(done, units);
    lines.push(work ? `${name}: ${work}` : name);
  }
  return lines;
}

/** The line under a collapsed, logged block: "5×5 at 225 lbs · RPE 7",
 *  "7:42 · Rx · RPE 8", "3 movements · RPE 6". Empty when nothing can be said. */
export function loggedOneLine(snap: SavedBlockSnapshot, units: Units): string {
  const parts: string[] = [];
  if (snap.score) {
    parts.push(`${snap.score}${snap.capped ? ' (capped)' : ''}`);
    if (snap.rx) parts.push('Rx');
  } else if (snap.capped) {
    parts.push('Hit the cap');
  } else {
    const groups = byMovement(snap)
      .map(([, sets]) => sets.filter(setWasDone))
      .filter((sets) => sets.length > 0);
    if (groups.length === 1) {
      // Block RPE is shown once, at the end, not again from the sets.
      const work = movementWork(groups[0], units, { rpe: false });
      parts.push(work || `${groups[0].length} set${groups[0].length === 1 ? '' : 's'}`);
    } else if (groups.length > 1) {
      parts.push(`${groups.length} movements`);
    }
  }
  if (snap.rpe != null) parts.push(`RPE ${snap.rpe}`);
  return parts.join(' · ');
}

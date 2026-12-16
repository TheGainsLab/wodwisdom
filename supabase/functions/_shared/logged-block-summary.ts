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
  /** A metcon's place against its benchmarks, as worked out at save time. */
  percentile?: number | null;
  median_benchmark?: string | null;
  excellent_benchmark?: string | null;
}

type Units = 'lbs' | 'kg';

export function ordinal(n: number): string {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** One set in words, without the movement's name: "5 reps at 225 lbs". */
function setText(e: SavedEntrySnapshot, units: Units): string {
  const parts: string[] = [];
  if (e.reps != null) parts.push(`${e.reps} reps`);
  if (e.hold_seconds != null) parts.push(`${e.hold_seconds}s`);
  if (e.distance != null) parts.push(e.distance_unit ? `${e.distance} ${e.distance_unit}` : `${e.distance}`);
  if (e.calories != null) parts.push(`${e.calories} cal`);
  let text = parts.join(' · ');
  if (e.weight != null) text = text ? `${text} at ${e.weight} ${units}` : `${e.weight} ${units}`;
  if (e.rpe != null) text = text ? `${text} · RPE ${e.rpe}` : `RPE ${e.rpe}`;
  return text;
}

/** The sets of one movement as "5×5 at 225 lbs" when every set is the same. */
function sameSetsText(sets: SavedEntrySnapshot[], units: Units): string | null {
  if (sets.length < 2) return null;
  const first = setText(sets[0], units);
  if (!first || sets.some((s) => setText(s, units) !== first)) return null;
  const e = sets[0];
  // Reps alone (with or without a weight) read as sets×reps.
  if (e.reps != null && e.hold_seconds == null && e.distance == null && e.calories == null) {
    return `${sets.length}×${e.reps}${first.slice(`${e.reps} reps`.length)}`;
  }
  return `${sets.length} sets of ${first}`;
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

/** One line per movement; sets are listed one by one only when they differ. */
export function loggedLines(snap: SavedBlockSnapshot, units: Units): string[] {
  const lines: string[] = [];
  for (const [name, sets] of byMovement(snap)) {
    const done = sets.filter((s) => s.completed !== false);
    for (const s of sets) {
      if (s.completed === false) lines.push(`${name}: not done${s.skip_reason ? ` (${s.skip_reason})` : ''}`);
    }
    if (done.length === 0) continue;
    const same = sameSetsText(done, units);
    if (same) { lines.push(`${name}: ${same}`); continue; }
    for (const s of done) {
      const text = setText(s, units);
      const label = done.length > 1 && s.set_number != null ? `${name} · set ${s.set_number}` : name;
      lines.push(text ? `${label}: ${text}` : label);
    }
  }
  return lines;
}

/** "50th percentile · median 8:30 · excellent 6:15", or null with nothing to say. */
export function benchmarkLine(snap: SavedBlockSnapshot): string | null {
  const parts: string[] = [];
  if (snap.percentile != null) parts.push(`${ordinal(snap.percentile)} percentile`);
  if (snap.median_benchmark) parts.push(`median ${snap.median_benchmark}`);
  if (snap.excellent_benchmark) parts.push(`excellent ${snap.excellent_benchmark}`);
  return parts.length ? parts.join(' · ') : null;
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
      .map(([, sets]) => sets.filter((s) => s.completed !== false))
      .filter((sets) => sets.length > 0);
    if (groups.length === 1) {
      const sets = groups[0];
      // Block RPE is shown once, at the end — not twice from the set text.
      const plain = sets.map((s) => ({ ...s, rpe: null }));
      const same = sameSetsText(plain, units);
      const weights = sets.map((s) => s.weight).filter((w): w is number => w != null);
      if (same) parts.push(same);
      else if (sets.length === 1) { const t = setText(plain[0], units); if (t) parts.push(t); }
      else if (weights.length > 0) parts.push(`${sets.length} sets, top ${Math.max(...weights)} ${units}`);
      else parts.push(`${sets.length} sets`);
    } else if (groups.length > 1) {
      parts.push(`${groups.length} movements`);
    }
  }
  if (snap.rpe != null) parts.push(`RPE ${snap.rpe}`);
  return parts.join(' · ');
}

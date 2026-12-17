/**
 * log-form.ts — the logging form of a written block, and the sets a tap
 * saves. Pure.
 *
 * THE RULE (owner, 2026-12-16): the page shows and collects; it works nothing
 * out. Until this file the day page's logger
 *   - decided how many set rows each movement has,
 *   - copied the written sets, reps and weights in as what was done when the
 *     member tapped Rx,
 *   - on reopening a saved block, compared the saved sets with the plan to
 *     decide whether each movement had been Rx or Modify,
 *   - matched saved sets to written movements by the movement's name.
 * All four are here now. The read (day-log) and every save
 * (save-workout-block) return each block's form; the page draws it and sends
 * back what was tapped and typed.
 *
 * Decisions (owner, 2026-12-16):
 *   - The tap is stored with each saved set (workout_log_entries.claim), with
 *     the written movement it belongs to (program_movement_id).
 *   - A set saved before the tap was stored shows Rx or Modify by comparing
 *     it with the plan, as the page did.
 *   - Rx saves the written weight where one is written, and none where it is
 *     not (a row written as a percentage alone).
 *   - Rx on a row with no amount written saves the sets with no reps.
 *   - A metcon has one tap for the whole block; cardio has none.
 */

// ── What is written ─────────────────────────────────────────────────────────

/** One written movement, as the form needs it. */
export interface FormMovement {
  id: string;
  block_id: string;
  movement: string;
  sort_order: number;
  sets: number | null;
  reps: number | null;
  rep_scheme: number[] | null;
  weight: number | null;
  weight_unit: string | null;
  time_seconds: number | null;
  distance: number | null;
  distance_unit: string | null;
  calories: number | null;
}
export interface FormSchemeFormat {
  format?: string | null;
  minutes?: number | null;
  rounds?: number | null;
  stations?: number[][] | null;
}
/** One written block with its movements in page order. */
export interface FormBlock {
  id: string;
  sort_order: number;
  block_type: string | null;
  scheme_format: FormSchemeFormat | null;
  movements: FormMovement[];
}

// ── What is saved ───────────────────────────────────────────────────────────

/** One saved set, as read back from the log. */
export interface FormSavedEntry {
  movement: string;
  set_number: number | null;
  reps: number | null;
  hold_seconds: number | null;
  distance: number | null;
  weight: number | null;
  rpe: number | null;
  calories: number | null;
  faults_observed: string[] | null;
  completed: boolean | null;
  /** What was tapped, when the save stored it; null on older sets. */
  claim?: string | null;
  /** The written movement the set belongs to; null on older sets. */
  program_movement_id?: string | null;
}
export interface FormSavedBlock {
  rx: boolean;
  entries: readonly FormSavedEntry[];
}

// ── Set rows ────────────────────────────────────────────────────────────────

export type SetKind = "reps" | "seconds" | "distance";
const ROW_BLOCK_TYPES = ["strength", "skills", "accessory"];

/** Rounds implied by the block's typed scheme for the movement at `idx`,
 *  used only when the movement row carries no set structure of its own.
 *  A skills EMOM's "Ring Muscle Up — 3 reps" row is really N rounds of 3
 *  (minutes across stations); a rounds_ntf block's rows repeat every round.
 *  Null = the scheme implies nothing. */
export function schemeRoundsFor(sf: FormSchemeFormat | null | undefined, movementCount: number, idx: number): number | null {
  if (!sf) return null;
  if ((sf.format === "rounds_ntf" || sf.format === "rft" || sf.format === "intervals")
      && sf.rounds != null && sf.rounds > 1) {
    return sf.rounds;
  }
  if (sf.format === "emom" && sf.minutes != null && sf.minutes > 0) {
    const stations = sf.stations;
    if (stations && stations.length > 0) {
      let n = 0;
      for (let min = 0; min < sf.minutes; min++) {
        if ((stations[min % stations.length] ?? []).includes(idx)) n++;
      }
      return n > 1 ? n : null;
    }
    // No stations: a single-movement EMOM does that movement every minute.
    if (movementCount === 1) return sf.minutes > 1 ? sf.minutes : null;
  }
  return null;
}

/** The set rows of one written movement. A row is a set; what it counts
 *  depends on how the work is written:
 *   - rep-counted (rep_scheme / reps)     → reps, one row per set
 *   - time-based (time_seconds, no reps)  → seconds
 *   - distance-based                      → distance
 *   - sets only ("3 sets max pull-ups")   → reps, nothing written to copy */
export function plannedSets(
  m: Pick<FormMovement, "sets" | "reps" | "rep_scheme" | "time_seconds" | "distance" | "distance_unit">,
  schemeRounds?: number | null,
): { kind: SetKind; count: number; prefill: (number | null)[]; unitLabel: string } {
  const scheme = Array.isArray(m.rep_scheme) ? m.rep_scheme : null;
  // A ladder needs at least two rungs. A single-element scheme ([3]) is
  // uniform reps, not one set.
  if (scheme && scheme.length > 1) {
    return { kind: "reps", count: scheme.length, prefill: scheme, unitLabel: "reps" };
  }
  // The movement's own sets win; the block scheme's rounds only fill the gap.
  const count = m.sets ?? (schemeRounds != null && schemeRounds > 1 ? schemeRounds : 1);
  const uniformReps = m.reps ?? (scheme && scheme.length === 1 ? scheme[0] : null);
  if (uniformReps != null) {
    return { kind: "reps", count, prefill: Array.from({ length: count }, () => uniformReps), unitLabel: "reps" };
  }
  if (m.time_seconds != null) {
    return { kind: "seconds", count, prefill: Array.from({ length: count }, () => m.time_seconds), unitLabel: "sec" };
  }
  if (m.distance != null) {
    return { kind: "distance", count, prefill: Array.from({ length: count }, () => m.distance), unitLabel: m.distance_unit || "dist" };
  }
  return { kind: "reps", count, prefill: Array.from({ length: count }, () => null), unitLabel: "reps" };
}

const setsOf = (block: FormBlock, m: FormMovement) =>
  plannedSets(m, schemeRoundsFor(block.scheme_format, block.movements.length, block.movements.indexOf(m)));

// ── Saved sets to written movements ─────────────────────────────────────────

/** The saved sets of each written movement. A set stored with its written
 *  movement goes to that movement, whatever it is called now. A set stored
 *  before that (or whose written movement was since replaced by a coach
 *  edit) goes to the movement of the same name. */
export function savedByMovement(block: FormBlock, saved: FormSavedBlock | null | undefined): Map<string, FormSavedEntry[]> {
  const out = new Map<string, FormSavedEntry[]>();
  for (const m of block.movements) out.set(m.id, []);
  const ids = new Set(block.movements.map((m) => m.id));
  for (const e of saved?.entries ?? []) {
    if (e.program_movement_id && ids.has(e.program_movement_id)) {
      out.get(e.program_movement_id)!.push(e);
      continue;
    }
    // By name: every written movement of that name, as the page matched.
    for (const m of block.movements) if (m.movement === e.movement) out.get(m.id)!.push(e);
  }
  return out;
}

/** The written movements of a block that have a saved set: the ticks on the
 *  card's plan rows. */
export function loggedMovementIds(block: FormBlock, saved: FormSavedBlock | null | undefined): string[] {
  const by = savedByMovement(block, saved);
  return block.movements.filter((m) => (by.get(m.id) ?? []).length > 0).map((m) => m.id);
}

// ── The form the page draws ─────────────────────────────────────────────────

export type Claim = "rx" | "mod" | null;
export interface FormRow { weight: string; value: string; skipped: boolean }
export interface RowFormMovement {
  id: string;
  /** What a row's value counts, for the input's label. */
  unit_label: string;
  /** The movement's own unit, or the member's. */
  weight_unit: string;
  /** One per set, holding what was saved, or what is written where nothing
   *  was. */
  rows: FormRow[];
  /** The fault notes saved with this movement. */
  faults: string[];
}
/** One thing to tap: a movement, or a whole strength block (a complex is one
 *  bar cycle, claimed together). */
export interface RowFormTask {
  claim: Claim;
  rpe: number | null;
  movements: RowFormMovement[];
}
export interface MetconFormMovement {
  id: string;
  /** "cal", "reps", or the distance unit. */
  unit: string;
  /** A weight is written for it, so one can be typed. */
  has_weight: boolean;
  weight_unit: string;
  weight: string;
  value: string;
  faults: string[];
}
export type BlockForm =
  | { type: "rows"; show_weight: boolean; tasks: RowFormTask[] }
  | { type: "metcon"; claim: Claim; movements: MetconFormMovement[] };

const text = (v: number | null | undefined) => (v != null ? String(v) : "");
const faultsOf = (entries: readonly FormSavedEntry[]) => {
  const set = new Set<string>();
  for (const e of entries) for (const f of e.faults_observed ?? []) set.add(f);
  return [...set];
};

function rowForm(block: FormBlock, saved: FormSavedBlock | null, units: "lbs" | "kg"): BlockForm {
  const showWeight = block.block_type !== "skills";
  const by = savedByMovement(block, saved);
  const groups: FormMovement[][] = block.block_type === "strength" ? [block.movements] : block.movements.map((m) => [m]);
  const tasks: RowFormTask[] = groups.filter((g) => g.length > 0).map((group) => {
    let claimed = false;
    let anyDeviation = false;
    let taskRpe: number | null = null;
    const stored: string[] = [];
    const movements: RowFormMovement[] = group.map((m) => {
      const { kind, count, prefill, unitLabel } = setsOf(block, m);
      const savedSets = [...(by.get(m.id) ?? [])].sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0));
      const rows: FormRow[] = Array.from({ length: count }, (_, i) => ({ weight: text(m.weight), value: text(prefill[i]), skipped: false }));
      if (savedSets.length > 0) {
        claimed = true;
        for (let i = 0; i < count; i++) {
          const e = savedSets[i];
          if (!e) continue;
          if (e.claim === "rx" || e.claim === "mod") stored.push(e.claim);
          if (e.rpe != null && taskRpe == null) taskRpe = e.rpe;
          if (e.completed === false) { rows[i].skipped = true; anyDeviation = true; continue; }
          const actual = kind === "reps" ? e.reps : kind === "seconds" ? e.hold_seconds : e.distance;
          if (actual != null) rows[i].value = String(actual);
          if (showWeight && e.weight != null) rows[i].weight = String(e.weight);
          const matchesPlan = actual != null && prefill[i] != null && actual === prefill[i] &&
            (!showWeight || e.weight == null || m.weight == null || e.weight === m.weight);
          if (!matchesPlan) anyDeviation = true;
        }
      }
      return { id: m.id, unit_label: unitLabel, weight_unit: m.weight_unit || units, rows, faults: faultsOf(savedSets) };
    });
    // The stored tap is the answer. Without one (a set saved before the tap
    // was stored) it is read from the sets, as the page did.
    const claim: Claim = !claimed ? null
      : stored.length > 0 ? (stored.includes("mod") ? "mod" : "rx")
      : anyDeviation ? "mod" : "rx";
    return { claim, rpe: taskRpe, movements };
  });
  return { type: "rows", show_weight: showWeight, tasks };
}

function metconForm(block: FormBlock, saved: FormSavedBlock | null, units: "lbs" | "kg"): BlockForm {
  const by = savedByMovement(block, saved);
  const entries = saved?.entries ?? [];
  // The block's own Rx flag first. A save that stored the tap says Modify or
  // nothing; an older one with sets and no Rx reads as Modify, as before.
  const storesTaps = entries.some((e) => e.program_movement_id != null);
  const claim: Claim = !saved ? null
    : saved.rx ? "rx"
    : entries.some((e) => e.claim === "mod") ? "mod"
    : storesTaps ? null
    : entries.length ? "mod" : null;
  const movements: MetconFormMovement[] = block.movements.map((m) => {
    const isCal = m.calories != null && m.calories > 0;
    const savedSets = by.get(m.id) ?? [];
    const first = savedSets[0];
    return {
      id: m.id,
      unit: isCal ? "cal" : m.distance != null ? (m.distance_unit || "dist") : "reps",
      has_weight: m.weight != null,
      weight_unit: m.weight_unit || units,
      weight: first?.weight != null ? String(first.weight) : text(m.weight),
      value: first != null
        ? text(isCal ? first.calories : first.reps ?? first.distance)
        : isCal ? text(m.calories) : m.reps != null ? text(m.reps) : text(m.distance),
      faults: faultsOf(savedSets),
    };
  });
  return { type: "metcon", claim, movements };
}

/** The form of one written block: what its logger opens with. Null for a
 *  block that has no per-movement form (cardio, and blocks that are not
 *  logged). */
export function blockForm(block: FormBlock, saved: FormSavedBlock | null | undefined, units: "lbs" | "kg"): BlockForm | null {
  if (block.block_type === "metcon") return metconForm(block, saved ?? null, units);
  if (block.block_type != null && ROW_BLOCK_TYPES.includes(block.block_type)) return rowForm(block, saved ?? null, units);
  return null;
}

// ── What the page sends, and the sets it saves ──────────────────────────────

/** One movement as the page sends it: what was tapped and typed. */
export interface SentMovement {
  movement_id: string;
  /** Row blocks: the tap on this movement (or on its strength block). */
  claim?: string | null;
  rpe?: number | null;
  faults?: string[] | null;
  /** Row blocks, Modify: each set as typed. */
  rows?: Array<{ weight?: string | null; value?: string | null; skipped?: boolean | null }> | null;
  /** Metcon, Modify: the per-round numbers as typed. */
  weight?: string | null;
  value?: string | null;
}

/** One set to save, in the save's own entry shape. */
export interface BuiltEntry {
  movement: string;
  program_movement_id: string;
  claim: "rx" | "mod" | null;
  sets: number | null;
  set_number: number | null;
  reps: number | null;
  hold_seconds: number | null;
  distance: number | null;
  distance_unit: string | null;
  calories: number | null;
  weight: number | null;
  weight_unit: string;
  rpe: number | null;
  faults_observed: string[] | null;
  completed: boolean;
  skip_reason: string | null;
  prescribed_weight: number | null;
  prescribed_reps: number | null;
}

// A typed number, read as the page read it: the leading number, or nothing.
const numOrNull = (s: unknown): number | null => { const n = parseFloat(String(s ?? "").trim()); return Number.isFinite(n) ? n : null; };
const intOrNull = (s: unknown): number | null => { const n = parseInt(String(s ?? "").trim(), 10); return Number.isFinite(n) ? n : null; };
const cleanFaults = (f: unknown): string[] | null => {
  const list = Array.isArray(f) ? f.map((x) => String(x).trim()).filter(Boolean) : [];
  return list.length ? list : null;
};
const effort = (v: unknown): number | null => (typeof v === "number" && v >= 1 && v <= 10 ? v : null);
const blank = (m: FormMovement, units: "lbs" | "kg"): BuiltEntry => ({
  movement: m.movement, program_movement_id: m.id, claim: null, sets: null, set_number: null,
  reps: null, hold_seconds: null, distance: null, distance_unit: null, calories: null,
  weight: null, weight_unit: m.weight_unit || units, rpe: null, faults_observed: null,
  completed: true, skip_reason: null, prescribed_weight: null, prescribed_reps: null,
});

function rowEntries(block: FormBlock, sent: readonly SentMovement[], units: "lbs" | "kg"): BuiltEntry[] {
  const showWeight = block.block_type !== "skills";
  const byId = new Map(sent.map((s) => [s.movement_id, s]));
  const out: BuiltEntry[] = [];
  for (const m of block.movements) {
    const s = byId.get(m.id);
    const claim = s?.claim === "rx" ? "rx" : s?.claim === "mod" ? "mod" : null;
    // A movement that was not tapped is not logged.
    if (!s || !claim) continue;
    const { kind, count, prefill } = setsOf(block, m);
    const faults = cleanFaults(s.faults);
    const rpe = effort(s.rpe);
    for (let i = 0; i < count; i++) {
      const prescribed = { prescribed_weight: m.weight ?? null, prescribed_reps: kind === "reps" ? (prefill[i] ?? null) : null };
      const typed = s.rows?.[i] ?? null;
      if (claim === "mod" && typed?.skipped === true) {
        out.push({ ...blank(m, units), sets: 1, set_number: i + 1, completed: false, skip_reason: "skipped", rpe, claim, ...prescribed });
        continue;
      }
      // Rx: the written set is what was done. Modify: what was typed; a set
      // the page sent nothing for is the written one, as the form showed it.
      const weight = claim === "rx" || typed == null ? (m.weight ?? null) : numOrNull(typed.weight);
      const value = claim === "rx" || typed == null ? (prefill[i] ?? null)
        : kind === "distance" ? numOrNull(typed.value) : intOrNull(typed.value);
      out.push({
        ...blank(m, units),
        sets: 1,
        set_number: i + 1,
        reps: kind === "reps" ? value : null,
        hold_seconds: kind === "seconds" ? value : null,
        distance: kind === "distance" ? value : null,
        distance_unit: kind === "distance" ? (m.distance_unit ?? null) : null,
        weight: showWeight ? weight : null,
        rpe,
        claim,
        faults_observed: faults,
        ...prescribed,
      });
    }
  }
  return out;
}

function metconEntries(block: FormBlock, sent: readonly SentMovement[], claim: Claim, units: "lbs" | "kg"): BuiltEntry[] {
  const byId = new Map(sent.map((s) => [s.movement_id, s]));
  return block.movements.map((m) => {
    const s = byId.get(m.id);
    const isCal = m.calories != null && m.calories > 0;
    // Modify: the numbers typed for this movement. Otherwise the written ones.
    const edited = claim === "mod" && s != null;
    const value = edited ? numOrNull(s!.value) : null;
    return {
      ...blank(m, units),
      claim,
      // A typed distance is the distance only: it is not saved as reps too.
      reps: isCal ? null : (edited && m.distance == null ? intOrNull(s!.value) : (m.reps ?? null)),
      calories: isCal ? (edited ? value : (m.calories ?? null)) : null,
      weight: edited ? numOrNull(s!.weight) : (m.weight ?? null),
      distance: isCal ? null : (edited && m.distance != null ? value : (m.distance ?? null)),
      distance_unit: isCal ? null : (m.distance_unit ?? null),
      faults_observed: cleanFaults(s?.faults),
      prescribed_weight: m.weight ?? null,
      prescribed_reps: isCal ? null : (m.reps ?? null),
    };
  });
}

function cardioEntries(block: FormBlock, rpe: number | null, units: "lbs" | "kg"): BuiltEntry[] {
  return block.movements.map((m) => ({ ...blank(m, units), distance: m.distance ?? null, distance_unit: m.distance_unit ?? null, rpe: effort(rpe) }));
}

/** The sets a save stores for one written block, from what the page sent.
 *  `claim` and `rpe` are the block's own tap and effort (metcon, cardio); a
 *  row block's are on each sent movement. */
export function entriesFromTaps(input: {
  block: FormBlock;
  sent: readonly SentMovement[];
  claim?: string | null;
  rpe?: number | null;
  units: "lbs" | "kg";
}): BuiltEntry[] {
  const { block, sent, units } = input;
  if (block.block_type === "metcon") {
    return metconEntries(block, sent, input.claim === "rx" ? "rx" : input.claim === "mod" ? "mod" : null, units);
  }
  if (block.block_type === "cardio") return cardioEntries(block, input.rpe ?? null, units);
  if (block.block_type != null && ROW_BLOCK_TYPES.includes(block.block_type)) return rowEntries(block, sent, units);
  return [];
}

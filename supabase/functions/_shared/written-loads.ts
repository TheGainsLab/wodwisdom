/**
 * written-loads — every barbell weight in a written program is worked out
 * HERE, from the percentage the writer chose and the lift's max on the
 * member's profile.
 *
 * Owner, 2026-12-19 (D98): the program writers stop doing arithmetic. The AI
 * chooses the lift and the percentage; the server multiplies and writes the
 * weight. Until now the week writer, the metcon composer and the change
 * writer were each told to multiply the percentage by the member's max and
 * round down themselves, and to keep their working in the block's notes; code
 * only lowered a weight that came out above the max.
 *
 * The rounding is the one rule the member's loads already use
 * (lift-loads.ts barbellLoad: the nearest 5 lb or 2.5 kg), so a weight in the
 * program is the same number as the line of THEIR LOADS the Coach quotes.
 *
 * What the writer gives for a barbell movement:
 *   load_lift        the profile lift whose max the percentage is of (not
 *                    needed when the movement's own counts_toward is a lift)
 *   target_pct_1rm   the percentage
 * and never a weight. A fixed implement (on_barbell: false: a dumbbell, a
 * kettlebell, a ball, a vest, a sled, a machine) keeps the size the writer
 * picked: that is a choice of equipment, not a sum.
 *
 * Pure. Changes the movements it is given, in place.
 */
import { PROFILE_LIFT_KEYS } from "./counts-toward.ts";
import { liftKeyOf } from "./lift-key.ts";
import { barbellLoad } from "./lift-loads.ts";
import { EFFORT_NOTE } from "./writer-rules.ts";

const LIFTS: ReadonlySet<string> = new Set(PROFILE_LIFT_KEYS);
const words = (key: string) => key.replace(/_/g, " ");

export interface LoadMovement {
  movement: string;
  weight?: number | null;
  weight_unit?: string | null;
  on_barbell?: boolean | null;
  counts_toward?: string | null;
  load_lift?: string | null;
  target_pct_1rm?: number | null;
  scaling_note?: string | null;
}
export interface LoadBlock { block_type?: string | null; movements?: LoadMovement[] | null }

export interface LoadsWritten {
  /** Barbell weights written from a percentage. */
  written: number;
  /** One line per weight written or withheld, for the record. */
  log: string[];
  /** What the writer got wrong, worded for a send-back to it. */
  problems: string[];
}

/** The profile lift a movement's percentage is of: the one it names, else the lift it counts toward. */
export function loadLiftOf(m: LoadMovement): string | null {
  if (typeof m.load_lift === "string" && LIFTS.has(m.load_lift)) return m.load_lift;
  return liftKeyOf({ movement: m.movement, counts_toward: m.counts_toward, on_barbell: m.on_barbell }) ?? null;
}

/**
 * Write one block's barbell weights. `where` names the block in a problem
 * line ("Week 2 Day 3 strength").
 *
 * `asSaved` is for a CHANGE to a block that is already saved: it returns the
 * movement as it is saved now. A movement the change leaves alone (same
 * percentage, and no other weight written) keeps its saved weight exactly: it
 * is not worked out again, so a weight saved before 2026-12-20 with no
 * percentage, or under the old round-down, does not move by a plate.
 */
export function writeBlockLoads(
  block: LoadBlock,
  lifts: Record<string, number | null | undefined>,
  units: "lbs" | "kg",
  where: string,
  asSaved?: (m: LoadMovement) => LoadMovement | null | undefined,
): LoadsWritten {
  const out: LoadsWritten = { written: 0, log: [], problems: [] };
  for (const m of block.movements ?? []) {
    const saved = m.on_barbell === false ? null : asSaved?.(m);
    if (saved && typeof saved.weight === "number" && saved.weight > 0
      && (m.target_pct_1rm ?? null) === (saved.target_pct_1rm ?? null)
      && (m.weight == null || m.weight === saved.weight)) {
      m.weight = saved.weight;
      if (saved.weight_unit != null) m.weight_unit = saved.weight_unit;
      if (saved.load_lift != null) m.load_lift = saved.load_lift; else if (m.target_pct_1rm == null) delete m.load_lift;
      continue;
    }
    const pct = typeof m.target_pct_1rm === "number" && Number.isFinite(m.target_pct_1rm) && m.target_pct_1rm > 0 ? m.target_pct_1rm : null;
    const wrote = typeof m.weight === "number" && m.weight > 0 ? m.weight : null;
    const at = `${where} "${m.movement}"`;

    // A fixed implement: the size is the writer's choice. A percentage means nothing on it.
    if (m.on_barbell === false) {
      if (m.load_lift != null) delete m.load_lift;
      if (pct != null) delete m.target_pct_1rm;
      continue;
    }

    const lift = loadLiftOf(m);
    const max = lift != null && typeof lifts[lift] === "number" && (lifts[lift] as number) > 0 ? lifts[lift] as number : null;

    if (pct == null && wrote == null) {
      // A strength lift with a max on file and no percentage has no weight to work out.
      if (block.block_type === "strength" && lift != null && max != null) {
        out.problems.push(`${at}: no target_pct_1rm. Give the percentage of the ${words(lift)} max; the weight is worked out from it.`);
      }
      if (m.load_lift != null && lift == null) delete m.load_lift;
      continue;
    }

    if (lift == null) {
      // A weight that is not on a fixed implement and names no lift: the writer's own number.
      if (wrote != null) { delete m.weight; out.log.push(`${at}: the writer's own weight ${wrote} was not kept (no lift named)`); }
      out.problems.push(`${at}: ${wrote != null ? `you wrote the weight ${wrote} yourself` : "a percentage with no lift"}. For a barbell, give load_lift (the lift on their file) and target_pct_1rm and no weight; for a fixed implement, set on_barbell false and write its size.`);
      continue;
    }
    m.load_lift = lift;

    if (max == null) {
      // No max on file for the lift: no weight is written, and the member is told how to choose one.
      if (wrote != null) { delete m.weight; out.log.push(`${at}: the writer's own weight ${wrote} was not kept (no ${words(lift)} max on file)`); }
      if (!m.scaling_note || m.scaling_note.trim() === "") m.scaling_note = EFFORT_NOTE;
      continue;
    }

    if (pct == null) {
      delete m.weight;
      out.log.push(`${at}: the writer's own weight ${wrote} was not kept (no percentage given)`);
      out.problems.push(`${at}: you wrote the weight ${wrote} yourself. Give target_pct_1rm (the percentage of the ${words(lift)} max) and no weight.`);
      continue;
    }

    const weight = barbellLoad((max * pct) / 100, units);
    m.weight = weight;
    m.weight_unit = units;
    m.on_barbell = true;
    out.written++;
    out.log.push(`${at}: ${pct}% of ${words(lift)} ${max} ${units} = ${weight} ${units}`);
  }
  return out;
}

/** Write the barbell weights of every block of the weeks given. */
export function writeLoads(
  weeks: Array<{ week_num: number; days?: Array<{ day_num: number; blocks?: LoadBlock[] | null }> | null }>,
  lifts: Record<string, number | null | undefined>,
  units: "lbs" | "kg",
  leaveOut?: (dayNum: number, block: LoadBlock) => boolean,
): LoadsWritten {
  const out: LoadsWritten = { written: 0, log: [], problems: [] };
  for (const week of weeks ?? []) {
    for (const day of week.days ?? []) {
      for (const block of day.blocks ?? []) {
        if (leaveOut?.(day.day_num, block)) continue;
        const one = writeBlockLoads(block, lifts, units, `Week ${week.week_num} Day ${day.day_num} ${block.block_type ?? "block"}`);
        out.written += one.written;
        out.log.push(...one.log);
        out.problems.push(...one.problems);
      }
    }
  }
  return out;
}

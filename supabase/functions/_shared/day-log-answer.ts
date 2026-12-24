/**
 * day-log-answer.ts — where a program day stands, finished (stage 4b-1). Pure.
 *
 * THE RULE (owner, 2026-12-16):
 *   - A block is LOGGED when it was saved with work in it: a set done, or for
 *     a metcon a result, an Rx tap or an effort number (day-trained-rule.ts,
 *     the same reading that makes a day trained everywhere else). A block
 *     saved empty, or with a note alone, is the same as one never touched.
 *   - A day is TRAINED when at least one block is logged.
 *   - A day is COMPLETE when every block that counts toward it is logged.
 *   - Nothing is saved as "skipped": a member does not skip a block, it just
 *     does not get done.
 *   - A saved block belongs to the written block at the same place in the day
 *     (sort_order), never to a movement's name: renaming a movement later
 *     cannot un-log anything.
 *
 * The day page used to work this out in the browser, by a different reading
 * (every movement had to have a set saved under its exact name). It now shows
 * this answer, returned by the read (day-log) and by every save
 * (save-workout-block).
 */
import { writtenBlockCounts } from "./day-block-count.ts";
import { blockHasWork } from "./day-trained-rule.ts";
import { loggedOneLine, type SavedBlockSnapshot } from "./logged-block-summary.ts";
import { type BlockForm, blockForm, type FormMovement, type FormSchemeFormat, loggedMovementIds } from "./log-form.ts";

const LABEL: Record<string, string> = {
  skills: "Skills", strength: "Strength", accessory: "Accessory", metcon: "Metcon", cardio: "Cardio",
};

/** Pure: the one line that says a block is hidden and how to get it back. */
export function hiddenLine(names: readonly string[]): string {
  if (names.length === 0) return "";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return names.length === 1 ? `${list} block hidden. Ask the coach to show it.` : `${list} blocks hidden. Ask the coach to show them.`;
}

/** One written block of the day. */
export interface WrittenDayBlock {
  sort_order: number;
  block_type: string | null;
  /** The member had the coach hide it: not shown, not counted. */
  hidden?: boolean | null;
}

/** One saved block of the day's log, with its sets. */
export interface SavedDayBlock extends SavedBlockSnapshot {
  sort_order: number;
  block_type: string | null;
}

export interface DayLogAnswer {
  /** Blocks that count toward the day. */
  total: number;
  /** The logged blocks in page order, each with its one-line result. */
  logged: Array<{ sort_order: number; label: string; line: string }>;
  /** The blocks still to log, in page order. */
  left: Array<{ sort_order: number; label: string }>;
  trained: boolean;
  complete: boolean;
  /** "2 of 4 blocks logged." */
  count_line: string;
  /** "Still to log: Strength, Metcon." Empty when nothing is left. */
  left_line: string;
  /** "Skills block hidden. Ask the coach to show it." Empty when none is hidden. */
  hidden_line: string;
}

/** Was anything done in this saved block? */
export function savedBlockLogged(b: SavedDayBlock): boolean {
  return blockHasWork({
    block_type: b.block_type,
    score: b.score,
    sets_logged: b.entries.filter((e) => e.completed !== false).length,
    rx: b.rx,
    rpe: b.rpe,
  });
}

export function dayLogAnswer(input: {
  written: readonly WrittenDayBlock[];
  saved: readonly SavedDayBlock[];
  /** The member's unit, for the weights in the result lines. */
  units: "lbs" | "kg";
}): DayLogAnswer {
  const counted = input.written
    .filter(writtenBlockCounts)
    .sort((a, b) => a.sort_order - b.sort_order);
  const hiddenNames = input.written
    .filter((b) => b.hidden === true && b.block_type != null)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((b) => LABEL[b.block_type as string] ?? (b.block_type as string));
  const savedAt = new Map<number, SavedDayBlock>();
  for (const s of input.saved) savedAt.set(s.sort_order, s);

  const logged: DayLogAnswer["logged"] = [];
  const left: DayLogAnswer["left"] = [];
  for (const b of counted) {
    const label = LABEL[b.block_type as string] ?? (b.block_type as string);
    const s = savedAt.get(b.sort_order);
    if (s && savedBlockLogged(s)) {
      logged.push({ sort_order: b.sort_order, label, line: loggedOneLine(s, input.units) });
    } else {
      left.push({ sort_order: b.sort_order, label });
    }
  }
  return {
    total: counted.length,
    logged,
    left,
    trained: logged.length > 0,
    complete: counted.length > 0 && left.length === 0,
    count_line: `${logged.length} of ${counted.length} blocks logged.`,
    left_line: left.length ? `Still to log: ${left.map((b) => b.label).join(", ")}.` : "",
    hidden_line: hiddenLine(hiddenNames),
  };
}

/** A logged row block's Rx flag and effort, from its sets (the page used to
 *  decide both and send them). Rx: the member marked every logged movement
 *  as done exactly as written. Effort: the highest effort given to any
 *  movement; null when none was given. */
export function rowBlockRxAndEffort(entries: ReadonlyArray<{ claim?: string | null; rpe?: number | null }>): { rx: boolean; rpe: number | null } {
  const efforts = entries.map((e) => e.rpe).filter((v): v is number => typeof v === "number" && v >= 1 && v <= 10);
  return {
    rx: entries.length > 0 && entries.every((e) => e.claim === "rx"),
    rpe: efforts.length ? Math.max(...efforts) : null,
  };
}

/** One saved block as it is read from the database (member-record.ts). */
export interface DayLogBlockInput extends Omit<SavedBlockSnapshot, "rx" | "capped"> {
  sort_order: number;
  block_type: string | null;
  rx: boolean | null;
  capped: boolean | null;
}

/** What the day page is given, by the read and by every save: each saved
 *  block, the form each block's logger opens with, the written movements
 *  that have a saved set, and where the day stands. */
export interface DayLogState {
  /** Saved blocks keyed by their place in the day. */
  blocks: Record<number, SavedBlockSnapshot>;
  /** Each loggable written block's form, keyed by its place in the day
   *  (log-form.ts): its set rows, holding what was saved or what is written,
   *  and what was tapped. */
  forms: Record<number, BlockForm>;
  /** The written movements with a saved set, keyed by their block's place:
   *  the ticks on the card's rows. */
  ticks: Record<number, string[]>;
  day: DayLogAnswer;
}

/** A written block as the state is built from it. */
export interface DayLogWrittenBlock extends WrittenDayBlock {
  id?: string;
  scheme_format?: FormSchemeFormat | null;
}

export function dayLogState(input: {
  written: readonly DayLogWrittenBlock[];
  /** Every written movement of the day's blocks, in page order. */
  movements?: readonly FormMovement[];
  rows: readonly DayLogBlockInput[];
  units: "lbs" | "kg";
}): DayLogState {
  const saved: SavedDayBlock[] = input.rows.map((b) => ({
    sort_order: b.sort_order,
    block_type: b.block_type,
    rx: b.rx === true,
    rpe: b.rpe ?? null,
    notes: b.notes ?? null,
    score: b.score ?? null,
    capped: b.capped === true,
    entries: b.entries,
  }));
  const blocks: Record<number, SavedBlockSnapshot> = {};
  for (const { sort_order, block_type: _type, ...snapshot } of saved) blocks[sort_order] = snapshot;

  const forms: Record<number, BlockForm> = {};
  const ticks: Record<number, string[]> = {};
  for (const w of input.written) {
    if (!w.id) continue;
    const block = {
      id: w.id, sort_order: w.sort_order, block_type: w.block_type, scheme_format: w.scheme_format ?? null,
      movements: (input.movements ?? []).filter((m) => m.block_id === w.id),
    };
    // A saved block belongs to the written block at the same place.
    const mine = input.rows.find((b) => b.sort_order === w.sort_order) ?? null;
    const savedBlock = mine ? { rx: mine.rx === true, entries: mine.entries } : null;
    const form = blockForm(block, savedBlock, input.units);
    if (form) forms[w.sort_order] = form;
    const ids = loggedMovementIds(block, savedBlock);
    if (ids.length) ticks[w.sort_order] = ids;
  }
  return { blocks, forms, ticks, day: dayLogAnswer({ written: input.written, saved, units: input.units }) };
}

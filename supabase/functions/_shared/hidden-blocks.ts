/**
 * hidden-blocks.ts — the coach hides and shows blocks (owner, 2026-12-24).
 *
 * The owner's rules:
 *   - A member can have ANY block hidden, strength and metcon included.
 *   - The coach always sees hidden blocks.
 *   - No block is ever deleted. The writer still writes every block.
 *   - Blocks are hidden and shown ONLY by asking the AI coach. No page has a
 *     button for it.
 *   - A block with logged work cannot be hidden: no training record leaves
 *     the member's view.
 *
 * What "hidden" does is in day-block-count.ts (not counted) and on the
 * member's pages (not shown). This file is the coach's tool and the pure
 * working behind it. The chat function makes the writes.
 */
import { BLOCK_TYPES } from "./v2-output-schema.ts";

export const HIDE_BLOCKS_TOOL = "hide_blocks";

/** Every kind of block the writer writes can be hidden. */
export const HIDEABLE_BLOCK_TYPES: readonly string[] = BLOCK_TYPES;

const NAME: Record<string, string> = {
  "warm-up": "Warm-up", mobility: "Mobility", skills: "Skills", strength: "Strength", accessory: "Accessory",
  metcon: "Metcon", cardio: "Cardio", "active-recovery": "Active recovery", "cool-down": "Cool-down",
};
export const blockTypeName = (t: string): string => NAME[t] ?? t;

/** Pure: names joined as a sentence reads them: "Skills", "Skills and Accessory", "A, B and C". */
export function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function buildHideBlocksTool() {
  return {
    name: HIDE_BLOCKS_TOOL,
    description:
      "Hide blocks from the athlete's program, or show hidden ones again. It is SAVED AT ONCE. A hidden block is still written and you still see it; the athlete is not shown it and it does not count toward finishing the day. " +
      "Nothing is deleted. Use it when the athlete does not want a kind of block (\"skip the skills work\", \"I don't want accessory\", \"take the metcon off today\"), or wants one back. " +
      "This is the ONLY way a block is hidden or shown: the athlete has no button for it.",
    input_schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["hide", "show"], description: "hide, or show (bring hidden blocks back)." },
        block_types: {
          type: "array",
          items: { type: "string", enum: [...HIDEABLE_BLOCK_TYPES] },
          description: "The kinds of block the athlete named. Only the kinds they asked for.",
        },
        days: {
          description: "The written days this applies to, from THEIR PROGRAM DAYS: the word \"all\" (every written day that is not trained), or a list of { week, day } with week as THEIR PROGRAM DAYS numbers it. Leave it out when they mean only the weeks not written yet.",
          anyOf: [
            { type: "string", enum: ["all"] },
            { type: "array", items: { type: "object", properties: { week: { type: "integer" }, day: { type: "integer" } }, required: ["week", "day"] } },
          ],
        },
        going_forward: {
          type: "boolean",
          description: "true when they mean from now on: every week still to be written has these kinds hidden (or, with show, no longer hidden). false or left out when they mean only the days named.",
        },
      },
      required: ["action", "block_types"],
    },
  };
}

/** Pure: the kinds the coach named, each checked against the list. */
export function typesNamed(raw: unknown): { types: string[]; refused: string[] } {
  const types: string[] = [];
  const refused: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (typeof item !== "string") continue;
    const t = item.trim().toLowerCase();
    if (HIDEABLE_BLOCK_TYPES.includes(t)) { if (!types.includes(t)) types.push(t); }
    else if (t && !refused.includes(t)) refused.push(t);
  }
  return { types, refused };
}

/** Pure: the member's standing list after this request, in the writer's block order. */
export function nextStanding(current: readonly string[], action: "hide" | "show", types: readonly string[]): string[] {
  const set = new Set(current.filter((t) => HIDEABLE_BLOCK_TYPES.includes(t)));
  for (const t of types) action === "hide" ? set.add(t) : set.delete(t);
  return HIDEABLE_BLOCK_TYPES.filter((t) => set.has(t));
}

export interface MarkBlock {
  id: string;
  program_workout_id: string;
  block_type: string | null;
  sort_order: number;
  hidden?: boolean | null;
}

/**
 * Pure: which written blocks this request changes.
 *   hide: every block of a named kind on the named days that is not hidden
 *         yet, EXCEPT one with logged work (`loggedAt`: day id -> the places
 *         in that day with work logged). Those come back in `logged`.
 *   show: every hidden block of a named kind on the named days.
 */
export function blocksToMark(
  blocks: readonly MarkBlock[],
  dayIds: readonly string[],
  types: readonly string[],
  action: "hide" | "show",
  loggedAt: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
): { change: MarkBlock[]; logged: MarkBlock[] } {
  const change: MarkBlock[] = [];
  const logged: MarkBlock[] = [];
  for (const b of blocks) {
    if (!dayIds.includes(b.program_workout_id) || b.block_type == null || !types.includes(b.block_type)) continue;
    if (action === "show") { if (b.hidden === true) change.push(b); continue; }
    if (b.hidden === true) continue;
    if (loggedAt.get(b.program_workout_id)?.has(b.sort_order)) { logged.push(b); continue; }
    change.push(b);
  }
  return { change, logged };
}

/**
 * Pure: what is hidden now, as facts for the coach. "" when nothing is.
 * `dayName` names a written day the way THEIR PROGRAM DAYS does.
 */
export function hiddenBlocksFacts(
  standing: readonly string[],
  blocks: readonly MarkBlock[],
  dayName: (dayId: string) => string | null,
): string {
  const byDay = new Map<string, string[]>();
  for (const b of [...blocks].sort((a, z) => a.sort_order - z.sort_order)) {
    if (b.hidden !== true || b.block_type == null) continue;
    const name = dayName(b.program_workout_id);
    if (!name) continue;
    const list = byDay.get(name) ?? [];
    list.push(blockTypeName(b.block_type));
    byDay.set(name, list);
  }
  if (byDay.size === 0 && standing.length === 0) return "";
  const lines = ["HIDDEN BLOCKS (written, and you see them; the athlete does not, and they do not count toward finishing a day):"];
  for (const [day, names] of byDay) lines.push(`${day}: ${listOf(names)}`);
  if (byDay.size === 0) lines.push("No written day they have not trained has a hidden block.");
  lines.push(standing.length
    ? `In every week still to be written: ${listOf(standing.map(blockTypeName))} hidden.`
    : "In the weeks still to be written: nothing is set to be hidden.");
  return lines.join("\n");
}

/** What the coach is told about hiding. */
export const HIDDEN_BLOCKS_RULES =
  "- HIDING A BLOCK: a block cannot be removed from a day and a day cannot be written without one, but any block can be HIDDEN with hide_blocks. " +
  "When the athlete does not want a kind of block (they say skip it, drop it, remove it, take it out, they do not want it, it is too much), hide it: that is how it is done here. " +
  "Say 'hidden', never 'removed' or 'deleted', and say they can ask you to show it again. Do not promise that a week will be written without a block: it is written and hidden. " +
  "Ask only what you need: which kind of block, and whether they mean today, named days, or from now on. For 'from now on' give days \"all\" and going_forward true. " +
  "A block with work already logged cannot be hidden; the tool tells you when that happened, and you tell them. " +
  "When they ask for a hidden block back, use hide_blocks with action show. HIDDEN BLOCKS, when it is given, lists what is hidden now; if it is not given, nothing is hidden. " +
  "Use change_blocks, not this, when they want something DIFFERENT in a block (another movement, less volume): hiding is for not doing the block at all.\n";

/** Pure: what the coach is told was saved. `dayName` as in hiddenBlocksFacts. */
export function hideResultText(input: {
  action: "hide" | "show";
  types: readonly string[];
  changed: readonly MarkBlock[];
  logged: readonly MarkBlock[];
  daysNamed: number;
  forward: boolean;
  standing: readonly string[];
  dayName: (dayId: string) => string | null;
}): string {
  const where = (list: readonly MarkBlock[]) => {
    const byDay = new Map<string, string[]>();
    for (const b of [...list].sort((a, z) => a.sort_order - z.sort_order)) {
      const day = input.dayName(b.program_workout_id) ?? "a day";
      byDay.set(day, [...(byDay.get(day) ?? []), blockTypeName(b.block_type ?? "")]);
    }
    return [...byDay].map(([day, names]) => `${day} (${listOf(names)})`).join("; ");
  };
  const kinds = listOf(input.types.map(blockTypeName));
  const done = input.action === "hide" ? "Hidden" : "Shown again";
  const parts: string[] = ["SAVED."];
  if (input.changed.length) parts.push(`${done}: ${where(input.changed)}.`);
  else if (input.daysNamed > 0) {
    parts.push(input.action === "hide"
      ? `No block was hidden on the days named: none of them has a ${kinds} block that is not hidden already${input.logged.length ? " and not logged" : ""}.`
      : `No block was shown on the days named: none of them has a hidden ${kinds} block.`);
  }
  if (input.logged.length) parts.push(`NOT hidden, because work is already logged in it: ${where(input.logged)}. Tell the athlete.`);
  if (input.forward) {
    parts.push(input.standing.length
      ? `From now on, every week still to be written has ${listOf(input.standing.map(blockTypeName))} hidden.`
      : "From now on, no kind of block is hidden in the weeks still to be written.");
  } else {
    parts.push("The weeks still to be written were not changed.");
  }
  parts.push("Tell the athlete what was " + (input.action === "hide" ? "hidden" : "shown") + " in a sentence or two, and that they can ask you to " + (input.action === "hide" ? "show it again" : "hide it again") + ". Nothing was deleted.");
  return parts.join(" ");
}

/**
 * change-report.ts: what a change to a written block changed, as one line of
 * fact, written by the server from the block before and the block as saved.
 *
 * Owner, 2026-12-19. After the Coach changes a member's program, what it
 * tells them comes from this line. Until then it came from a sentence the AI
 * writer wrote about its own change, which nothing checked against what was
 * saved. The wording of each movement is the stored day text's (day-text.ts),
 * so the Coach, the day page and the saved log say a movement the same way.
 * Pure.
 */
import { blockHeaderParts, type DayTextBlock, movementLine } from "./day-text.ts";

type Units = "lbs" | "kg";

/** A movement's name, for telling the same movement before and after. */
const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * What differs between a block before a change and the block as saved:
 * movements taken out, movements put in, movements whose written work
 * changed, and a changed format. "nothing written differs" when the two say
 * the same thing (only the block's purpose note changed).
 *
 * A movement written twice in a block is compared in order, first with first.
 */
export function blockChangeLine(before: DayTextBlock, after: DayTextBlock, units: Units): string {
  const parts: string[] = [];
  const headBefore = blockHeaderParts(before).join(" — "), headAfter = blockHeaderParts(after).join(" — ");
  if (headBefore !== headAfter) parts.push(`format was "${headBefore || "none written"}", now "${headAfter || "none written"}"`);

  const left = before.movements.map((m) => ({ key: nameKey(m.movement), line: movementLine(m, units), used: false }));
  const out: string[] = [], put: string[] = [], changed: string[] = [];
  for (const m of after.movements) {
    const line = movementLine(m, units);
    const was = left.find((l) => !l.used && l.key === nameKey(m.movement));
    if (!was) { put.push(line); continue; }
    was.used = true;
    if (was.line !== line) changed.push(`was "${was.line}", now "${line}"`);
  }
  for (const l of left) if (!l.used) out.push(l.line);
  if (out.length) parts.push(`taken out: ${out.map((l) => `"${l}"`).join(", ")}`);
  if (put.length) parts.push(`put in: ${put.map((l) => `"${l}"`).join(", ")}`);
  if (changed.length) parts.push(`changed: ${changed.join("; ")}`);
  // The same movements in a new order.
  if (parts.length === 0 && before.movements.map((m) => nameKey(m.movement)).join("|") !== after.movements.map((m) => nameKey(m.movement)).join("|")) {
    parts.push(`same movements in a new order: ${after.movements.map((m) => m.movement).join(", ")}`);
  }
  return parts.length ? parts.join("; ") : "nothing written differs";
}

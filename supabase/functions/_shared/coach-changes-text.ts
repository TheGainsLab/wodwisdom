/**
 * The changes the coach made to the member's program, as words: one section
 * of the member's text, written from the member record alone (member-record.ts
 * pullCoachChanges, the ai_edit_log rows). Pure: nothing is read here.
 *
 * Founder, 2026-12-10: the coach swapped a movement at the member's request,
 * and on their next message said "I haven't actually saved it yet" and made
 * the change again. It was shown its own earlier words and nothing that said
 * the change was saved. The record of the change was in the database all
 * along; this writes it out, so the coach knows on every message and every
 * visit, and knows when the member undid one.
 *
 * Facts only: when, which block, what they asked, what the block was before,
 * and whether it is in force or was undone. What the block holds now is in
 * THEIR PROGRAM and is not written again.
 */
import { weekLabel } from "./program-position-answer.ts";
import { type BlockRow, formatBlock, type MovementRow } from "./v3-workout-prose.ts";

type Row = Record<string, unknown>;

export const COACH_CHANGES_TITLE = "CHANGES THE COACH MADE TO THEIR PROGRAM (each was saved when it was made)";

const BLOCK_NAME: Record<string, string> = {
  "warm-up": "Warm-up", skills: "Skills", strength: "Strength", accessory: "Accessory", metcon: "Metcon", cardio: "Cardio", "cool-down": "Cool-down",
};

/** A change is listed when its block is one the member's text holds: a
 *  written block of the latest month or the month before it. */
export function coachChangesText(
  changes: Row[],
  days: Array<{ id: string; week_num: number; day_num: number; month_number?: number | null }>,
  blocks: Array<{ id: string; program_workout_id: string; block_type: string }>,
  timezone: string,
): string {
  const dayOf = new Map(days.map((d) => [d.id, d]));
  const blockOf = new Map(blocks.map((b) => [b.id, b]));
  const localDate = (iso: unknown) => new Date(String(iso)).toLocaleDateString("en-CA", { timeZone: timezone });
  const out: string[] = [];
  let elsewhere = 0;
  const listed = changes
    .filter((c) => c.outcome === "accepted" || c.outcome === "undone")
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  for (const c of listed) {
    const block = blockOf.get(String(c.block_id));
    const day = block ? dayOf.get(block.program_workout_id) : undefined;
    // A change to a block that is not among the days read is counted and said below (D94).
    if (!block || !day) { elsewhere += 1; continue; }
    const where = `${weekLabel(day.month_number ?? 1, day.week_num)} Day ${day.day_num} ${BLOCK_NAME[block.block_type] ?? block.block_type}`;
    const head = `- ${localDate(c.created_at)}, ${where}. They asked: "${String(c.request ?? "").trim()}".`;
    if (c.outcome === "undone") {
      out.push(`${head} They tapped Undo on ${localDate(c.resolved_at)}: the block was put back as it was before this change.`);
      continue;
    }
    // What is recorded: it was applied, and no Undo is recorded for it (D95).
    out.push(`${head} Applied; no Undo is recorded for it. Before this change the block was:`);
    const original = (c.original ?? null) as (BlockRow & { movements?: MovementRow[] }) | null;
    if (original) for (const line of formatBlock(original, original.movements ?? []).split("\n")) out.push(`    ${line}`);
  }
  if (elsewhere > 0) {
    out.push(`(${elsewhere} more change${elsewhere === 1 ? " is" : "s are"} on record for a block that is not in the two months of their program read here; ${elsewhere === 1 ? "it is" : "they are"} not listed.)`);
  }
  return out.join("\n");
}

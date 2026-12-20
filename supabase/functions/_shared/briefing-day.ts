/**
 * briefing-day.ts: the day a briefing is written for, read by the server.
 *
 * Owner, 2026-12-19. For a day of the member's own program the browser sends
 * only the day's id. The server reads the day here: its blocks as written
 * now, or, for a program of the older kind that has no blocks, the text
 * stored with the day. The browser's own copy of the day is not read. If the
 * day cannot be read there is no briefing: the member is told to try again.
 *
 * The wording is the stored day text's (day-text.ts), which is the wording
 * the page showed and sent before, so a briefing saved for an unchanged day
 * is still found.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { dayText, type DayTextBlock, type DayTextMovement } from "./day-text.ts";
import { loadMemberProfile, pullDayBlocks } from "./member-record.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

/** What the member is told when the day could not be read. */
export const DAY_UNREAD_MESSAGE = "We couldn't load this day. Please try again.";

type Row = Record<string, unknown>;

/** The day's blocks, in page order, each with its movements in order. Pure. */
export function blocksInOrder(blocks: Row[], movements: Row[]): DayTextBlock[] {
  const order = (r: Row) => (typeof r.sort_order === "number" ? r.sort_order : 0);
  return [...blocks].sort((a, b) => order(a) - order(b)).map((b) => ({
    block_type: (b.block_type as string | null) ?? null,
    block_label: (b.block_label as string | null) ?? null,
    block_scheme: (b.block_scheme as string | null) ?? null,
    time_cap_seconds: (b.time_cap_seconds as number | null) ?? null,
    movements: movements.filter((m) => m.block_id === b.id).sort((x, y) => order(x) - order(y)) as unknown as DayTextMovement[],
  }));
}

/**
 * The text of one program day of the member's, as the server reads it now.
 * Throws when the day, or the profile a unit-less weight needs, cannot be
 * read, and when the day holds nothing: the caller writes no briefing.
 */
export async function briefingDayText(
  supa: SupabaseClient,
  userId: string,
  day: { id: string; workout_text?: string | null },
): Promise<string> {
  const rows = await pullDayBlocks(supa, [day.id], BLOCK_COLUMNS, MOVEMENT_COLUMNS);
  const blocks = blocksInOrder(rows.blocks as unknown as Row[], rows.movements as unknown as Row[]);
  if (blocks.length === 0) {
    const stored = (day.workout_text ?? "").trim();
    if (!stored) throw new Error("the day has no blocks and no stored text");
    return stored;
  }
  // A written weight with no unit of its own takes the member's unit.
  const profile = await loadMemberProfile(supa, userId);
  if (profile.status === "failed") throw new Error(`profile: ${profile.error ?? "read failed"}`);
  const units = (profile.data as { units?: string | null } | null)?.units;
  if (units !== "lbs" && units !== "kg") throw new Error("no unit on the member's profile");
  const text = dayText(blocks, units).trim();
  if (!text) throw new Error("the day's blocks hold nothing");
  return text;
}

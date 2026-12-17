/**
 * programming-week — the days of AI Programming a member has still to train
 * in the week they are in, as load for the Engine sequencer to balance its
 * block against.
 *
 * Founder decisions 2026-11-12 (docs/engine_self_sequencing_plan.md):
 *  - Neither side owns dates, so the Engine balances its block against the
 *    Programming week AS A WHOLE (total load, hard days, systems), never day
 *    by day. It shapes intensity and placement, never day count.
 *  - Programming's week is written first; the Engine block fits around it.
 *
 * Owner, 2026-12-17 (D33): what reaches the sequencer comes from the one
 * shared answer. The week is the pages' own: the week holding the member's
 * next day (program-position-answer.ts nextDayOf), by the one trained rule,
 * in its month. Until then this file had a rule of its own: it ordered days
 * by week and day across every month, counted only completed logs, and read
 * each day's work from a stored text that v3 programs leave empty, so every
 * line said "(no detail)". Each day's load is now read from its written
 * blocks, in the words every other reader is given.
 */

import type { MemberRecord } from "./member-record.ts";
import { trainedDayLogs } from "./day-trained-rule.ts";
import { nextDayOf, weekLabel } from "./program-position-answer.ts";
import { blockAsOneLine, type BlockRow, type MovementRow } from "./v3-workout-prose.ts";

/** The blocks of a program day that are load the Engine block is balanced
 *  against. Warm-up, mobility, accessory and cool-down are left out. */
export const LOAD_BLOCKS = ["strength", "skills", "metcon", "cardio"] as const;

export interface ProgramDaySummary {
  /** The week as every reader is given it (weekLabel). */
  week: string;
  day: number;
  kind: string;
  /** One line per load block, in the order written. */
  blocks: string[];
}

export function formatUpcomingProgrammingWeek(days: ProgramDaySummary[]): string {
  if (days.length === 0) return "";
  const lines = days.map((d) => `  ${d.week} Day ${d.day} (${d.kind}): ${d.blocks.length ? d.blocks.join(" · ") : "(no strength, skills, metcon or cardio block written)"}`);
  return (
    `UPCOMING AI-PROGRAMMING WEEK (All Access — the athlete trains this alongside the Engine, in their own order; ` +
    `it is written first). These are the days of the week they are in that they have not trained:\n` +
    lines.join("\n") + `\n`
  );
}

/** The days of AI Programming the member has still to train in the week they
 *  are in, with the load of each; "" when they have no program or no written
 *  day is left. The week is the pages' own (program-position-answer.ts
 *  nextDayOf): the week holding their next day, by the one trained rule, in
 *  its month. The record must be read for the month the member is in
 *  (loadMemberRecord month: "member"), so that week's blocks are in it. */
export function upcomingProgrammingWeekFromRecord(record: MemberRecord): string {
  const R = record.sections;
  const { program, days } = R.program.data;
  if (!program?.id || program.committed === false) return "";
  const trained = new Set(trainedDayLogs(R.trained.data.logs, R.trained.data.savedBlocks).keys());
  const next = nextDayOf(days, trained);
  if (!next) return "";
  const monthOf = (d: { month_number?: number | null }) => d.month_number ?? 1;
  const week = days
    .filter((d) => d.status !== "outline" && monthOf(d) === monthOf(next) && d.week_num === next.week_num && !trained.has(d.id))
    .sort((a, b) => a.day_num - b.day_num);
  const blocks = R.day_blocks.data.blocks as BlockRow[];
  const movements = R.day_blocks.data.movements as MovementRow[];
  return formatUpcomingProgrammingWeek(week.map((d) => ({
    week: weekLabel(monthOf(d), d.week_num),
    day: d.day_num,
    kind: d.classified_archetype ?? d.day_type ?? "day",
    blocks: blocks
      .filter((b) => b.program_workout_id === d.id && (LOAD_BLOCKS as readonly string[]).includes(b.block_type))
      .map((b) => blockAsOneLine(b, movements.filter((m) => m.block_id === b.id))),
  })));
}

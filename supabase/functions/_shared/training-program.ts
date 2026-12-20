/**
 * Formats the user's most recent training program into a compact text block
 * for AI chat context. Shows the program name and a one-line-per-day summary
 * for the current week (based on program structure, not calendar).
 *
 * Output example:
 *   TRAINING PROGRAM: "Strength Block" (12 weeks)
 *   Week 1, Day 1: Back Squat 5×5 @80%, RDL 3×10, Plank 3×45s
 *   Week 1, Day 2: Bench Press 5×5 @80%, Barbell Row 4×8
 */

import { BLOCK_COLUMNS, type BlockRow, MOVEMENT_COLUMNS, type MovementRow, v3DaysFromRows } from "./v3-workout-prose.ts";
import { currentMonthOf, type MemberRecord } from "./member-record.ts";
import { weekLabel } from "./program-position-answer.ts";

interface ProgramRow {
  id: string;
  name: string;
}

interface ProgramWorkoutRow {
  id?: string;
  week_num: number;
  day_num: number;
  workout_text: string | null;
  sort_order: number;
}

/**
 * Compress a full workout_text blob into a single short line.
 * Takes the first 120 chars, collapses newlines into " | ".
 * Null-safe: v3 days leave workout_text NULL (structure lives in the typed
 * tables) — those are summarized via the v3 path, not here.
 */
function compressWorkoutText(text: string | null): string {
  if (!text) return "";
  const oneLine = text.replace(/\n+/g, " | ").replace(/\s+/g, " ").trim();
  // A cut is said, with how much is shown (D94).
  return oneLine.length > 120 ? `${oneLine.slice(0, 120)}… (the first 120 of ${oneLine.length} characters)` : oneLine;
}

/** What stands in a day's place in the program text when that day is the
 *  one open on their screen: the day is then written once, in its own
 *  section of the member's text (member-record-text.ts, "program_day"). */
export const OPEN_DAY_LINE = "the day page open on their screen now";

/**
 * Format program workouts into a compact text block.
 */
export function formatProgramContext(
  program: ProgramRow,
  workouts: ProgramWorkoutRow[],
  openDayId: string | null = null,
): string {
  if (workouts.length === 0) return "";

  const maxWeek = Math.max(...workouts.map((w) => w.week_num));
  const sorted = [...workouts].sort(
    (a, b) => a.week_num - b.week_num || a.day_num - b.day_num || a.sort_order - b.sort_order
  );

  const lines: string[] = [
    `TRAINING PROGRAM: "${program.name}" (${maxWeek} week${maxWeek === 1 ? "" : "s"})`,
  ];

  for (const w of sorted) {
    lines.push(`Week ${w.week_num}, Day ${w.day_num}: ${openDayId && w.id === openDayId ? OPEN_DAY_LINE : compressWorkoutText(w.workout_text)}`);
  }

  return lines.join("\n");
}

/**
 * Pure: the member's current program as the coach reads it, from the rows
 * member-record.ts read. "" when there is no program or nothing is written.
 *   - program, days: the newest program that is not archived, and every day
 *     of it in sort order (written and outline).
 *   - skeleton: the stored plan of the current month (read only for the
 *     weeks not written yet).
 *   - blocks, movements: the saved blocks of the written days, in sort order.
 *   - openDayId: the day open on their screen, when it is written out in its
 *     own section: here it is named and not written a second time.
 */
export function programContextFromRows(input: {
  program: (ProgramRow & { program_version?: string | null }) | null;
  days: Array<ProgramWorkoutRow & { id: string; month_number?: number | null; status?: string | null }>;
  skeleton: unknown;
  blocks: BlockRow[];
  movements: MovementRow[];
  openDayId?: string | null;
  /** The month given in full: the month the member is in, for the coach.
   *  Not given: the newest month. */
  month?: number | null;
}): string {
  const { program } = input;
  const openDayId = input.openDayId ?? null;
  if (!program) return "";
  const allRows = input.days;

  // Written days only: weekly Programming keeps the unwritten weeks as
  // outline rows (status='outline', no blocks), which would render here
  // as empty days. The count of outline weeks is appended instead.
  const workouts = allRows.filter((w) => w.status !== "outline");
  const outlineRows = allRows.filter((w) => w.status === "outline").sort((a, b) => (a.month_number ?? 1) - (b.month_number ?? 1) || (a.week_num as number) - (b.week_num as number));
  const outlineWeeks = [...new Set(outlineRows.map((w) => weekLabel(w.month_number ?? 1, w.week_num as number)))];
  const outlineNote = outlineWeeks.length
    ? `\n${outlineWeeks.join("; ")}: not yet written — each week is written once every day of the week before has something logged, or on its weekly date from when the month was built, whichever comes first.`
    : "";

  if (workouts.length === 0) return "";

  // v3 programs leave workout_text NULL — the program is read from the
  // structured rows, IN FULL for the current month (founder, 2026-11-28: the
  // coach used to get one line per day, cut at 120 characters).
  if (program.program_version === "v3") {
    const newestMonth = Math.max(1, ...allRows.map((r) => r.month_number ?? 1));
    const month = input.month ?? newestMonth;
    const inMonth = allRows.filter((r) => (r.month_number ?? 1) === month);
    const written = inMonth.filter((r) => r.status !== "outline");
    const writtenIds = new Set(written.map((w) => w.id));
    const blocks = input.blocks.filter((b) => b.program_workout_id != null && writtenIds.has(b.program_workout_id));
    const blockIds = new Set(blocks.map((b) => b.id));
    return formatV3ProgramMonth(
      program,
      month,
      written,
      v3DaysFromRows(blocks, input.movements.filter((m) => blockIds.has(m.block_id))),
      monthPlanText(month, input.skeleton),
      openDayId,
      newestMonth,
    ) + outlineNote;
  }

  return formatProgramContext(program, workouts, openDayId) + outlineNote;
}

/** Pure: the member's program as the coach reads it, from the member record:
 *  the current month's written days in full, then the plan for the weeks not
 *  written. "" when they have no program. */
export function programTextFromRecord(record: MemberRecord): string {
  const r = record.sections;
  const { program, days } = r.program.data;
  if (!program) return "";
  const month = record.month ?? currentMonthOf(days);
  return programContextFromRows({
    program,
    days,
    month,
    skeleton: r.month_plans.data.find((p) => p.month_number === month)?.skeleton ?? null,
    blocks: r.day_blocks.data.blocks as BlockRow[],
    movements: r.day_blocks.data.movements as MovementRow[],
  });
}

/** The heading of a month's plan in the member's text. */
export const MONTH_PLAN_TITLE = "THE MONTH'S PLAN";

/** A month's stored plan, in full, as plain lines: the month's notes, then
 *  every week and every day with everything the planner decided for it.
 *  Every field the plan holds is written (2026-12-09): the week writer reads
 *  the plan here and nowhere else. "" when there is no plan to read. Pure. */
export function monthPlanText(month: number, skeleton: unknown): string {
  // deno-lint-ignore no-explicit-any
  const sk = skeleton as any;
  if (!Array.isArray(sk?.weeks)) return "";
  const said = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  const lines: string[] = [`${MONTH_PLAN_TITLE} — month ${month} (the planner's plan for every day. A week not yet written gets its movements, sets and weights when it is written, and the plan for it can still change):`];
  const mp = sk.month_plan ?? {};
  if (Array.isArray(mp.weekly_intent) && mp.weekly_intent.length) lines.push(`Weekly intent, week by week: ${mp.weekly_intent.join(", ")}`);
  if (said(mp.strength_progression)) lines.push(`Strength progression: ${mp.strength_progression}`);
  if (said(mp.deload_placement)) lines.push(`Deload placement: ${mp.deload_placement}`);
  if (said(mp.programming_priorities)) lines.push(`Programming priorities: ${mp.programming_priorities}`);
  if (said(mp.for_the_member)) lines.push(`The planner's words to the member: ${mp.for_the_member}`);
  // deno-lint-ignore no-explicit-any
  for (const wk of [...sk.weeks].sort((a: any, b: any) => (a?.week_num ?? 0) - (b?.week_num ?? 0)) as any[]) {
    lines.push(`${weekLabel(month, wk.week_num)}${said(wk.weekly_intent) ? ` (${wk.weekly_intent})` : ""}:`);
    // deno-lint-ignore no-explicit-any
    for (const d of (wk.days ?? []) as any[]) {
      lines.push(`  Day ${d.day_num}${said(d.day_intent) ? `: ${d.day_intent}` : ""}`);
      if (Array.isArray(d.block_types) && d.block_types.length) lines.push(`    Blocks, in order: ${d.block_types.join(", ")}`);
      if (said(d.primary_lift) || said(d.strength_scheme)) lines.push(`    Strength: ${[d.primary_lift, d.strength_scheme].filter(said).join(", ")}`);
      if (Array.isArray(d.skill_names) && d.skill_names.length) lines.push(`    Skills: ${d.skill_names.join(" + ")}`);
      if (said(d.skill_focus)) lines.push(`    Skill focus: ${d.skill_focus}`);
      if (said(d.accessory_focus)) lines.push(`    Accessory: ${d.accessory_focus}`);
      if (said(d.metcon_time_domain)) lines.push(`    Metcon time domain: ${d.metcon_time_domain}`);
      // A plan from 2026-11-27 on holds the time domain here a second time; an
      // older plan holds a longer line. The same words are written once.
      if (said(d.metcon_focus) && d.metcon_focus !== d.metcon_time_domain) lines.push(`    Metcon line: ${d.metcon_focus}`);
      if (Array.isArray(d.block_minutes) && d.block_minutes.length) {
        // deno-lint-ignore no-explicit-any
        lines.push(`    Minutes: ${d.block_minutes.map((m: any) => `${m.block_type} ${m.minutes}`).join(", ")}`);
      }
      // deno-lint-ignore no-explicit-any
      for (const bi of (Array.isArray(d.block_intents) ? d.block_intents : []) as any[]) {
        const bits = [said(bi.focus) ? `focus ${bi.focus}` : "", said(bi.purpose) ? `purpose ${bi.purpose}` : "", bi.source_priority_rank != null ? `priority rank ${bi.source_priority_rank}` : ""].filter(Boolean);
        lines.push(`    Intent of ${bi.block_type}: ${bits.join(", ")}`);
      }
    }
  }
  return lines.join("\n");
}

/** The current month of a v3 program as the coach reads it: every written
 *  day in full (blocks, movements, sets, reps, weights, the plan and purpose
 *  of each block), then the plan for the weeks not yet written. Pure. */
export function formatV3ProgramMonth(
  program: ProgramRow,
  month: number,
  written: Array<{ id: string; week_num: number; day_num: number; sort_order: number }>,
  dayText: Map<string, string>,
  outlineText: string,
  openDayId: string | null = null,
  /** The newest month built, when it is later than this one. */
  newestMonth: number | null = null,
): string {
  const sorted = [...written].sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num || a.sort_order - b.sort_order);
  // Facts only: what to do about a month that is not here is the chat's rule.
  const later = newestMonth != null && newestMonth > month
    ? ` This is the month they are in. Month${newestMonth - month === 1 ? ` ${newestMonth} is` : `s ${month + 1} to ${newestMonth} are`} built after it; ${newestMonth - month === 1 ? "its" : "their"} workouts are not given here (THE WHOLE PROGRAM lists ${newestMonth - month === 1 ? "its" : "their"} weeks).`
    : "";
  const parts: string[] = [`TRAINING PROGRAM: "${program.name}" — month ${month}.${later} Every written day${later ? ` of month ${month}` : ""} in full:`];
  for (const w of sorted) {
    const text = openDayId && w.id === openDayId ? `${OPEN_DAY_LINE[0].toUpperCase()}${OPEN_DAY_LINE.slice(1)}.` : dayText.get(w.id);
    if (!text) continue;
    parts.push(`=== ${weekLabel(month, w.week_num)}, Day ${w.day_num} ===\n${text}`);
  }
  if (outlineText) parts.push(outlineText);
  return parts.join("\n\n");
}

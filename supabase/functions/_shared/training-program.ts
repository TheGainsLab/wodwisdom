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

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { BLOCK_COLUMNS, type BlockRow, MOVEMENT_COLUMNS, type MovementRow, v3DaysFromRows } from "./v3-workout-prose.ts";
import { currentMonthOf, pullDayBlocks, pullMonthPlans, pullProgram } from "./member-record.ts";

interface ProgramRow {
  id: string;
  name: string;
}

interface ProgramWorkoutRow {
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
  return oneLine.length > 120 ? oneLine.slice(0, 117) + "..." : oneLine;
}

/**
 * Format program workouts into a compact text block.
 */
export function formatProgramContext(
  program: ProgramRow,
  workouts: ProgramWorkoutRow[]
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
    lines.push(`Week ${w.week_num}, Day ${w.day_num}: ${compressWorkoutText(w.workout_text)}`);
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
 */
export function programContextFromRows(input: {
  program: (ProgramRow & { program_version?: string | null }) | null;
  days: Array<ProgramWorkoutRow & { id: string; month_number?: number | null; status?: string | null }>;
  skeleton: unknown;
  blocks: BlockRow[];
  movements: MovementRow[];
}): string {
  const { program } = input;
  if (!program) return "";
  const allRows = input.days;

  // Written days only: weekly Programming keeps the unwritten weeks as
  // outline rows (status='outline', no blocks), which would render here
  // as empty days. The count of outline weeks is appended instead.
  const workouts = allRows.filter((w) => w.status !== "outline");
  const outlineWeeks = [...new Set(allRows.filter((w) => w.status === "outline").map((w) => w.week_num as number))].sort((a, b) => a - b);
  const outlineNote = outlineWeeks.length
    ? `\nWeek${outlineWeeks.length === 1 ? "" : "s"} ${outlineWeeks.join(", ")}: not yet written — each week is written once every day of the week before has something logged, or on its weekly date from when the month was built, whichever comes first.`
    : "";

  if (workouts.length === 0) return "";

  // v3 programs leave workout_text NULL — the program is read from the
  // structured rows, IN FULL for the current month (founder, 2026-11-28: the
  // coach used to get one line per day, cut at 120 characters).
  if (program.program_version === "v3") {
    const month = Math.max(1, ...allRows.map((r) => r.month_number ?? 1));
    const inMonth = allRows.filter((r) => (r.month_number ?? 1) === month);
    const written = inMonth.filter((r) => r.status !== "outline");
    const outline = inMonth.filter((r) => r.status === "outline");
    const writtenIds = new Set(written.map((w) => w.id));
    const blocks = input.blocks.filter((b) => b.program_workout_id != null && writtenIds.has(b.program_workout_id));
    const blockIds = new Set(blocks.map((b) => b.id));
    return formatV3ProgramMonth(
      program,
      month,
      written,
      v3DaysFromRows(blocks, input.movements.filter((m) => blockIds.has(m.block_id))),
      outlineWeeksText([...new Set(outline.map((o) => o.week_num))].sort((a, b) => a - b), outline.length ? input.skeleton : null),
    ) + outlineNote;
  }

  return formatProgramContext(program, workouts) + outlineNote;
}

/**
 * Fetch the user's most recent program and format it for AI context.
 * Returns an empty string if the user has no programs. The rows are read by
 * member-record.ts; a read that fails reads as nothing there.
 */
export async function fetchAndFormatProgramContext(
  supa: SupabaseClient,
  userId: string,
  /** The program, when the caller has already started reading it: one read
   *  of the program per message (2026-12-04). Not given: read here. */
  programRead?: Promise<Awaited<ReturnType<typeof pullProgram>>>,
): Promise<string> {
  let rows: Awaited<ReturnType<typeof pullProgram>>;
  try {
    rows = await (programRead ?? pullProgram(supa, userId));
  } catch {
    return "";
  }
  if (!rows.program) return "";
  const month = currentMonthOf(rows.days);
  const inMonth = rows.days.filter((r) => (r.month_number ?? 1) === month);
  const written = inMonth.filter((r) => r.status !== "outline");
  const v3 = rows.program.program_version === "v3";
  let skeleton: unknown = null;
  if (v3 && inMonth.some((r) => r.status === "outline")) {
    skeleton = (await pullMonthPlans(supa, rows.program.id, [month]).catch(() => []))[0]?.skeleton ?? null;
  }
  const dayBlocks = v3
    ? await pullDayBlocks(supa, written.map((w) => w.id), BLOCK_COLUMNS, MOVEMENT_COLUMNS).catch(() => ({ blocks: [], movements: [] }))
    : { blocks: [], movements: [] };
  return programContextFromRows({
    program: rows.program,
    days: rows.days,
    skeleton,
    blocks: dayBlocks.blocks as BlockRow[],
    movements: dayBlocks.movements as MovementRow[],
  });
}

/** What the plan says an unwritten week will train, one line per day. Read
 *  from the month's stored plan: the lift and scheme, the skills, what the
 *  accessory supports and the metcon's time domain. "" when there is no plan
 *  to read. Pure. */
export function outlineWeeksText(weeks: number[], skeleton: unknown): string {
  // deno-lint-ignore no-explicit-any
  const sk = skeleton as any;
  if (!weeks.length || !Array.isArray(sk?.weeks)) return "";
  const lines: string[] = ["PLANNED, NOT YET WRITTEN (the plan for each day; movements, sets and weights are decided when the week is written, and the plan can still change):"];
  for (const wn of weeks) {
    // deno-lint-ignore no-explicit-any
    const wk = sk.weeks.find((w: any) => w?.week_num === wn);
    if (!wk) continue;
    lines.push(`Week ${wn}${wk.weekly_intent ? ` (${wk.weekly_intent})` : ""}:`);
    // deno-lint-ignore no-explicit-any
    for (const d of (wk.days ?? []) as any[]) {
      const bits: string[] = [];
      if (d.primary_lift) bits.push(`Strength: ${d.primary_lift}${d.strength_scheme ? `, ${d.strength_scheme}` : ""}`);
      const skills = Array.isArray(d.skill_names) && d.skill_names.length ? d.skill_names.join(" + ") : (d.skill_focus ?? "");
      if (skills) bits.push(`Skills: ${skills}`);
      if (d.accessory_focus) bits.push(`Accessory: ${d.accessory_focus}`);
      // The typed time domain; an older plan holds it as the first part of a line.
      const first = String(d.metcon_focus ?? "").split("·")[0].trim().toLowerCase();
      const domain = d.metcon_time_domain ?? (["short", "medium", "long"].includes(first) ? first : "");
      if (domain) bits.push(`Metcon: ${domain}`);
      if (bits.length) lines.push(`  Day ${d.day_num}: ${bits.join(" · ")}`);
    }
  }
  return lines.length > 1 ? lines.join("\n") : "";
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
): string {
  const sorted = [...written].sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num || a.sort_order - b.sort_order);
  const parts: string[] = [`TRAINING PROGRAM: "${program.name}" — month ${month}. Every written day in full:`];
  for (const w of sorted) {
    const text = dayText.get(w.id);
    if (!text) continue;
    parts.push(`=== Week ${w.week_num}, Day ${w.day_num} ===\n${text}`);
  }
  if (outlineText) parts.push(outlineText);
  return parts.join("\n\n");
}

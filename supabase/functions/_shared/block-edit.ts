/**
 * block-edit.ts — the chat coach's hands.
 *
 * The AI Coach's day-scoped chat can PROPOSE a structured edit to one block of
 * the athlete's program (2026-08-12 ruling: the chat replaces the retired AI
 * Edit button — conversation is the deliberation the button's one-shot lock
 * was simulating, so proposals are unlimited and each rides the thread).
 *
 * Contract (it replaced the old AI Edit function, adjust-workout, deleted 2026-12-05):
 *   - Proposals are emitted in the SAME BlockPrescription schema the program
 *     writer uses, so an edited block is indistinguishable from a generated
 *     one — logging, review, history, and next-cycle reads all keep working.
 *   - Validation is server-side and BEFORE the athlete sees anything. It
 *     checks the proposal's FORM only. The avoid list is not checked by code
 *     (removed 2026-11-26) and is not absolute: the coach warns once and
 *     makes the change the athlete asks for (2026-11-28). Movement naming is FREE (the same
 *     2026-05 decision the generator made — a curated catalog can't contain
 *     every movement an athlete's garage can, and two users were blocked in
 *     Sept '26 asking for Echo Bike / KB Row swaps).
 *     An illegal proposal bounces back to the model, never to the athlete.
 *   - Apply is server-side (apply-block-edit fn): write rows, mark the
 *     ai_edit_log row accepted, and for metcons empty the stored
 *     expected_benchmark (emptied only since 2026-12-17: none is worked out).
 *   - ai_edit_log rows form a proposal CHAIN (each row snapshots the block it
 *     replaced; outcome: null=pending, accepted, refused). No per-block lock.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  type BlockPrescription,
  type MovementPrescription,
} from "./v2-output-schema.ts";
import { computeMergedAvoidance } from "./build-writer-payload.ts";
import { composeBlockScheme } from "./compose-block-scheme.ts";
import { isArchived } from "./program-archive.ts";
import { storedCountsToward } from "./counts-toward.ts";
import { trainedDayLogs } from "./day-trained.ts";
import { daysLeftBehind, nextDayOf, runningWeek, weekLabel } from "./program-position-answer.ts";
import { type MemberRecord, pullDayBlocks } from "./member-record.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// ---------------------------------------------------------------------------
// Day blocks — what the coach may reference
// ---------------------------------------------------------------------------

/** A written day the member has not trained (or the day they have open). */
export interface ChangeDay {
  id: string;
  week_num: number;
  day_num: number;
  /** The month the day is stored under. */
  month_number?: number | null;
  /** True for the day the athlete has open in the day chat. */
  open_now?: boolean;
}

/** How long a request is kept for the weeks NOT WRITTEN YET (founder,
 *  2026-12-03). The written days a change reaches are named by the coach, day
 *  by day; this says only what happens to the weeks still to be written:
 *    none        — nothing is kept
 *    next_week   — the next week that is written, once
 *    this_month  — every week of this program month still to be written
 *    forever     — until the member removes it */
export const KEEP_FOR = ["none", "next_week", "this_month", "forever"] as const;
export type KeepFor = typeof KEEP_FOR[number];

/** Pure: the keep-length a tool call named; anything unknown keeps nothing. */
export function keepOf(raw: unknown): KeepFor {
  return (KEEP_FOR as readonly string[]).includes(raw as string) ? raw as KeepFor : "none";
}

/** Pure: a keep-length as a coach_notes horizon. */
export function keptAs(keep: KeepFor): "next_week" | "this_month" | "until_removed" | null {
  return keep === "next_week" ? "next_week" : keep === "this_month" ? "this_month" : keep === "forever" ? "until_removed" : null;
}

export interface OpenDayRow { id: string; week_num: number; day_num: number; status?: string | null; month_number?: number | null }

/** Pure: the days of one month that are written and not trained. The month
 *  is the one the reader was given the program for (the month the member is
 *  in, for the coach: owner, 2026-12-17); not given, the newest with any row. */
export function openDays(rows: OpenDayRow[], trainedIds: Iterable<string>, inMonth?: number | null): OpenDayRow[] {
  if (rows.length === 0) return [];
  const month = inMonth ?? Math.max(1, ...rows.map((r) => r.month_number ?? 1));
  const trained = new Set(trainedIds);
  return rows
    .filter((r) => (r.month_number ?? 1) === month && r.status !== "outline" && !trained.has(r.id))
    .sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num);
}

/** The program and month a reader is at, and which of its weeks are written.
 *  These are facts. It does NOT say which day the member is "on": the app
 *  keeps no such thing (a member may train any written day, in any order),
 *  and every guess at it was wrong for someone (founder, 2026-12-03). */
export interface ProgramPosition {
  programId: string;
  month: number;
  writtenWeeks: number[];
  unwrittenWeeks: number[];
}

/** Pure: the program's current month and its written and unwritten weeks. */
export function programPosition(programId: string, rows: OpenDayRow[]): ProgramPosition | null {
  if (rows.length === 0) return null;
  // The month they are in is the latest month written. month_number is 1 in
  // the database itself when a row is saved without one (its column default);
  // no row is without one (checked 2026-12-20).
  const month = Math.max(1, ...rows.map((r) => r.month_number ?? 1));
  const inMonth = rows.filter((r) => (r.month_number ?? 1) === month);
  const weeks = (rs: OpenDayRow[]) => [...new Set(rs.map((r) => r.week_num))].sort((a, b) => a - b);
  const writtenWeeks = weeks(inMonth.filter((r) => r.status !== "outline"));
  const unwrittenWeeks = weeks(inMonth.filter((r) => r.status === "outline")).filter((w) => !writtenWeeks.includes(w));
  return { programId, month, writtenWeeks, unwrittenWeeks };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Pure: a log's date (YYYY-MM-DD) as "Mon Nov 23"; "" when there is none. */
function logDate(date: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? "");
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * Pure: THE FACTS about where a member is in their program: every written
 * day of one month, and whether it is trained (and on what date, from the
 * member's own log); the weeks of that month not written yet; what is next;
 * and the whole program week by week. A day is trained once it has a log with
 * work in it (day-trained-rule.ts).
 *
 * The month is the one the reader was given the program for. For the coach
 * that is the month the member is in; not given, the newest month.
 *
 * What is next is the pages' own answer (program-position-answer.ts
 * nextDayOf; owner, 2026-12-16 and 2026-12-17): the first day not trained in
 * the week the member is in, then the first not trained after it. Home and
 * the coach name the same day. Weeks carry the number the pages show.
 *
 * ONE writer of this text: the coach's chat, the member's file and the dry
 * run all read it from here. "" when there is no program.
 */
export function programDaysFacts(
  rows: OpenDayRow[],
  trained: Map<string, { workout_date?: string | null }>,
  openWorkoutId?: string | null,
  /** The member's local date today (YYYY-MM-DD). With it the facts also say
   *  what is next, and which day was trained today. */
  today?: string | null,
  ofMonth?: number | null,
): string {
  if (rows.length === 0) return "";
  const monthOf = (r: OpenDayRow) => r.month_number ?? 1;
  const newest = Math.max(1, ...rows.map(monthOf));
  const month = ofMonth ?? newest;
  const inMonth = rows.filter((r) => monthOf(r) === month);
  const written = inMonth.filter((r) => r.status !== "outline").sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num);
  const writtenWeeks = [...new Set(written.map((r) => r.week_num))];
  const unwritten = [...new Set(inMonth.filter((r) => r.status === "outline").map((r) => r.week_num))]
    .filter((w) => !writtenWeeks.includes(w)).sort((a, b) => a - b);
  const trainedIds = new Set(trained.keys());
  const name = (r: OpenDayRow) => `${weekLabel(monthOf(r), r.week_num)} Day ${r.day_num}`;
  const lines: string[] = [`THEIR PROGRAM DAYS, MONTH ${month}${month !== newest ? " (the month they are in)" : ""}`];
  for (const week of writtenWeeks) {
    const parts: string[] = [];
    let run: number[] = [];
    const flush = () => {
      if (run.length === 1) parts.push(`Day ${run[0]} not trained`);
      else if (run.length > 1) parts.push(`Days ${run.join(", ")} not trained`);
      run = [];
    };
    for (const d of written.filter((r) => r.week_num === week)) {
      const log = trained.get(d.id);
      const open = openWorkoutId && d.id === openWorkoutId;
      // The open day is said on its own, never inside a run of days.
      if (!log && !open) { run.push(d.day_num); continue; }
      flush();
      const when = log ? logDate(log.workout_date) : "";
      parts.push(`Day ${d.day_num} ${log ? `trained${when ? ` ${when}` : ""}` : "not trained"}${open ? " (the day open on their screen now)" : ""}`);
    }
    flush();
    lines.push(`${weekLabel(month, week)}: ${parts.join(" · ")}`);
  }
  if (unwritten.length) lines.push(`${unwritten.map((w) => weekLabel(month, w)).join("; ")}: not written yet`);
  // Counted here so the coach never does the arithmetic.
  const trainedCount = written.filter((r) => trained.has(r.id)).length;
  lines.push(`Trained: ${trainedCount} of ${written.length} written days of Month ${month}.`);
  if (today) {
    // The pages' next day and the one after it, so the coach never works out
    // an order.
    const next = nextDayOf(rows, trainedIds);
    const after = next ? nextDayOf(rows, new Set([...trainedIds, next.id])) : null;
    const firstUnwritten = rows.filter((r) => r.status === "outline")
      .sort((a, b) => monthOf(a) - monthOf(b) || a.week_num - b.week_num)[0];
    const noMore = firstUnwritten ? `${weekLabel(monthOf(firstUnwritten), firstUnwritten.week_num)}, which is not written yet` : "nothing more is built";
    lines.push(next
      ? `Next up: ${name(next)}. After it: ${after ? name(after) : noMore}.`
      : `Next up: no written day is left to train. After that: ${noMore}.`);
    const behind = daysLeftBehind(rows, trainedIds);
    if (behind > 0) lines.push(`Written days not trained in weeks before the one they are in: ${behind}. These are not next; they are still there to train if they ask.`);
    const todays = rows.filter((r) => r.status !== "outline" && trained.get(r.id)?.workout_date?.slice(0, 10) === today)
      .sort((a, b) => monthOf(a) - monthOf(b) || a.week_num - b.week_num || a.day_num - b.day_num).map(name);
    lines.push(`Program day trained today (${today}): ${todays.length ? todays.join(", ") : "none"}.`);
  }
  const openDay = openWorkoutId ? rows.find((r) => r.id === openWorkoutId && r.status !== "outline") : undefined;
  if (openDay) {
    const left = rows.filter((r) => r.status !== "outline" && monthOf(r) === monthOf(openDay) && r.week_num === openDay.week_num && (!trained.has(r.id) || r.id === openDay.id))
      .sort((a, b) => a.day_num - b.day_num).map((r) => r.day_num);
    const wk = weekLabel(monthOf(openDay), openDay.week_num);
    lines.push(`This chat is open on ${wk} Day ${openDay.day_num}. 'This week' here means ${wk}: Day${left.length === 1 ? "" : "s"} ${left.join(", ")}.`);
  }
  // The whole program, a line a week: only when there is more than this month.
  const months = [...new Set(rows.map(monthOf))].sort((a, b) => a - b);
  if (months.length > 1) {
    lines.push("THE WHOLE PROGRAM, week by week (only the month above is given in full below):");
    for (const m of months) {
      const ofM = rows.filter((r) => monthOf(r) === m);
      for (const w of [...new Set(ofM.map((r) => r.week_num))].sort((a, b) => a - b)) {
        const wr = ofM.filter((r) => r.week_num === w && r.status !== "outline");
        const done = wr.filter((r) => trained.has(r.id)).length;
        lines.push(`${weekLabel(m, w)}: ${wr.length === 0 ? "not written yet" : `${done} of ${wr.length} trained`}`);
      }
    }
  }
  return lines.join("\n");
}

/** The program and month, the facts about its days, and the days a change
 *  can reach: the written days of the current month they have not trained,
 *  plus the day open in the day chat. Which of them a change covers is the
 *  coach's to name (namedDays checks them); what changes on each is the day
 *  writer's (day-writer.ts). Nothing here looks at a movement. */
/** Pure: the same, from the program's days and the logs that make them
 *  trained, as member-record.ts reads them. */
export function editViewFromRows(
  programId: string | null,
  all: OpenDayRow[],
  trained: Map<string, { workout_date?: string | null }>,
  openWorkoutId?: string | null,
  today?: string | null,
  /** The month the reader was given the program for; not given, the newest. */
  ofMonth?: number | null,
): { days: ChangeDay[]; position: ProgramPosition | null; facts: string } {
  if (!programId) return { days: [], position: null, facts: "" };
  // The position stays the newest month: it says where the weeks still to be
  // written are, which is where a kept request applies.
  const position = programPosition(programId, all);
  const open = openDays(all, trained.keys(), ofMonth);
  const openDay = openWorkoutId ? all.find((r) => r.id === openWorkoutId) : undefined;
  if (openDay && !open.some((d) => d.id === openDay.id)) open.push(openDay);
  const days = open
    .sort((x, y) => x.week_num - y.week_num || x.day_num - y.day_num)
    .map((d) => ({ id: d.id, week_num: d.week_num, day_num: d.day_num, month_number: d.month_number ?? 1, ...(openWorkoutId && d.id === openWorkoutId ? { open_now: true } : {}) }));
  return { days, position, facts: programDaysFacts(all, trained, openWorkoutId, today, ofMonth) };
}

/** Pure: the same, from the member record. `openWorkoutId` is the day open
 *  on the member's screen, when there is one. */
export function editViewFromRecord(record: MemberRecord, openWorkoutId?: string | null): { days: ChangeDay[]; position: ProgramPosition | null; facts: string } {
  const r = record.sections;
  return editViewFromRows(
    r.program.data.program?.id ?? null,
    r.program.data.days as OpenDayRow[],
    trainedDayLogs(r.trained.data.logs, r.trained.data.savedBlocks),
    openWorkoutId,
    undefined,
    record.month ?? null,
  );
}

/**
 * Pure: the days the coach named, checked against the days a change can
 * reach. `raw` is "all" (every written day not trained) or a list of
 * { week, day }. A named day that is not among them (not written, already
 * trained, or not in this month) comes back in `refused`, as "Week w Day d";
 * the caller changes nothing when any day is refused. The coach names days;
 * the server never works one out (founder, 2026-12-03).
 */
export function namedDays(reachable: ChangeDay[], raw: unknown): { days: ChangeDay[]; refused: string[] } {
  if (raw === "all") return { days: [...reachable], refused: [] };
  const days: ChangeDay[] = [];
  const refused: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const week = Number((item as { week?: unknown } | null)?.week);
    const day = Number((item as { day?: unknown } | null)?.day);
    if (!Number.isInteger(week) || !Number.isInteger(day)) continue;
    // The number the pages show for the week first (the coach is told to use
    // it), then the week as stored in its month (the coach is given both).
    const found = reachable.find((d) => runningWeek(d) === week && d.day_num === day)
      ?? reachable.find((d) => d.week_num === week && d.day_num === day);
    if (!found) { if (!refused.includes(`Week ${week} Day ${day}`)) refused.push(`Week ${week} Day ${day}`); continue; }
    if (!days.some((d) => d.id === found.id)) days.push(found);
  }
  return { days: days.sort((x, y) => x.week_num - y.week_num || x.day_num - y.day_num), refused };
}

/** Pure: the days as one line, for the coach. */
export function dayList(days: ChangeDay[]): string {
  return days.map((d) => `${weekLabel(d.month_number ?? 1, d.week_num)} Day ${d.day_num}${d.open_now ? " (the day open now)" : ""}`).join(", ");
}

// ---------------------------------------------------------------------------
// Block load + ownership
// ---------------------------------------------------------------------------

// deno-lint-ignore no-explicit-any
export function rowToMovement(m: any): MovementPrescription {
  const mv: MovementPrescription = { movement: m.movement };
  if (m.sets != null) mv.sets = m.sets;
  if (m.reps != null) mv.reps = m.reps;
  if (Array.isArray(m.rep_scheme)) mv.rep_scheme = m.rep_scheme;
  if (m.weight != null) mv.weight = m.weight;
  if (m.weight_unit != null) mv.weight_unit = m.weight_unit;
  if (m.rpe != null) mv.rpe = m.rpe;
  if (m.time_seconds != null) mv.time_seconds = m.time_seconds;
  if (m.distance != null) mv.distance = m.distance;
  if (m.distance_unit != null) mv.distance_unit = m.distance_unit;
  if (m.scaling_note != null) mv.scaling_note = m.scaling_note;
  if (m.target_pct_1rm != null) mv.target_pct_1rm = m.target_pct_1rm;
  if (m.load_lift != null) mv.load_lift = m.load_lift;
  if (m.cardio_modality != null) mv.cardio_modality = m.cardio_modality;
  if (m.calories != null) mv.calories = m.calories;
  if (Array.isArray(m.cal_scheme)) mv.cal_scheme = m.cal_scheme;
  if (Array.isArray(m.distance_scheme)) mv.distance_scheme = m.distance_scheme;
  if (m.max_effort === true) mv.max_effort = true;
  // Kept so an undo puts the block back exactly (2026-11-29).
  if (m.counts_toward != null) mv.counts_toward = m.counts_toward;
  return mv;
}

/** Load one block as a BlockPrescription, verifying it belongs to `userId`'s
 *  program. Returns null when missing, not owned, or in an ARCHIVED program —
 *  archived programs are view only, so no edit can be proposed against or
 *  applied to one (2026-11-21). */
const BLOCK_COLS = "id, program_workout_id, block_type, block_label, block_scheme, scheme_format, time_cap_seconds, block_notes, cardio_modality";
const MOVEMENT_COLS = "movement, sets, reps, rep_scheme, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, load_lift, cardio_modality, calories, cal_scheme, max_effort, sort_order";

/** Every block of the given days, whole, in order: what the day writer is
 *  shown. The days come from loadEditView, so they are the athlete's own. */
export async function loadDaysBlocks(
  supa: SupabaseClient,
  workoutIds: string[],
): Promise<Map<string, Array<{ id: string; original: BlockPrescription }>>> {
  const out = new Map<string, Array<{ id: string; original: BlockPrescription }>>();
  if (workoutIds.length === 0) return out;
  // Read now, by the member record's reader, with its one column list: a
  // change is written from the day as it stands at this moment.
  const read = await pullDayBlocks(supa, workoutIds, BLOCK_COLUMNS, MOVEMENT_COLUMNS);
  // deno-lint-ignore no-explicit-any
  const rows = read.blocks as any[];
  if (rows.length === 0) return out;
  const movementRows = read.movements;
  // deno-lint-ignore no-explicit-any
  const byBlock = new Map<string, any[]>();
  // deno-lint-ignore no-explicit-any
  for (const m of (movementRows ?? []) as any[]) byBlock.set(m.block_id, [...(byBlock.get(m.block_id) ?? []), m]);
  for (const block of rows) {
    const original = {
      block_type: block.block_type,
      ...(block.block_label != null ? { block_label: block.block_label } : {}),
      ...(block.block_scheme != null ? { block_scheme: block.block_scheme } : {}),
      ...(block.scheme_format != null ? { scheme_format: block.scheme_format } : {}),
      ...(block.time_cap_seconds != null ? { time_cap_seconds: block.time_cap_seconds } : {}),
      ...(block.block_notes != null ? { block_notes: block.block_notes } : {}),
      ...(block.cardio_modality != null ? { cardio_modality: block.cardio_modality } : {}),
      ...(typeof block.stimulus_note === "string" && block.stimulus_note ? { stimulus_note: block.stimulus_note } : {}),
      movements: (byBlock.get(block.id) ?? []).map(rowToMovement),
    } as BlockPrescription;
    out.set(block.program_workout_id, [...(out.get(block.program_workout_id) ?? []), { id: block.id as string, original }]);
  }
  return out;
}

export async function loadOwnedBlock(
  supa: SupabaseClient,
  blockId: string,
  userId: string,
): Promise<{ original: BlockPrescription; programWorkoutId: string } | null> {
  const blockCols = BLOCK_COLS;
  // The purpose line rides in the snapshot so an undo restores it. Before
  // that column exists, read without it.
  // deno-lint-ignore no-explicit-any
  let { data: block, error: blockErr }: { data: any; error: any } = await supa
    .from("program_blocks_v2").select(`${blockCols}, stimulus_note`).eq("id", blockId).maybeSingle();
  if (blockErr && /stimulus_note/.test(blockErr.message ?? "")) {
    ({ data: block } = await supa.from("program_blocks_v2").select(blockCols).eq("id", blockId).maybeSingle());
  }
  if (!block) return null;

  const { data: workout } = await supa
    .from("program_workouts").select("id, program_id").eq("id", block.program_workout_id).maybeSingle();
  if (!workout) return null;
  const { data: program } = await supa
    .from("programs").select("id, user_id, archived_at").eq("id", workout.program_id).maybeSingle();
  if (!program || program.user_id !== userId) return null;
  if (isArchived(program)) return null;

  const movementCols = MOVEMENT_COLS;
  // deno-lint-ignore no-explicit-any
  let { data: movementRows, error: mvErr }: { data: any; error: any } = await supa
    .from("program_movements_v2").select(`${movementCols}, counts_toward`).eq("block_id", blockId).order("sort_order");
  if (mvErr && /counts_toward/.test(mvErr.message ?? "")) {
    ({ data: movementRows } = await supa.from("program_movements_v2").select(movementCols).eq("block_id", blockId).order("sort_order"));
  }

  const original: BlockPrescription = {
    block_type: block.block_type,
    ...(block.block_label != null ? { block_label: block.block_label } : {}),
    ...(block.block_scheme != null ? { block_scheme: block.block_scheme } : {}),
    ...(block.scheme_format != null ? { scheme_format: block.scheme_format } : {}),
    ...(block.time_cap_seconds != null ? { time_cap_seconds: block.time_cap_seconds } : {}),
    ...(block.block_notes != null ? { block_notes: block.block_notes } : {}),
    ...(block.cardio_modality != null ? { cardio_modality: block.cardio_modality } : {}),
    ...(typeof block.stimulus_note === "string" && block.stimulus_note ? { stimulus_note: block.stimulus_note } : {}),
    movements: (movementRows ?? []).map(rowToMovement),
  } as BlockPrescription;
  return { original, programWorkoutId: block.program_workout_id as string };
}

// ---------------------------------------------------------------------------
// Athlete safety context (same merge as generation)
// ---------------------------------------------------------------------------

interface EditProfileRow {
  lifts?: Record<string, number> | null;
  equipment?: Record<string, boolean> | null;
  units?: string | null;
  gender?: string | null;
  injuries_constraints?: string | null;
}

export interface BlockEditContext {
  units: "lbs" | "kg";
  gender: string | null;
  doNotProgram: string[];
  injuryNotes: string;
}

/** Pure: what the code that makes a change reads from the profile row (from
 *  the member record). Nothing here is sent to the coach: what a change must
 *  respect is in the member's text, said once. */
export function blockEditContextOf(
  profile: Record<string, unknown> | null,
): BlockEditContext {
  const prof = (profile ?? {}) as EditProfileRow;
  const units = (prof.units === "kg" ? "kg" : "lbs") as "lbs" | "kg";
  const avoidance = computeMergedAvoidance(prof);
  const doNotProgram = avoidance.injuries_structured.do_not_program;
  const injuryNotes = (prof.injuries_constraints ?? "").trim();
  return {
    units,
    gender: prof.gender ?? null,
    doNotProgram,
    injuryNotes,
  };
}

// ---------------------------------------------------------------------------
// The propose tool
// ---------------------------------------------------------------------------

/** The coach's tool for changing written blocks. Since 2026-11-29 it CHANGES
 *  them: the athlete says what they want, the coach resolves it out of sight
 *  and reports in one line, with an Undo (founder: "the resolution should
 *  happen out of sight"; a coach in the gym is trusted to come up with the
 *  answer). It used to put a before-and-after card up for approval. */
export const CHANGE_BLOCKS_TOOL = "change_blocks";

export function buildChangeBlocksTool() {
  return {
    name: CHANGE_BLOCKS_TOOL,
    description:
      "Change the athlete's program. It is SAVED AT ONCE: there is no approval step, and the athlete gets an Undo. Use it once you know what the athlete wants and which days they mean. You say WHAT they want changed and ON WHICH DAYS. You do not pick blocks and you do not write a block: the program's own writer is given each day you name, whole, changes what the request touches on it, leaves the rest, and tells you what it changed. keep and request_to_keep carry the athlete's request into weeks that are not written yet.",
    input_schema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "A few plain words: what changed.",
        },
        days: {
          description: "The written days to change, from THEIR PROGRAM DAYS: either the word \"all\" (every written day that is not trained) or a list of the exact days, each { week, day }, with week as THEIR PROGRAM DAYS numbers it (for 'Week 6 (Month 2, Week 2)', week is 6). Only a day marked not trained can be named, plus the day open on their screen. Leave it out when no written day is involved (a request only about weeks not written yet).",
          anyOf: [
            { type: "string", enum: ["all"] },
            {
              type: "array",
              items: {
                type: "object",
                properties: { week: { type: "integer" }, day: { type: "integer" } },
                required: ["week", "day"],
              },
            },
          ],
        },
        request: {
          type: "string",
          description: "What the athlete asked for, in their own words, with nothing added: no replacement, no suggestion, no reason of your own. The writer decides what goes in. Say nothing about blocks: the writer reads each day and finds what the request touches.",
        },
        keep: {
          type: "string",
          enum: [...KEEP_FOR],
          description: "What happens in the weeks NOT WRITTEN YET: 'none' (nothing: only the named days change), 'next_week' (the next week that is written, once), 'this_month' (every week of this program month still to be written), 'forever' (every week written from now on, until they remove it).",
        },
        request_to_keep: {
          type: "string",
          description: "With keep next_week, this_month or forever: what the athlete asked for, as they said it, in one short sentence. It is saved and the weeks not written yet are written from it, for exactly that long. Record what they asked and NOTHING else: no replacements, no suggestions, no reasons of your own.",
        },
      },
      required: ["title", "keep"],
    },
  };
}

/** Pure: one movement's work in one notation. 3x10 arrives as sets 3 +
 *  reps 10, as sets 3 + rep_scheme [10], or as rep_scheme [10,10,10]; all
 *  three are the same work. */
function movementWork(m: MovementPrescription): unknown[] {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const r = reconcileReps(m.reps, m.rep_scheme, m.sets);
  const sets = n(m.sets);
  const perSet = r.rep_scheme && r.rep_scheme.length > 1
    ? r.rep_scheme
    : r.reps != null ? Array.from({ length: sets && sets > 1 ? sets : 1 }, () => r.reps) : null;
  const cal = reconcileScheme(m.calories, m.cal_scheme, 500);
  const dist = reconcileScheme(m.distance, m.distance_scheme, 50000);
  return [
    (m.movement ?? "").trim().toLowerCase(), perSet ?? sets, n(m.weight), m.weight != null ? (m.weight_unit ?? null) : null,
    n(m.rpe), n(m.time_seconds), dist.total, dist.scheme, dist.total != null ? (m.distance_unit ?? null) : null,
    cal.total, cal.scheme, m.max_effort === true,
  ];
}

/** Pure: true when an edit asks for exactly the work the block already has
 *  (same movements, sets, reps, loads, times, in the same order). Such an edit
 *  changes nothing the athlete would do and is not saved. A time cap, a
 *  percentage or a scaling note the edit simply leaves out is not a difference; one it sets
 *  to something else is. This compares structure; it judges nothing about
 *  what the coach chose. */
export function sameWork(original: BlockPrescription, proposal: BlockPrescription): boolean {
  if (original.block_type !== proposal.block_type) return false;
  if (proposal.time_cap_seconds != null && proposal.time_cap_seconds !== (original.time_cap_seconds ?? null)) return false;
  const a = original.movements ?? [], b = proposal.movements ?? [];
  if (a.length !== b.length) return false;
  return a.every((m, k) => {
    if (JSON.stringify(movementWork(m)) !== JSON.stringify(movementWork(b[k]))) return false;
    // A percentage the edit leaves out is not a difference; one it sets to something else is.
    const pct = b[k].target_pct_1rm;
    if (typeof pct === "number" && pct !== (m.target_pct_1rm ?? null)) return false;
    const note = (b[k].scaling_note ?? "").trim();
    return note === "" || note === (m.scaling_note ?? "").trim();
  });
}

/** Pure: the proposal ids a request names, without repeats. */
export function requestedIds(body: { ai_edit_log_id?: unknown; ai_edit_log_ids?: unknown } | null | undefined): string[] {
  const raw = Array.isArray(body?.ai_edit_log_ids) ? body!.ai_edit_log_ids as unknown[] : [body?.ai_edit_log_id];
  return [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0))].slice(0, 24);
}

// ---------------------------------------------------------------------------
// Apply (server-side) + benchmark refresh
// ---------------------------------------------------------------------------

/** Server-side port of the frontend applyAiProposal: reps reconciled with
 *  rep_scheme exactly as the client did (reps = sum of the cleaned scheme). */
export function reconcileReps(
  reps: number | null | undefined,
  repScheme: number[] | null | undefined,
  sets?: number | null,
): { reps: number | null; rep_scheme: number[] | null } {
  if (!Array.isArray(repScheme) || repScheme.length === 0) {
    return { reps: reps ?? null, rep_scheme: null };
  }
  const cleaned = repScheme.filter((n) => Number.isFinite(n) && n > 0 && n <= 1000);
  if (cleaned.length === 0) return { reps: reps ?? null, rep_scheme: null };
  // A one-element scheme next to a real set count ([3] with sets=4) is the
  // degenerate shape that under-logged Rx (2,059 rows found 2026-10-01):
  // collapse it to plain reps. A lone element WITHOUT sets stays as-is —
  // metcon convention uses [10] for one AMRAP round, [100] for single-pass.
  if (cleaned.length === 1 && typeof sets === 'number' && sets > 1) {
    return { reps: cleaned[0], rep_scheme: null };
  }
  return { reps: cleaned.reduce((a, b) => a + b, 0), rep_scheme: cleaned };
}

/** cal_scheme/distance_scheme mirror of reconcileReps: total = sum(scheme). */
function reconcileScheme(
  total: number | null | undefined,
  scheme: number[] | null | undefined,
  maxItem: number,
): { total: number | null; scheme: number[] | null } {
  if (!Array.isArray(scheme) || scheme.length === 0) {
    return { total: total ?? null, scheme: null };
  }
  const cleaned = scheme.filter((n) => Number.isFinite(n) && n > 0 && n <= maxItem);
  if (cleaned.length === 0) return { total: total ?? null, scheme: null };
  return { total: cleaned.reduce((a, b) => a + b, 0), scheme: cleaned };
}

/** The purpose line an applied edit leaves on the block: the coach's reason
 *  for the change, stored with the proposal (founder, 2026-11-26: "edit
 *  should clear the old line and replace with the reason for the change").
 *  null when the proposal carries no reason — the old line is still cleared. */
export function purposeAfterEdit(proposal: BlockPrescription): string | null {
  const why = ((proposal as { stimulus_note?: unknown }).stimulus_note);
  return typeof why === "string" && why.trim() !== "" ? why.trim().slice(0, 500) : null;
}

export async function applyBlockProposal(
  supa: SupabaseClient,
  blockId: string,
  proposal: BlockPrescription,
): Promise<void> {
  const blockUpdate: Record<string, unknown> = {
    block_type: proposal.block_type,
    block_label: proposal.block_label ?? null,
    block_scheme: composeBlockScheme(proposal.scheme_format, proposal.movements ?? [], proposal.time_cap_seconds) ?? proposal.block_scheme ?? null,
    scheme_format: proposal.scheme_format ?? null,
    time_cap_seconds: proposal.time_cap_seconds ?? null,
    block_notes: proposal.block_notes ?? null,
    cardio_modality: proposal.cardio_modality ?? null,
    // An expected score stored by an older version describes a workout that
    // no longer exists. Emptied; none is worked out any more (owner,
    // 2026-12-17: benchmarks are the competition service's job).
    expected_benchmark: null,
    // The old purpose line described the old workout: replaced by the coach's
    // reason for the change (it used to stay on the edited block).
    stimulus_note: purposeAfterEdit(proposal),
  };
  let { error: bErr } = await supa.from("program_blocks_v2").update(blockUpdate).eq("id", blockId);
  // Deploy-order safety: before the stimulus_note column exists, save without it.
  if (bErr && /stimulus_note/.test(bErr.message ?? "")) {
    const { stimulus_note: _drop, ...rest } = blockUpdate;
    ({ error: bErr } = await supa.from("program_blocks_v2").update(rest).eq("id", blockId));
  }
  if (bErr) throw new Error(`block update failed: ${bErr.message}`);

  const { error: dErr } = await supa.from("program_movements_v2").delete().eq("block_id", blockId);
  if (dErr) throw new Error(`movement delete failed: ${dErr.message}`);

  const inserts = (proposal.movements ?? []).map((m, i) => {
    const { reps, rep_scheme } = reconcileReps(m.reps, m.rep_scheme, m.sets);
    const cal = reconcileScheme(m.calories, m.cal_scheme, 500);
    const dist = reconcileScheme(m.distance, m.distance_scheme, 50000);
    return {
      block_id: blockId,
      movement: m.movement,
      sets: m.sets ?? null,
      reps,
      rep_scheme,
      weight: m.weight ?? null,
      weight_unit: m.weight_unit ?? null,
      rpe: m.rpe ?? null,
      time_seconds: m.time_seconds ?? null,
      distance: dist.total,
      distance_scheme: dist.scheme,
      distance_unit: m.distance_unit ?? null,
      calories: cal.total,
      cal_scheme: cal.scheme,
      max_effort: m.max_effort === true ? true : null,
      cardio_modality: m.cardio_modality ?? null,
      scaling_note: m.scaling_note ?? null,
      target_pct_1rm: m.target_pct_1rm ?? null,
      load_lift: (m as { load_lift?: string }).load_lift ?? null,
      counts_toward: storedCountsToward(m.counts_toward),
      sort_order: i,
    };
  });
  if (inserts.length) {
    let { error: iErr } = await supa.from("program_movements_v2").insert(inserts);
    // Deploy-order safety: before the counts_toward column exists, save without it.
    if (iErr && /counts_toward/.test(iErr.message ?? "")) {
      const without = inserts.map(({ counts_toward: _drop, ...rest }) => rest);
      ({ error: iErr } = await supa.from("program_movements_v2").insert(without));
    }
    if (iErr && /load_lift/.test(iErr.message ?? "")) {
      console.error("[block-edit] load_lift column missing; saving movements without it");
      const without = inserts.map(({ load_lift: _drop, ...rest }) => rest);
      ({ error: iErr } = await supa.from("program_movements_v2").insert(without));
    }
    if (iErr) throw new Error(`movement insert failed: ${iErr.message}`);
  }
}

/**
 * block-edit.ts — the chat coach's hands.
 *
 * The AI Coach's day-scoped chat can PROPOSE a structured edit to one block of
 * the athlete's program (2026-08-12 ruling: the chat replaces the retired AI
 * Edit button — conversation is the deliberation the button's one-shot lock
 * was simulating, so proposals are unlimited and each rides the thread).
 *
 * Contract (mirrors adjust-workout's propose path, which this supersedes):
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
 *     ai_edit_log row accepted, and for metcons null-then-recompute the
 *     expected_benchmark (the stale-benchmark gap the old button left).
 *   - ai_edit_log rows form a proposal CHAIN (each row snapshots the block it
 *     replaced; outcome: null=pending, accepted, refused). No per-block lock.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  type BlockPrescription,
  type MovementPrescription,
} from "./v2-output-schema.ts";
import {
  computeMergedAvoidance,
  type AvoidanceConfirmed,
  type InjuryConstraints,
} from "./build-writer-payload.ts";
import { buildRecentLoadLine, fetchOutsideTraining } from "./athlete-activities.ts";
import { computeBlockBenchmark } from "./compute-block-benchmark.ts";
import { composeBlockScheme } from "./compose-block-scheme.ts";
import { blockSchemeFormatProblems } from "./audits.ts";
import { normalizeGender } from "./metcon-workcalc.ts";
import { isArchived } from "./program-archive.ts";
import { storedCountsToward } from "./counts-toward.ts";
import { loadTrainedDayLogs } from "./day-trained.ts";

// ---------------------------------------------------------------------------
// Day blocks — what the coach may reference
// ---------------------------------------------------------------------------

export interface DayBlockRef {
  id: string;
  block_type: string;
  block_label: string | null;
  block_scheme: string | null;
  /** Which day the block is on. Absent on refs built before 2026-11-28. */
  week_num?: number;
  day_num?: number;
  /** True for the day the athlete has open in the day chat. */
  open_now?: boolean;
  /** The block's typed format (work_sets, amrap, ...), so an edit can keep it. */
  format?: string | null;
}

/** How many blocks one card may carry. A full replacement block is a few
 *  hundred tokens of tool JSON; this keeps a card inside one model turn. */
export const MAX_EDITS_PER_CARD = 12;

/** How long a change lasts (founder, 2026-11-29): members think of a change
 *  as today, this week, this month or forever, and may also say "next week".
 *  Weeks and months are the PROGRAM's: "this week" is the training week their
 *  next session is in, whatever the calendar says. The coach judges it from
 *  the athlete's words. */
export const EDIT_SCOPES = ["today", "this_week", "next_week", "this_month", "forever"] as const;
export type EditScope = typeof EDIT_SCOPES[number];

/** Pure: the scope a tool call named. "from_now_on" was the word for forever
 *  for one day (2026-11-28); anything unknown is the narrowest, today. */
export function scopeOf(raw: unknown): EditScope {
  if (raw === "from_now_on") return "forever";
  return (EDIT_SCOPES as readonly string[]).includes(raw as string) ? raw as EditScope : "today";
}

/** Pure: how long the athlete's request is kept for the weeks not written
 *  yet, as a coach_notes horizon. Today and this week keep nothing: they are
 *  only the written days. */
export function keptAs(scope: EditScope): "next_week" | "this_month" | "until_removed" | null {
  return scope === "next_week" ? "next_week" : scope === "this_month" ? "this_month" : scope === "forever" ? "until_removed" : null;
}

/** The coached block types the tool may target. Warm-up/cool-down edits are
 *  conversation, not proposals — nobody negotiates their warm-up card. */
const EDITABLE_BLOCK_TYPES = new Set(["strength", "metcon", "skills", "accessory"]);

export async function loadDayBlocks(
  supa: SupabaseClient,
  programWorkoutId: string,
): Promise<DayBlockRef[]> {
  const { data } = await supa
    .from("program_blocks_v2")
    .select("id, block_type, block_label, block_scheme, sort_order")
    .eq("program_workout_id", programWorkoutId)
    .order("sort_order");
  return ((data ?? []) as (DayBlockRef & { sort_order: number })[])
    .filter((b) => EDITABLE_BLOCK_TYPES.has(b.block_type))
    .map(({ id, block_type, block_label, block_scheme }) => ({ id, block_type, block_label, block_scheme }));
}

interface OpenDayRow { id: string; week_num: number; day_num: number; status?: string | null; month_number?: number | null }

/** Pure: the days of the current month that are written and not trained.
 *  The current month is the newest one with any row, the same month the
 *  coach is shown in full (training-program.ts). */
export function openDays(rows: OpenDayRow[], trainedIds: Iterable<string>): OpenDayRow[] {
  if (rows.length === 0) return [];
  const month = Math.max(1, ...rows.map((r) => r.month_number ?? 1));
  const trained = new Set(trainedIds);
  return rows
    .filter((r) => (r.month_number ?? 1) === month && r.status !== "outline" && !trained.has(r.id))
    .sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num);
}

/** Where the athlete is in their program, in the program's own weeks. */
export interface ProgramPosition {
  programId: string;
  month: number;
  /** The training week: the week their next session is in. */
  trainingWeek: number | null;
  /** Their next session's day within that week; null when the week is not written yet. */
  nextDay: number | null;
  writtenWeeks: number[];
  unwrittenWeeks: number[];
}

/** Pure: where the athlete is. Their next session is the first written day
 *  they have not trained AFTER the last day they did train, so a day skipped
 *  in an earlier week does not hold them in that week. The training week is
 *  that session's week; if nothing written is left after it, the first week
 *  still to be written; if there is none, the last week. */
export function programPosition(programId: string, rows: OpenDayRow[], trainedIds: Iterable<string>): ProgramPosition | null {
  if (rows.length === 0) return null;
  const month = Math.max(1, ...rows.map((r) => r.month_number ?? 1));
  const inMonth = rows.filter((r) => (r.month_number ?? 1) === month);
  const weeks = (rs: OpenDayRow[]) => [...new Set(rs.map((r) => r.week_num))].sort((a, b) => a - b);
  const writtenWeeks = weeks(inMonth.filter((r) => r.status !== "outline"));
  const unwrittenWeeks = weeks(inMonth.filter((r) => r.status === "outline")).filter((w) => !writtenWeeks.includes(w));
  const trained = new Set(trainedIds);
  const written = inMonth.filter((r) => r.status !== "outline").sort((x, y) => x.week_num - y.week_num || x.day_num - y.day_num);
  const lastDone = written.reduce((at, r, k) => (trained.has(r.id) ? k : at), -1);
  const next = written.slice(lastDone + 1).find((r) => !trained.has(r.id));
  const trainingWeek = next?.week_num ?? unwrittenWeeks[0] ?? writtenWeeks[writtenWeeks.length - 1] ?? null;
  return { programId, month, trainingWeek, nextDay: next?.day_num ?? null, writtenWeeks, unwrittenWeeks };
}

/** Pure: the position as the coach reads it. */
export function positionLine(p: ProgramPosition): string {
  const list = (ws: number[]) => (ws.length ? ws.join(", ") : "none");
  const next = p.trainingWeek == null
    ? "They have no week to train yet."
    : p.nextDay != null
      ? `Their training week is Week ${p.trainingWeek} (next session: Week ${p.trainingWeek} Day ${p.nextDay}).`
      : `Their training week is Week ${p.trainingWeek}, which is not written yet.`;
  return `WHERE THEY ARE IN THE PROGRAM: Month ${p.month}. ${next} "This week" means that training week and "next week" means Week ${p.trainingWeek != null ? p.trainingWeek + 1 : "?"}, whatever the calendar says. ` +
    `Weeks written: ${list(p.writtenWeeks)}. Weeks of this month not written yet: ${list(p.unwrittenWeeks)}.`;
}

/** Every block the coach may change for this athlete (founder, 2026-11-28:
 *  the coach reads the issue, lists the blocks it touches, the athlete
 *  approves): the coached blocks of each written day of the current program
 *  that has not been trained. `openWorkoutId` is the day open in the day
 *  chat; it is always included, trained or not, as it was before. */
export async function loadEditView(
  supa: SupabaseClient,
  userId: string,
  openWorkoutId?: string | null,
): Promise<{ blocks: DayBlockRef[]; position: ProgramPosition | null }> {
  const { data: program } = await supa
    .from("programs")
    .select("id")
    .eq("user_id", userId)
    .is("archived_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!program) return { blocks: [], position: null };
  const { data: rows } = await supa
    .from("program_workouts")
    .select("id, week_num, day_num, status, month_number")
    .eq("program_id", program.id);
  const all = (rows ?? []) as OpenDayRow[];
  const written = all.filter((r) => r.status !== "outline");
  const trained = await loadTrainedDayLogs(supa, userId, written.map((r) => r.id));
  const position = programPosition(program.id as string, all, trained.keys());
  const days = openDays(all, trained.keys());
  const openDay = openWorkoutId ? all.find((r) => r.id === openWorkoutId) : undefined;
  if (openDay && !days.some((d) => d.id === openDay.id)) days.push(openDay);
  if (days.length === 0) return { blocks: [], position };
  const { data: blocks } = await supa
    .from("program_blocks_v2")
    .select("id, program_workout_id, block_type, block_label, block_scheme, scheme_format, sort_order")
    .in("program_workout_id", days.map((d) => d.id))
    .order("sort_order");
  const dayOf = new Map(days.map((d) => [d.id, d]));
  type Row = DayBlockRef & { program_workout_id: string; sort_order: number; scheme_format?: { format?: string } | null };
  const refs = ((blocks ?? []) as Row[])
    .filter((b) => EDITABLE_BLOCK_TYPES.has(b.block_type) && dayOf.has(b.program_workout_id))
    .sort((a, b) => {
      const da = dayOf.get(a.program_workout_id)!, db = dayOf.get(b.program_workout_id)!;
      return da.week_num - db.week_num || da.day_num - db.day_num || a.sort_order - b.sort_order;
    })
    .map((b) => {
      const d = dayOf.get(b.program_workout_id)!;
      return {
        id: b.id, block_type: b.block_type, block_label: b.block_label, block_scheme: b.block_scheme,
        week_num: d.week_num, day_num: d.day_num,
        format: b.scheme_format?.format ?? null,
        ...(openWorkoutId && d.id === openWorkoutId ? { open_now: true } : {}),
      };
    });
  return { blocks: refs, position };
}

/** The blocks alone (see loadEditView). */
export async function loadOpenBlocks(
  supa: SupabaseClient,
  userId: string,
  openWorkoutId?: string | null,
): Promise<DayBlockRef[]> {
  return (await loadEditView(supa, userId, openWorkoutId)).blocks;
}

/** Pure: the block list as the coach reads it, one line per block. */
export function blockRefLines(blocks: DayBlockRef[]): string {
  return blocks.map((b) => {
    const where = b.week_num != null && b.day_num != null
      ? `Week ${b.week_num} Day ${b.day_num}${b.open_now ? " (the day open now)" : ""} · `
      : "";
    return `  - ${b.id} · ${where}${b.block_type}${b.format ? ` · format ${b.format}` : ""}${b.block_label ? ` · ${b.block_label}` : ""}${b.block_scheme ? ` · ${b.block_scheme}` : ""}`;
  }).join("\n");
}

// ---------------------------------------------------------------------------
// Block load + ownership
// ---------------------------------------------------------------------------

// deno-lint-ignore no-explicit-any
function rowToMovement(m: any): MovementPrescription {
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
export async function loadOwnedBlock(
  supa: SupabaseClient,
  blockId: string,
  userId: string,
): Promise<{ original: BlockPrescription; programWorkoutId: string } | null> {
  const blockCols = "id, program_workout_id, block_type, block_label, block_scheme, scheme_format, time_cap_seconds, block_notes, cardio_modality";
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

  const movementCols = "movement, sets, reps, rep_scheme, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, cardio_modality, calories, cal_scheme, max_effort, sort_order";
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
// Athlete safety context (same merge as adjust-workout + generation)
// ---------------------------------------------------------------------------

interface EditProfileRow {
  lifts?: Record<string, number> | null;
  equipment?: Record<string, boolean> | null;
  units?: string | null;
  gender?: string | null;
  injuries_constraints?: string | null;
  injuries_structured?: InjuryConstraints | null;
  injuries_constraints_hash?: string | null;
  injuries_avoidance_confirmed?: AvoidanceConfirmed | null;
}

export interface BlockEditContext {
  units: "lbs" | "kg";
  gender: string | null;
  doNotProgram: string[];
  injuryNotes: string;
  /** Compact object rendered into the coach's prompt. */
  promptContext: Record<string, unknown>;
}

export async function buildBlockEditContext(
  supa: SupabaseClient,
  userId: string,
): Promise<BlockEditContext> {
  const [{ data: profile }, recentLoad] = await Promise.all([
    supa.from("athlete_profiles")
      .select("lifts, equipment, units, gender, injuries_constraints, injuries_structured, injuries_constraints_hash, injuries_avoidance_confirmed")
      .eq("user_id", userId)
      .maybeSingle(),
    fetchOutsideTraining(supa, userId).then(buildRecentLoadLine).catch(() => null),
  ]);
  const prof = (profile ?? {}) as EditProfileRow;
  const units = (prof.units === "kg" ? "kg" : "lbs") as "lbs" | "kg";
  const avoidance = computeMergedAvoidance(prof);
  const doNotProgram = avoidance.injuries_structured.do_not_program;
  const injuryNotes = (prof.injuries_constraints ?? "").trim();
  const equipmentUnavailable = prof.equipment
    ? Object.entries(prof.equipment).filter(([, v]) => v === false).map(([k]) => k.replace(/_/g, " "))
    : [];
  return {
    units,
    gender: prof.gender ?? null,
    doNotProgram,
    injuryNotes,
    promptContext: {
      units,
      lifts: prof.lifts ?? {},
      equipment_not_available: equipmentUnavailable,
      ...(doNotProgram.length > 0 ? { do_not_program: doNotProgram } : {}),
      ...(injuryNotes ? { injury_notes: injuryNotes } : {}),
      ...(recentLoad ? { recent_outside_training: recentLoad } : {}),
    },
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

export function buildChangeBlocksTool(units: "lbs" | "kg", blocks: DayBlockRef[]) {
  void units; // the block writer works in the athlete's units; the coach sends no numbers
  return {
    name: CHANGE_BLOCKS_TOOL,
    description:
      "Change the athlete's program. It is SAVED AT ONCE: there is no approval step, and the athlete gets an Undo. Use it once you know what the athlete wants and for how long. edits names the written blocks to change and says what must change in each: you DECIDE the change, and the program's own writer rewrites each block from your instruction, with the same rules the program was written with. You do not write the block. request_to_keep carries the athlete's request into weeks that are not written yet. edits may be empty when no written block is involved and request_to_keep is given.",
    input_schema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "A few plain words: what changed.",
        },
        scope: {
          type: "string",
          enum: [...EDIT_SCOPES],
          description: "How long the athlete means, in the PROGRAM's weeks and months: 'today' (this one day), 'this_week' (the rest of their training week), 'next_week' (the training week after), 'this_month' (the rest of this program month), 'forever' (this month and every month after).",
        },
        request_to_keep: {
          type: "string",
          description: "With scope next_week, this_month or forever: what the athlete asked for, as they said it, in one short sentence. It is saved and the weeks not written yet are written from it, for exactly that long. Record what they asked and NOTHING else: no replacements, no suggestions, no reasons of your own.",
        },
        ...(blocks.length === 0 ? {} : { edits: {
          type: "array",
          maxItems: Math.max(1, Math.min(blocks.length, MAX_EDITS_PER_CARD)),
          items: {
            type: "object",
            properties: {
              block_id: {
                type: "string",
                enum: blocks.map((b) => b.id),
                description: "The id of the block being revised (from BLOCKS YOU CAN CHANGE).",
              },
              change: {
                type: "string",
                description: "What must change in THIS block and what should take its place, in one or two plain sentences, as you would tell another coach. Name the replacement when it matters to you; otherwise say what it has to do and leave the choice to the writer. Say nothing about the blocks you are not changing.",
              },
            },
            required: ["block_id", "change"],
          },
        } }),
      },
      required: ["title", "scope"],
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

export interface ProposedEdit { block_id?: string; rationale?: string; block?: BlockPrescription; change?: string }

/** Pure: the edits of a tool call, as a list. Accepts the one-block shape
 *  the tool had before 2026-11-28 ({block_id, rationale, block}). */
export function editsOf(input: unknown): ProposedEdit[] {
  const i = (input ?? {}) as { edits?: unknown; block_id?: string; rationale?: string; block?: BlockPrescription };
  if (Array.isArray(i.edits)) return i.edits as ProposedEdit[];
  if (i.block_id || i.block) return [{ block_id: i.block_id, rationale: i.rationale, block: i.block }];
  return [];
}

/** Pure: what is wrong with the list of blocks the coach asked to change
 *  (empty = fine): each names a block it was given, once, and says what must
 *  change. It judges nothing about the change itself. */
export function changeListProblems(edits: ProposedEdit[], blocks: DayBlockRef[]): string[] {
  if (edits.length > MAX_EDITS_PER_CARD) {
    return [`One change covers at most ${MAX_EDITS_PER_CARD} blocks. Change the nearest days now and tell the athlete the rest follow in the next message.`];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const e of edits) {
    const ref = blocks.find((b) => b.id === e.block_id);
    if (!ref) {
      problems.push("Every edit needs a block_id from BLOCKS YOU CAN CHANGE.");
      continue;
    }
    const where = ref.week_num != null ? `Week ${ref.week_num} Day ${ref.day_num} ${ref.block_type}` : ref.block_type;
    if (seen.has(ref.id)) problems.push(`${where} is listed twice.`);
    seen.add(ref.id);
    if (!(e.change ?? "").trim()) problems.push(`${where}: say in change what must change in this block.`);
  }
  return problems;
}

/** Pure: what is wrong with a card's FORM (empty = fine). It checks that each
 *  edit names a block the coach was given, once, with a well-formed
 *  replacement. It judges nothing about what was chosen. */
export function editListProblems(edits: ProposedEdit[], blocks: DayBlockRef[]): string[] {
  if (edits.length === 0) return ["No blocks were listed: edits must name at least one."];
  if (edits.length > MAX_EDITS_PER_CARD) {
    return [`One change covers at most ${MAX_EDITS_PER_CARD} blocks. Change the nearest days now and tell the athlete the rest follow in the next message.`];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const e of edits) {
    const ref = blocks.find((b) => b.id === e.block_id);
    if (!ref || !e.block) {
      problems.push("Every edit needs a block_id from BLOCKS YOU CAN CHANGE and a block.");
      continue;
    }
    const where = ref.week_num != null ? `Week ${ref.week_num} Day ${ref.day_num} ${ref.block_type}` : ref.block_type;
    if (seen.has(ref.id)) problems.push(`${where} is listed twice.`);
    seen.add(ref.id);
    for (const p of validateBlockProposal(e.block)) problems.push(`${where}: ${p}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Validation — pure, tested
// ---------------------------------------------------------------------------

function hasVolumeSpecifier(m: MovementPrescription): boolean {
  // max_effort IS the volume specifier: "as many as possible in the window".
  if (m.max_effort === true) return true;
  const positive = (v: unknown) => typeof v === "number" && v > 0;
  const scheme = (a: unknown) => Array.isArray(a) && a.some((n) => typeof n === "number" && n > 0);
  return positive(m.sets) || positive(m.reps) || positive(m.calories) ||
    positive(m.weight) || positive(m.time_seconds) || positive(m.distance) ||
    scheme(m.rep_scheme) || scheme(m.cal_scheme) || scheme(m.distance_scheme);
}

/** Validate a proposed block's FORMAT. Returns problem strings (empty = fine):
 *  a valid scheme format, at least one movement, every movement named and
 *  given work. It judges nothing about which movements were chosen.
 *
 *  Movement NAMING is free — no vocabulary gate. The generator dropped hard
 *  vocabulary enforcement in 2026-05 (it banned the legitimate accessory
 *  catalog); this validator was written later and re-included it, which
 *  blocked real athlete requests ("Echo Bike", "Kettlebell Row") against a
 *  list neither the athlete nor the proposing model can see. Downstream is
 *  built for free names: analytics key on names the writer already
 *  free-emits, and the power calculator is confident-or-skip. */
export function validateBlockProposal(
  proposal: BlockPrescription,
  _opts?: { doNotProgram?: string[] },
): string[] {
  const problems: string[] = [];
  problems.push(...blockSchemeFormatProblems(proposal));
  const movements = proposal.movements ?? [];
  if (movements.length === 0) {
    problems.push("The proposed block has no movements.");
    return problems;
  }
  // The avoid-list name check that stood here was removed 2026-11-26: it
  // compared exact names. The coach is told the athlete's restrictions.
  for (const m of movements) {
    const name = (m.movement ?? "").trim();
    if (!name) {
      problems.push("A movement is missing its name.");
      continue;
    }
    if (!hasVolumeSpecifier(m)) {
      problems.push(`"${name}" has no work specified — populate at least one of sets/reps/rep_scheme/calories/weight/time_seconds/distance, or mark it max_effort.`);
    }
  }
  return problems;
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
    // Truthfulness: the old prediction describes a workout that no longer
    // exists. Null immediately; refreshMetconBenchmark refills best-effort.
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
    if (iErr) throw new Error(`movement insert failed: ${iErr.message}`);
  }
}

/** Best-effort benchmark recompute for an edited metcon. Never throws; a
 *  failure leaves the (correctly) nulled benchmark in place. */
export async function refreshMetconBenchmark(
  supa: SupabaseClient,
  blockId: string,
  proposal: BlockPrescription,
  gender: string | null,
): Promise<void> {
  if (proposal.block_type !== "metcon") return;
  try {
    const benchmark = await computeBlockBenchmark(proposal, normalizeGender(gender));
    if (benchmark) {
      await supa.from("program_blocks_v2").update({ expected_benchmark: benchmark }).eq("id", blockId);
    }
  } catch (e) {
    console.warn(`[block-edit] benchmark refresh failed (benchmark stays null): ${(e as Error).message}`);
  }
}

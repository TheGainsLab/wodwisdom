/**
 * program-review.ts — a member's program month in review (founder, 2026-12-08).
 *
 * Code only: no AI reads or writes any of it. It is what the member logged in
 * one finished month of their program, counted from their own logs, and it is
 * worked out each time it is opened. Nothing is saved, so a workout logged
 * late for that month shows the next time they look.
 *
 * The rules, all the founder's:
 *   - Only what they did. A day, a block or a result that was not logged is
 *     not shown, and nothing says it is missing.
 *   - No comparison with another month.
 *   - A day is trained by the one rule (day-trained.ts).
 *   - A percentage of max is of the max saved on their profile, for the lift
 *     the written movement counts toward (lift-key.ts). No max, no percentage.
 *   - A note belongs to the block it was typed on. It is shown under a lift
 *     only when the strength block held that one lift; otherwise it is listed
 *     with the block's notes, beside the movements done in it that day.
 *   - A metcon is shown only when a result was logged. Done as written, its
 *     lines are the written ones; modified, they are what the member logged.
 *
 * It replaces the AI month in review, which told members counts of what was
 * written for them as if they had logged it.
 */
import { unitsOnFile } from "./units-on-file.ts";
import { doneSetGroups, setWasDone } from "./logged-block-summary.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { ActivityRow } from "./athlete-activities.ts";
import { type DayLog, trainedDayLogs } from "./day-trained.ts";
import { liftKeyOf } from "./lift-key.ts";
import {
  type DayBlockRows,
  type ProgramDayRow,
  type ProfileRow,
  pullDayBlocks,
  pullOutsideTraining,
  pullProfileRow,
  pullProgram,
  pullTrainedRows,
  type TrainedRows,
} from "./member-record.ts";
import type { WorkoutLogBlockRow, WorkoutLogEntryRow } from "./training-history.ts";
import { BLOCK_COLUMNS, formatMovement, MOVEMENT_COLUMNS, type MovementRow } from "./v3-workout-prose.ts";

// ── What the page is given ───────────────────────────────────────────────────

/** One line of a session: the sets of one size at one weight. */
export interface ReviewSetLine {
  /** "5×3", "3×20 m", "2×30 s". */
  what: string;
  /** "225 lbs", or "" when no weight was logged. */
  weight: string;
  /** "85% of max", or "" (no saved max for the lift, or no weight). */
  pct: string;
}

export interface ReviewSession {
  date: string;
  lines: ReviewSetLine[];
  /** The effort the member gave, 1 to 10, or null. */
  effort: number | null;
  /** The block's note, when it is plainly about this movement. */
  note: string | null;
}

export interface ReviewItem {
  name: string;
  sessions: ReviewSession[];
  /** Skills only: the month's total, in the unit logged ("60 reps · 40 m"). */
  total: string | null;
}

export interface ReviewNote {
  date: string;
  /** The movements done in that block that day. */
  movements: string[];
  note: string;
}

export interface ReviewBlock {
  /** Most-trained first. */
  items: ReviewItem[];
  notes: ReviewNote[];
}

export interface ReviewMetcon {
  date: string;
  /** The written format ("AMRAP 12"), or "Metcon". */
  format: string;
  /** The workout: as written when done as written, as logged when modified. */
  lines: string[];
  result: string;
  capped: boolean;
  effort: number | null;
  rx: boolean;
  note: string | null;
}

export interface ReviewOutside {
  date: string;
  text: string;
  minutes: number | null;
}

export interface ProgramReview {
  month: number;
  /** The first and last date trained in the month, or null. */
  from: string | null;
  to: string | null;
  attendance: {
    trained: number;
    written: number;
    weeks: Array<{ week: number; days: Array<{ day: number; trained: boolean }> }>;
  };
  strength: ReviewBlock;
  accessory: ReviewBlock;
  skills: ReviewBlock;
  metcons: ReviewMetcon[];
  outside: ReviewOutside[];
  /** Every count the page shows beside a list, counted here (build 20). */
  counts: {
    /** Days trained in each week, by week number. */
    weeks: Record<string, number>;
    strength: ReviewBlockCounts;
    accessory: ReviewBlockCounts;
    skills: ReviewBlockCounts;
    metcons: number;
    outside: number;
  };
}

export interface ReviewBlockCounts {
  items: number;
  notes: number;
  /** Sessions per lift, movement or skill, by its name. */
  sessions: Record<string, number>;
}

function blockCounts(b: ReviewBlock): ReviewBlockCounts {
  return { items: b.items.length, notes: b.notes.length, sessions: Object.fromEntries(b.items.map((i) => [i.name, i.sessions.length])) };
}

// ── The counting ─────────────────────────────────────────────────────────────

export interface ProgramReviewInput {
  month: number;
  /** Every day of the member's program. */
  days: ProgramDayRow[];
  /** The logs of this month's days, with their saved blocks and sets. */
  trained: TrainedRows;
  /** The written blocks and movements of this month's days. */
  dayBlocks: DayBlockRows;
  profile: ProfileRow | null;
  activities: ActivityRow[];
}

const num = (n: number): string => String(Math.round(n * 100) / 100);

/** The sets that were done: one marked not done, or skipped, is left out. */
function done(entries: WorkoutLogEntryRow[]): WorkoutLogEntryRow[] {
  return entries
    .filter(setWasDone)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.set_number ?? 0) - (b.set_number ?? 0));
}

/** The movements of one block, in the order logged, each with its sets. */
function byMovement(entries: WorkoutLogEntryRow[]): Map<string, WorkoutLogEntryRow[]> {
  const out = new Map<string, WorkoutLogEntryRow[]>();
  for (const e of entries) out.set(e.movement, [...(out.get(e.movement) ?? []), e]);
  return out;
}

/** The saved max for each profile lift, as a number. */
function maxesOf(profile: ProfileRow | null): Map<string, number> {
  const out = new Map<string, number>();
  const lifts = profile?.lifts;
  if (!lifts || typeof lifts !== "object") return out;
  for (const [k, v] of Object.entries(lifts as Record<string, unknown>)) {
    const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
    if (Number.isFinite(n) && n > 0) out.set(k, n);
  }
  return out;
}

interface Totals { reps: number; distance: Map<string, number>; seconds: number }

function totalLabel(sessions: Array<{ totals: Totals }>): string | null {
  let reps = 0, seconds = 0;
  const distance = new Map<string, number>();
  for (const s of sessions) {
    reps += s.totals.reps;
    seconds += s.totals.seconds;
    for (const [u, n] of s.totals.distance) distance.set(u, (distance.get(u) ?? 0) + n);
  }
  const parts: string[] = [];
  if (reps > 0) parts.push(`${num(reps)} reps`);
  for (const [u, n] of distance) parts.push(u ? `${num(n)} ${u}` : num(n));
  if (seconds > 0) parts.push(`${num(seconds)} s`);
  return parts.length ? parts.join(" · ") : null;
}

/** A logged set as a written movement, for the one line formatter. */
function entryAsMovement(e: WorkoutLogEntryRow): MovementRow {
  return {
    block_id: e.block_id ?? "",
    movement: e.movement,
    sets: e.sets != null && e.sets > 1 ? e.sets : null,
    reps: e.reps_completed ?? e.reps,
    rep_scheme: null,
    calories: e.calories,
    weight: e.weight,
    // A logged set keeps its unit when no weight was entered: the unit alone
    // is not a line the member reads.
    weight_unit: e.weight != null ? e.weight_unit ?? null : null,
    rpe: null,
    time_seconds: e.hold_seconds,
    distance: e.distance,
    distance_unit: e.distance != null ? e.distance_unit : null,
    scaling_note: null,
    sort_order: e.sort_order ?? 0,
  };
}

/** Pure: the month in review, from the rows. */
export function programReview(input: ProgramReviewInput): ProgramReview {
  const { month } = input;
  // The member's unit as saved. With none, a weight that carries no unit of
  // its own is shown as the number alone (D109).
  const units: string = unitsOnFile(input.profile?.units) ?? "";
  const maxes = maxesOf(input.profile);

  const monthDays = input.days.filter((d) => (d.month_number ?? 1) === month);
  const dayOf = new Map(monthDays.map((d) => [d.id, d]));
  const written = monthDays.filter((d) => d.status !== "outline");

  // The log that makes each day trained (the one rule).
  const trainedBy = trainedDayLogs(input.trained.logs.filter((l) => dayOf.has(l.source_id)), input.trained.savedBlocks);
  const logs = new Map<string, DayLog>([...trainedBy.values()].map((l) => [l.id, l]));
  const trainedDay = new Set([...trainedBy.keys()]);
  const dateOf = (b: { log_id: string }) => logs.get(b.log_id)?.workout_date ?? "";

  const blocks = input.trained.blocks
    .filter((b) => logs.has(b.log_id))
    .sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || a.sort_order - b.sort_order);
  const entriesOf = new Map<string, WorkoutLogEntryRow[]>();
  for (const e of done(input.trained.entries)) {
    if (e.block_id) entriesOf.set(e.block_id, [...(entriesOf.get(e.block_id) ?? []), e]);
  }

  // The written movements of each day: which lift a logged movement counts
  // toward is the written movement's own tag, found by its name on that day.
  const writtenBlocks = input.dayBlocks.blocks as Array<{ id: string; program_workout_id: string; block_type: string; block_label: string | null; block_scheme: string | null; sort_order: number }>;
  const writtenMoves = input.dayBlocks.movements as Array<MovementRow & { counts_toward?: string | null }>;
  const movesOfBlock = new Map<string, Array<MovementRow & { counts_toward?: string | null }>>();
  for (const m of writtenMoves) movesOfBlock.set(m.block_id, [...(movesOfBlock.get(m.block_id) ?? []), m]);
  const liftOnDay = new Map<string, string>();
  for (const b of writtenBlocks) {
    for (const m of movesOfBlock.get(b.id) ?? []) {
      const key = liftKeyOf(m);
      if (key) liftOnDay.set(`${b.program_workout_id}|${m.movement.trim()}`, key);
    }
  }

  const block = (type: "strength" | "accessory" | "skills"): ReviewBlock => {
    const items = new Map<string, Array<ReviewSession & { totals: Totals }>>();
    const notes: ReviewNote[] = [];
    for (const b of blocks.filter((x) => x.block_type === type)) {
      const moves = byMovement(entriesOf.get(b.id) ?? []);
      const names = [...moves.keys()];
      const noteHere = (b.notes ?? "").trim();
      // A strength block that held one lift: the note is about that lift.
      const noteUnderLift = type === "strength" && names.length === 1;
      if (noteHere && names.length > 0 && !noteUnderLift) notes.push({ date: dateOf(b), movements: names, note: noteHere });
      const dayId = logs.get(b.log_id)?.source_id ?? "";
      for (const [name, rows] of moves) {
        const totals: Totals = { reps: 0, distance: new Map(), seconds: 0 };
        // The sets, grouped by the one summary (logged-block-summary.ts):
        // identical neighbours are one line, sets that differ each have their
        // own, in the order logged. Effort is shown on its own, below.
        const groups = doneSetGroups(rows, units, { rpe: false });
        for (const g of groups) {
          if (g.reps) totals.reps += g.reps * g.n;
          else if (g.distance) { const u = g.distance_unit ?? ""; totals.distance.set(u, (totals.distance.get(u) ?? 0) + g.distance * g.n); }
          else if (g.hold_seconds) totals.seconds += g.hold_seconds * g.n;
        }
        const max = type === "strength" ? maxes.get(liftOnDay.get(`${dayId}|${name.trim()}`) ?? "") : undefined;
        const lines: ReviewSetLine[] = groups.map((g) => ({
          what: g.reps ? `${g.n}×${g.reps}`
            : g.distance ? `${g.n}×${num(g.distance)}${g.distance_unit ? ` ${g.distance_unit}` : ""}`
            : g.hold_seconds ? `${g.n}×${g.hold_seconds} s`
            : `${g.n} set${g.n === 1 ? "" : "s"}`,
          weight: g.weight ? `${num(g.weight)} ${g.unit}` : "",
          pct: g.weight && max && g.unit === units ? `${Math.round((100 * g.weight) / max)}% of max` : "",
        }));
        const rpes = rows.map((r) => r.rpe).filter((r): r is number => r != null);
        const effort = b.rpe ?? (rpes.length ? Math.round(rpes.reduce((a, c) => a + c, 0) / rpes.length) : null);
        items.set(name, [...(items.get(name) ?? []), {
          date: dateOf(b),
          lines,
          effort: type === "skills" ? null : effort,
          note: noteUnderLift && noteHere ? noteHere : null,
          totals,
        }]);
      }
    }
    return {
      items: [...items.entries()]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([name, sessions]) => ({
          name,
          total: type === "skills" ? totalLabel(sessions) : null,
          sessions: sessions.map(({ totals: _t, ...s }) => s),
        })),
      notes,
    };
  };

  // Metcons: only those with a result.
  const metcons: ReviewMetcon[] = [];
  for (const b of blocks.filter((x) => x.block_type === "metcon" && (x.score ?? "").trim() !== "")) {
    const dayId = logs.get(b.log_id)?.source_id ?? "";
    const dayMetcons = writtenBlocks.filter((w) => w.program_workout_id === dayId && w.block_type === "metcon");
    // The written metcon with the logged one's label. With no such label,
    // the day's only written metcon; where the day has more than one, which
    // it was is not on file and none is picked (it was: the first).
    const writtenBlock = dayMetcons.find((w) => (w.block_label ?? "") === (b.block_label ?? "")) ?? (dayMetcons.length === 1 ? dayMetcons[0] : null);
    const asWritten = b.rx === true && writtenBlock != null;
    metcons.push({
      date: dateOf(b),
      format: (writtenBlock?.block_scheme ?? "").trim() || "Metcon",
      lines: asWritten
        ? (movesOfBlock.get(writtenBlock!.id) ?? []).map(formatMovement)
        : (entriesOf.get(b.id) ?? []).map((e) => formatMovement(entryAsMovement(e))),
      result: (b.score ?? "").trim(),
      capped: b.capped === true,
      effort: b.rpe ?? null,
      rx: b.rx === true,
      note: (b.notes ?? "").trim() || null,
    });
  }

  const dates = [...logs.values()].map((l) => l.workout_date ?? "").filter(Boolean).sort();
  const from = dates[0] ?? null;
  const to = dates[dates.length - 1] ?? null;
  const outside: ReviewOutside[] = from && to
    ? input.activities
      .filter((a) => a.date >= from && a.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((a) => ({ date: a.date, text: (a.raw_text ?? "").trim() || (a.activity_type ?? ""), minutes: a.duration_minutes ?? null }))
      .filter((a) => a.text !== "")
    : [];

  const weekNums = [...new Set(written.map((d) => d.week_num))].sort((a, b) => a - b);
  const strength = block("strength"), accessory = block("accessory"), skills = block("skills");
  return {
    month,
    from,
    to,
    attendance: {
      trained: written.filter((d) => trainedDay.has(d.id)).length,
      written: written.length,
      weeks: weekNums.map((week) => ({
        week,
        days: written.filter((d) => d.week_num === week).sort((a, b) => a.day_num - b.day_num)
          .map((d) => ({ day: d.day_num, trained: trainedDay.has(d.id) })),
      })),
    },
    strength,
    accessory,
    skills,
    metcons,
    outside,
    counts: {
      weeks: Object.fromEntries(weekNums.map((week) => [String(week), written.filter((d) => d.week_num === week && trainedDay.has(d.id)).length])),
      strength: blockCounts(strength),
      accessory: blockCounts(accessory),
      skills: blockCounts(skills),
      metcons: metcons.length,
      outside: outside.length,
    },
  };
}

// ── Which months have a review ───────────────────────────────────────────────

/** Pure: the finished months of a program. A month is finished once a later
 *  month has been built. */
export function finishedMonths(days: ProgramDayRow[]): number[] {
  const months = [...new Set(days.map((d) => d.month_number ?? 1))].sort((a, b) => a - b);
  return months.slice(0, -1);
}

export interface ProgramReviewListing { month: number; from: string; to: string; trained: number }

/** Pure: the finished months in which a day was trained, newest first. A
 *  month in which nothing was logged has nothing to review and is not listed. */
export function programReviewList(days: ProgramDayRow[], trained: Pick<TrainedRows, "logs" | "savedBlocks">): ProgramReviewListing[] {
  const finished = new Set(finishedMonths(days));
  const monthOf = new Map(days.filter((d) => d.status !== "outline").map((d) => [d.id, d.month_number ?? 1]));
  const byMonth = new Map<number, string[]>();
  for (const [dayId, log] of trainedDayLogs(trained.logs, trained.savedBlocks)) {
    const m = monthOf.get(dayId);
    if (m == null || !finished.has(m)) continue;
    byMonth.set(m, [...(byMonth.get(m) ?? []), log.workout_date ?? ""]);
  }
  return [...byMonth.entries()]
    .map(([month, dates]) => {
      const sorted = dates.filter(Boolean).sort();
      return { month, from: sorted[0] ?? "", to: sorted[sorted.length - 1] ?? "", trained: dates.length };
    })
    .sort((a, b) => b.month - a.month);
}

// ── The reads ────────────────────────────────────────────────────────────────

/** The member's finished program months that have a review. */
export async function loadProgramReviewList(supa: SupabaseClient, userId: string): Promise<ProgramReviewListing[]> {
  const { days } = await pullProgram(supa, userId);
  const finished = new Set(finishedMonths(days));
  const ids = days.filter((d) => finished.has(d.month_number ?? 1) && d.status !== "outline").map((d) => d.id);
  return programReviewList(days, await pullTrainedRows(supa, userId, ids));
}

/** One finished month in review, or null when that month is not finished. */
export async function loadProgramReview(supa: SupabaseClient, userId: string, month: number): Promise<ProgramReview | null> {
  const { days } = await pullProgram(supa, userId);
  if (!finishedMonths(days).includes(month)) return null;
  const ids = days.filter((d) => (d.month_number ?? 1) === month && d.status !== "outline").map((d) => d.id);
  const [trained, dayBlocks, profile, outside] = await Promise.all([
    pullTrainedRows(supa, userId, ids, ids),
    pullDayBlocks(supa, ids, BLOCK_COLUMNS, MOVEMENT_COLUMNS),
    pullProfileRow(supa, userId),
    pullOutsideTraining(supa, userId),
  ]);
  return programReview({ month, days, trained, dayBlocks, profile, activities: outside.activities });
}

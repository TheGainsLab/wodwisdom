/**
 * The Training Log's Overview and its add-training list, worked out once
 * (stage 4c-2).
 *
 * Overview: sessions done (all time and the last 30 days), each recent
 * program's days and logged blocks by kind, and the last 7 days (sessions,
 * blocks by kind, heaviest strength set).
 *
 * The count tiles came from a database function the page called
 * (my_training_counts); the rule here is that function's, unchanged, except
 * that the last 30 days are counted from the member's own date instead of
 * the UTC date. The last 7 days were worked out in the browser from the
 * newest 200 logs, by the session's date; here every log is read and a block
 * counts on the date it was done, as on the calendar (D40, 2026-12-17).
 *
 * Add-training list: a written day of a live program can be put on the
 * calendar until it is trained (anything logged on it: D16) or is already on
 * the calendar. The page dropped a day only when its log was stored as
 * finished.
 *
 * Pure: no database.
 */

import { LB_PER_KG } from "./units.ts";
import { blockHasWork, TRAINED_LOG_STATUSES, trainedDayLogs } from "./day-trained-rule.ts";
import { countsTowardDay } from "./day-block-count.ts";

const LBS_PER_KG = LB_PER_KG;

export interface OverviewLog { id: string; source_id: string | null; workout_date: string; status: string | null }
export interface OverviewBlock {
  id: string;
  log_id: string;
  block_type: string | null;
  score: string | null;
  rx: boolean | null;
  rpe: number | null;
  performed_date: string | null;
  sets_logged: number;
}
export interface OverviewProgramRow { id: string; name: string | null; created_at: string }
export interface LoggedWeight { block_id: string; movement: string; weight: number | null; weight_unit: string | null }

export interface OverviewCounts {
  total: number;
  last30: number;
  program: { total: number; last30: number };
  engine: { total: number; last30: number };
}
export interface OverviewProgram {
  id: string; name: string | null; created_at: string; days_trained: number;
  strength_blocks: number; metcon_blocks: number; skills_blocks: number; accessory_blocks: number;
}
export interface TopSet { movement: string; weight: number; unit: string; date: string }
export interface OverviewAnswer {
  counts: OverviewCounts;
  /** The member's three newest programs. */
  programs: OverviewProgram[];
  /** block_types: most logged first, then by name. */
  last7: { sessions: number; block_types: Array<{ kind: string; count: number }>; top_set: TopSet | null };
}

/** "YYYY-MM-DD" moved by whole days. */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

interface Worked { block: OverviewBlock; log: OverviewLog; day: string }

/** The saved blocks with work in them, each with the date it was done on. */
function workedBlocks(logs: readonly OverviewLog[], blocks: readonly OverviewBlock[]): Worked[] {
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const logById = new Map(logs.filter((l) => statuses.includes(l.status ?? "")).map((l) => [l.id, l]));
  const out: Worked[] = [];
  for (const b of blocks) {
    const log = logById.get(b.log_id);
    if (log && blockHasWork(b)) out.push({ block: b, log, day: b.performed_date || log.workout_date });
  }
  return out;
}

/** The strength blocks done in the last 7 days: the sets of these are what
 *  the heaviest-set line is read from. */
export function last7StrengthBlockIds(logs: readonly OverviewLog[], blocks: readonly OverviewBlock[], today: string): string[] {
  const from = shiftDate(today, -7);
  return workedBlocks(logs, blocks).filter((w) => w.block.block_type === "strength" && w.day >= from).map((w) => w.block.id);
}

export function overviewAnswer(input: {
  logs: readonly OverviewLog[];
  blocks: readonly OverviewBlock[];
  /** The date of each completed Engine session. */
  engineDates: readonly string[];
  /** Every program of the member. */
  programs: readonly OverviewProgramRow[];
  /** The stored program days the logs point at, with their program. */
  days: ReadonlyArray<{ id: string; program_id: string }>;
  /** The logged sets (a set marked not done left out) of the strength blocks
   *  done in the last 7 days. */
  weights: readonly LoggedWeight[];
  /** The member's own date today. */
  today: string;
}): OverviewAnswer {
  const worked = workedBlocks(input.logs, input.blocks);
  const from30 = shiftDate(input.today, -30);
  const from7 = shiftDate(input.today, -7);

  // A program day trained counts once, on the last date work was done on it.
  // A log with no program day counts as its own day. A finished log with no
  // saved blocks (the oldest kind) counts on its date.
  const dayOf = new Map<string, string>();
  const put = (key: string, day: string) => { if ((dayOf.get(key) ?? "") < day) dayOf.set(key, day); };
  for (const w of worked) put(w.log.source_id ?? `log:${w.log.id}`, w.day);
  const hasBlocks = new Set(input.blocks.map((b) => b.log_id));
  for (const l of input.logs) if (l.status === "completed" && !hasBlocks.has(l.id)) put(l.source_id ?? `log:${l.id}`, l.workout_date);
  const programDays = [...dayOf.values()];
  const program = { total: programDays.length, last30: programDays.filter((d) => d >= from30).length };
  const engine = { total: input.engineDates.length, last30: input.engineDates.filter((d) => d >= from30).length };

  const programOfDay = new Map(input.days.map((d) => [d.id, d.program_id]));
  const newest = input.programs.slice().sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 3);
  const programs = newest.map((p) => {
    const mine = worked.filter((w) => w.log.source_id != null && programOfDay.get(w.log.source_id) === p.id);
    const count = (kind: string) => mine.filter((w) => w.block.block_type === kind).length;
    return {
      id: p.id, name: p.name, created_at: p.created_at,
      days_trained: new Set(mine.map((w) => w.log.source_id)).size,
      strength_blocks: count("strength"), metcon_blocks: count("metcon"), skills_blocks: count("skills"), accessory_blocks: count("accessory"),
    };
  });

  const recent = worked.filter((w) => w.day >= from7);
  const byKind = new Map<string, number>();
  for (const w of recent) {
    const kind = w.block.block_type;
    if (kind == null || !countsTowardDay(kind)) continue;
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  }
  const block_types = [...byKind].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  // Heaviest logged strength set of the last 7 days, compared in pounds and
  // shown in the unit it was logged in. Equal weights: the later date, then
  // the movement's name.
  const dayOfBlock = new Map(recent.filter((w) => w.block.block_type === "strength").map((w) => [w.block.id, w.day]));
  let top: (TopSet & { lbs: number }) | null = null;
  for (const s of input.weights) {
    const date = dayOfBlock.get(s.block_id);
    if (!date || s.weight == null || !(s.weight > 0)) continue;
    const unit = s.weight_unit === "kg" ? "kg" : "lbs";
    const lbs = unit === "kg" ? s.weight * LBS_PER_KG : s.weight;
    const better = !top || lbs > top.lbs || (lbs === top.lbs && (date > top.date || (date === top.date && s.movement < top.movement)));
    if (better) top = { movement: s.movement, weight: s.weight, unit: s.weight_unit ?? "lbs", date, lbs };
  }

  return {
    counts: { total: program.total + engine.total, last30: program.last30 + engine.last30, program, engine },
    programs,
    last7: {
      sessions: new Set(recent.map((w) => w.log.id)).size,
      block_types,
      top_set: top ? { movement: top.movement, weight: top.weight, unit: top.unit, date: top.date } : null,
    },
  };
}

// ── The add-training list ────────────────────────────────────────────────────

export interface PoolDayRow { id: string; program_id: string; week_num: number; day_num: number; sort_order: number | null; status: string | null }
export interface PoolBlockRow {
  program_workout_id: string;
  block_type: string | null;
  block_label: string | null;
  block_scheme: string | null;
  sort_order: number;
  movements: Array<{ movement: string; sort_order: number }>;
}
export interface PoolDay { id: string; program_id: string; program_name: string; week_num: number; day_num: number; summary: string }
export interface PoolAnswer {
  /** The member's live programs, newest first. */
  programs: Array<{ id: string; name: string }>;
  /** The program days that can be put on the calendar, in program order. */
  program_days: PoolDay[];
  /** Completed Engine sessions per Engine day number. */
  engine_done: Record<string, number>;
  /** The Engine days already on the calendar. */
  engine_scheduled_ids: string[];
  /** The Engine days that can be put on the calendar: the days of their
   *  program in the months unlocked for them, less the ones already on it,
   *  in program order, each with how many times it has been done. Empty when
   *  they are on no Engine program, or no unlocked month is saved for them
   *  (a missing number is locked, as on the Engine day screen). */
  engine_days: Array<{ id: string; position: number; day_number: number; month: number; day_type: string; done: number }>;
}

/** What a day holds, in a line: its strength lift and its metcon. */
function daySummary(blocks: PoolBlockRow[]): string {
  const first = (kind: string) => blocks.filter((b) => b.block_type === kind).sort((a, b) => a.sort_order - b.sort_order)[0];
  const strength = first("strength");
  const metcon = first("metcon");
  const lift = strength?.movements.slice().sort((a, b) => a.sort_order - b.sort_order)[0]?.movement ?? strength?.block_label ?? undefined;
  const piece = metcon?.block_label || metcon?.block_scheme || undefined;
  return [lift, piece].filter(Boolean).join(" · ");
}

export function poolAnswer(input: {
  /** The member's programs that are not archived. */
  programs: ReadonlyArray<{ id: string; name: string | null; created_at: string }>;
  /** The days of those programs. */
  days: readonly PoolDayRow[];
  logs: readonly OverviewLog[];
  blocks: readonly OverviewBlock[];
  /** The written blocks of those days. */
  written: readonly PoolBlockRow[];
  scheduledDayIds: readonly string[];
  scheduledEngineIds: readonly string[];
  /** The Engine day number of each completed Engine session. */
  engineDayNumbers: ReadonlyArray<number | null>;
  /** Their Engine program's days, the catalog days those serve, and the
   *  months unlocked for them as saved. */
  engine?: {
    days: ReadonlyArray<{ program_sequence_order: number; engine_workout_day_number: number | null; month: number | null }>;
    catalog: ReadonlyArray<{ id: string; day_number: number; day_type: string }>;
    monthsUnlocked: number | null;
  } | null;
}): PoolAnswer {
  const programs = input.programs.slice().sort((a, b) => b.created_at.localeCompare(a.created_at)).map((p) => ({ id: p.id, name: p.name ?? "Program" }));
  const nameOf = new Map(programs.map((p) => [p.id, p.name]));
  const trained = trainedDayLogs(
    input.logs.filter((l): l is OverviewLog & { source_id: string } => l.source_id != null),
    input.blocks.map((b) => ({ log_id: b.log_id, block_type: b.block_type, score: b.score, sets_logged: b.sets_logged, rx: b.rx, rpe: b.rpe })),
  );
  const scheduled = new Set(input.scheduledDayIds);
  const writtenByDay = new Map<string, PoolBlockRow[]>();
  for (const w of input.written) {
    const list = writtenByDay.get(w.program_workout_id) ?? [];
    list.push(w);
    writtenByDay.set(w.program_workout_id, list);
  }
  const program_days = input.days
    // An outline row is a week not written yet: not a day that can be done.
    .filter((d) => nameOf.has(d.program_id) && d.status !== "outline" && !trained.has(d.id) && !scheduled.has(d.id))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((d) => ({ id: d.id, program_id: d.program_id, program_name: nameOf.get(d.program_id) as string, week_num: d.week_num, day_num: d.day_num, summary: daySummary(writtenByDay.get(d.id) ?? []) }));

  const engine_done: Record<string, number> = {};
  for (const n of input.engineDayNumbers) if (n != null) engine_done[String(n)] = (engine_done[String(n)] ?? 0) + 1;
  const onCalendar = new Set(input.scheduledEngineIds);
  const catalogDay = new Map((input.engine?.catalog ?? []).map((w) => [w.day_number, w]));
  const unlocked = input.engine?.monthsUnlocked ?? null;
  const engine_days: PoolAnswer["engine_days"] = [];
  for (const d of (input.engine?.days ?? []).slice().sort((a, b) => a.program_sequence_order - b.program_sequence_order)) {
    const w = d.engine_workout_day_number != null ? catalogDay.get(d.engine_workout_day_number) : undefined;
    if (!w || d.month == null || unlocked == null || d.month > unlocked || onCalendar.has(w.id)) continue;
    engine_days.push({ id: w.id, position: d.program_sequence_order, day_number: w.day_number, month: d.month, day_type: w.day_type, done: engine_done[String(w.day_number)] ?? 0 });
  }
  return { programs, program_days, engine_done, engine_scheduled_ids: [...onCalendar], engine_days };
}

// ── The program list's counts (build 20) ─────────────────────────────────────

export interface ProgramCounts {
  id: string;
  /** Written days in the whole program. A day still in outline (a week not written yet) is not a workout. */
  workouts: number;
  /** Every month the program has a row in, in order, with its written days. */
  months: Array<{ month: number; workouts: number }>;
}

/** How many workouts each program holds, in all and per month. Counted here;
 *  the program list page used to count the rows itself. */
export function programCounts(
  programIds: readonly string[],
  days: ReadonlyArray<{ program_id: string; month_number: number | null; status: string | null }>,
): ProgramCounts[] {
  return programIds.map((id) => {
    const mine = days.filter((d) => d.program_id === id);
    const byMonth = new Map<number, number>();
    for (const d of mine) {
      // A day saved with no month is in no month (none exists today).
      const month = d.month_number;
      if (month == null) continue;
      byMonth.set(month, (byMonth.get(month) ?? 0) + (d.status === "outline" ? 0 : 1));
    }
    return {
      id,
      workouts: mine.filter((d) => d.status !== "outline").length,
      months: [...byMonth.entries()].sort((x, y) => x[0] - y[0]).map(([month, workouts]) => ({ month, workouts })),
    };
  });
}

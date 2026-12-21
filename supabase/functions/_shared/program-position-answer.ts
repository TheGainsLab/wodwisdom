/**
 * program-position-answer.ts — where a member stands in a program, finished
 * (stage 4a). PURE: no database, no clock of its own.
 *
 * The program page, the day page and Home used to work these out in the
 * browser, each from its own reads: which days are trained, the next day, the
 * running week numbers, "x/N logged", when the next week arrives, the
 * in-progress badges, and which weeks carry a "tell your coach" box. They are
 * worked out here once and the pages draw the answer.
 *
 * The rules are the ones the pages used:
 *  - a day is trained by the day-trained rule (day-trained-rule.ts): a log in
 *    progress or finished with a block in which work was done. On an older
 *    (non-v3) program a finished log with no saved blocks counts too: it is a
 *    prose log, with no sets to read.
 *  - the next day (founder, 2026-12-16): the first day not trained in the
 *    week the member is in, and once that week is done, the first day not
 *    trained after it. The week they are in is the one holding the furthest
 *    day they have trained. A day left behind in an earlier week stays on
 *    the page as not done; it is not offered as next. With nothing trained,
 *    next is the first written day.
 *  - a week's running number is (month − 1) × 4 + its week in the month. It
 *    is the one number every page shows for a week (founder, 2026-12-16).
 *  - an unwritten week is written when every day of the week before is
 *    logged, or 7 × (week − 1) days after the month was built, and is on the
 *    page within the hour after (weekly-fill.ts has the rule itself).
 */

import { noteReadBy } from "./note-readers.ts";
import { countsTowardDay } from "./day-block-count.ts";
import { type SavedBlock, TRAINED_LOG_STATUSES, trainedDayLogs } from "./day-trained-rule.ts";

export interface PositionDay {
  id: string;
  month_number?: number | null;
  week_num: number;
  day_num: number;
  status?: string | null;
}
export interface PositionLog { id: string; source_id: string | null; status: string | null; created_at?: string | null }
export interface PositionNote { week_num?: number | null; program_id?: string | null; expires_at?: string | null }
export interface PositionNextBlock { block_type: string; block_scheme: string | null; movements: string[] }

export interface PositionInput {
  program: { id: string; program_version?: string | null; generated_months?: number | null; archived_at?: string | null };
  days: PositionDay[];
  /** Every log of the member on these days. */
  logs: PositionLog[];
  /** Every saved block of the logs that are in progress or finished. */
  savedBlocks: SavedBlock[];
  /** One entry per written block of each day with a log in progress: its day and kind. */
  writtenBlocks: Array<{ program_workout_id: string; block_type: string | null }>;
  /** When each month was built (program_month_skeletons.created_at). */
  monthStarts: Array<{ month_number: number; created_at: string | null; retry_at?: string | null }>;
  /** The member's program job still running, if one is, with the week (and
   *  month) it is writing when it is a week job. */
  job: { job_id: string; week: number | null; month: number | null } | null;
  /** Every note of the member's; the ones past their expiry are left out here. */
  notes: PositionNote[];
  /** Who reads a "tell your coach" note for this member: their Engine access and whether AI Sequencing is on. */
  noteReaders?: { hasEngine: boolean; aiSequencing: boolean };
  /** Given the next day's id, its written blocks in order (for the one-line summary). */
  nextBlocks?: (dayId: string) => PositionNextBlock[];
  now: Date;
}

/** A sentence about when a week arrives. `text` holds "{date}" where the date
 *  goes; `by` is that moment. The page writes the date in the member's own
 *  language and time zone, which only their device knows. */
/** The Home card for a member with nothing next. Earlier days left untrained:
 *  it does not say every day is logged. No week left to write: it says
 *  nothing about a next week. */
export function upToDateCard(daysLeftBehind: number, weekStillToWrite: boolean): { title: string; body: string } {
  const first = daysLeftBehind > 0 ? "You have trained to the end of what is written." : "Every written day has training logged.";
  return { title: "You're up to date", body: weekStillToWrite ? `${first} Your next week is written from what you logged and what you tell your coach.` : first };
}

export interface Arrival { text: string; by: string | null }

export interface PositionAnswer {
  program_id: string;
  /** Days open on their own page (the current format); older programs open on the program page. */
  opens_day_page: boolean;
  archived: boolean;
  days_trained: number;
  /** Days trained in each month, for the page's month filter. */
  days_trained_by_month: Record<string, number>;
  /** "Week 1 is written", "Weeks 1 and 2 are written", "Weeks 1 to 3 are written". */
  written_weeks_line: string;
  /** The first month still has an unwritten week (the starting-point note shows). */
  first_month_unfinished: boolean;
  /** "them" when more than one week of the first month is written, else "it". */
  written_weeks_word: "them" | "it";
  /** Written days not trained in weeks before the one the member is in. */
  days_left_behind: number;
  /** The next day, or null when nothing written is left to train from the week they are in. */
  next: { day_id: string; month: number; running_week: number; name: string; summary: string | null } | null;
  /** With nothing next: the Home card's words. The line about the next week
   *  is said only when a week is still to be written (build 20). */
  up_to_date: { title: string; body: string } | null;
  /** When the next unwritten week arrives; null when every week is written. */
  next_arrival: Arrival | null;
  writing: { job_id: string; month: number; week: number } | null;
  /** A program job of the member's is running (a week or a month being written): its id. */
  job_id: string | null;
  /** "3 notes for your coach"; null with none. */
  notes_line: string | null;
  /** Who reads a note written on this program, in words (note-readers.ts); null when it was not read. */
  notes_read_by: string | null;
  months: Array<{ month: number; logged_line: string }>;
  weeks: Array<{
    month: number;
    week: number;
    running_week: number;
    written: boolean;
    /** "3/5 logged"; "not written yet" (or "not written" on an archived program). */
    status_line: string;
    /** "2 notes"; null with none. */
    notes_line: string | null;
    /** This week carries an open "tell your coach" box. */
    notes_open: boolean;
    /** For an unwritten week: when it arrives. */
    arrival: Arrival | null;
  }>;
  days: Record<string, {
    month: number;
    running_week: number;
    trained: boolean;
    next: boolean;
    /** A log in progress on a day not yet trained: its id and the badge text. */
    in_progress: { log_id: string; badge: string } | null;
    /** "Mo 2 Wk 5 Day 3" ("Wk 2 Day 3" on a one-month program): the day page's title. */
    short_name: string;
    /** "Month 2 · Week 5 · Day 3" ("Week 2 · Day 3" on a one-month program). */
    name: string;
    /** "Week 5 · Day 3". */
    week_day: string;
  }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const monthOf = (d: { month_number?: number | null }) => d.month_number ?? 1;
/** The one number shown for a week: (month − 1) × 4 + its week in the month. */
export const runningWeek = (d: { month_number?: number | null; week_num: number }) => (monthOf(d) - 1) * 4 + (d.week_num || 1);
const order = (d: PositionDay) => (monthOf(d) * 100 + d.week_num) * 100 + d.day_num;
const isOutline = (d: PositionDay) => d.status === "outline";

/** The days with training logged. */
export function trainedDays(logs: PositionLog[], savedBlocks: SavedBlock[], opts: { proseCounts: boolean }): Set<string> {
  const dayLogs = logs
    .filter((l) => !!l.source_id)
    .map((l) => ({ id: l.id, source_id: l.source_id as string, workout_date: null, status: l.status }));
  const out = new Set(trainedDayLogs(dayLogs, savedBlocks).keys());
  if (opts.proseCounts) {
    const withBlocks = new Set(savedBlocks.map((b) => b.log_id));
    for (const l of logs) {
      if (l.source_id && l.status === "completed" && !withBlocks.has(l.id)) out.add(l.source_id);
    }
  }
  return out;
}

/**
 * The next day: the first day not trained in the week the member is in (the
 * week holding the furthest day trained), then the first day not trained
 * after that week. Null when nothing written is left from there on. A day
 * left behind in an earlier week is never next.
 */
export function nextDayOf<T extends PositionDay>(days: readonly T[], trained: ReadonlySet<string>): T | null {
  const written = days.filter((d) => !isOutline(d)).sort((a, b) => order(a) - order(b));
  let furthest: T | null = null;
  for (const d of written) if (trained.has(d.id)) furthest = d;
  const weekOf = (d: PositionDay) => monthOf(d) * 100 + d.week_num;
  const from = furthest ? weekOf(furthest) : 0;
  return written.find((d) => !trained.has(d.id) && weekOf(d) >= from) ?? null;
}

/**
 * The month the member is in (owner, 2026-12-17): the month of their next
 * day. With nothing left to train from the week they are in, the month of the
 * furthest day they have trained. With no written day at all, the newest
 * month. It comes from their logs only: no date and no schedule.
 */
export function memberMonthOf(days: readonly PositionDay[], trained: ReadonlySet<string>): number {
  const next = nextDayOf(days, trained);
  if (next) return monthOf(next);
  let furthest: PositionDay | null = null;
  for (const d of days.filter((x) => !isOutline(x)).sort((a, b) => order(a) - order(b))) if (trained.has(d.id)) furthest = d;
  if (furthest) return monthOf(furthest);
  return Math.max(1, ...days.map(monthOf));
}

/** A week as the AI is told it: the pages' running number, and for a week
 *  after the first month the month and week it is stored under, which is
 *  what a change names ("Week 6 (Month 2, Week 2)"; in Month 1, "Week 2"). */
export function weekLabel(month: number, weekInMonth: number): string {
  const running = (month - 1) * 4 + (weekInMonth || 1);
  return month > 1 ? `Week ${running} (Month ${month}, Week ${weekInMonth})` : `Week ${running}`;
}

/** Written days not trained that sit before the week the member is in. */
export function daysLeftBehind(days: readonly PositionDay[], trained: ReadonlySet<string>): number {
  const written = days.filter((d) => !isOutline(d));
  const weekOf = (d: PositionDay) => monthOf(d) * 100 + d.week_num;
  const from = Math.max(0, ...written.filter((d) => trained.has(d.id)).map(weekOf));
  return written.filter((d) => !trained.has(d.id) && weekOf(d) < from).length;
}

/** The latest moment a week is written by: the clock gate plus one hour, the
 *  interval the weekly job is meant to run at. Null when the month's build time is not known. */
export function weekWrittenBy(monthStartedAt: string | null | undefined, weekInMonth: number): Date | null {
  if (!monthStartedAt) return null;
  const start = Date.parse(monthStartedAt);
  if (!Number.isFinite(start) || !(weekInMonth >= 2)) return null;
  return new Date(start + 7 * (weekInMonth - 1) * DAY_MS + HOUR_MS);
}

// What a member is told about a week that is not written yet (D124, owner
// 2026-12-19): what the server knows, and a time only when the server has
// one. No "within the hour", no "in a few minutes": neither is measured.
// "hourly" is the weekly job's schedule, confirmed by the owner from the
// database on 2026-12-21 (weekly-programming-cron, "17 * * * *"). The
// schedule is not in this repository: if it changes, this sentence must.
export const WEEK_BEING_WRITTEN = "Being written now.";
export const WEEK_DUE_NOW = "Due now. It is written at the next hourly run.";
/** After an attempt that failed: {date} is the day the weekly job tries again (week-retry.ts). */
export const WEEK_DUE_RETRY = "Due. The last attempt to write it did not finish; it is tried again on {date}.";

/** The sentence for one unwritten week. */
export function weekArrival(f: {
  monthStartedAt: string | null | undefined;
  weekInMonth: number;
  previousWeekLabel: number;
  isNext: boolean;
  beingWritten: boolean;
  /** When the weekly job tries this month again after a failed attempt; null or absent when it is not waiting. */
  retryAt?: string | null;
  now: Date;
}): Arrival {
  if (f.beingWritten) return { text: WEEK_BEING_WRITTEN, by: null };
  const by = weekWrittenBy(f.monthStartedAt, f.weekInMonth);
  if (by && by.getTime() <= f.now.getTime()) {
    // Only the next week to be written is the one the job is trying.
    const retry = f.isNext && f.retryAt ? Date.parse(f.retryAt) : NaN;
    return Number.isFinite(retry) && retry > f.now.getTime() ? { text: WEEK_DUE_RETRY, by: new Date(retry).toISOString() } : { text: WEEK_DUE_NOW, by: null };
  }
  const iso = by ? by.toISOString() : null;
  if (f.isNext) {
    return by
      ? { text: `Written when you've logged every day of week ${f.previousWeekLabel}, or on {date} at the latest.`, by: iso }
      : { text: `Written when you've logged every day of week ${f.previousWeekLabel}.`, by: null };
  }
  return by
    ? { text: `Written after week ${f.previousWeekLabel}, on {date} at the latest.`, by: iso }
    : { text: `Written after week ${f.previousWeekLabel}.`, by: null };
}

/** The line the coach is given about the next week to be written: the same
 *  sentence the program page shows (weekArrival), with the date written out
 *  in the member's time zone. "" when every week is written, or when the
 *  month's build date was not read. The coach quotes it and works out no
 *  date of its own (owner, 2026-12-18). */
export function nextWeekLine(
  days: Array<{ month_number?: number | null; week_num: number; status?: string | null }>,
  monthStarts: Array<{ month_number: number; created_at?: string | null; retry_at?: string | null }>,
  timezone: string,
  now: Date,
): string {
  const outline = days.filter((d) => d.status === "outline");
  if (outline.length === 0) return "";
  const monthOf = (d: { month_number?: number | null }) => d.month_number ?? 1;
  const month = Math.min(...outline.map(monthOf));
  const week = Math.min(...outline.filter((d) => monthOf(d) === month).map((d) => d.week_num));
  const started = monthStarts.find((m) => m.month_number === month);
  const startedAt = started?.created_at ?? null;
  if (!startedAt) return "";
  const arrival = weekArrival({
    monthStartedAt: startedAt, weekInMonth: week, previousWeekLabel: (month - 1) * 4 + week - 1, isNext: true, beingWritten: false, retryAt: started?.retry_at ?? null, now,
  });
  let text = arrival.text;
  if (arrival.by) {
    const at = new Date(arrival.by);
    const words = (zone: string) => at.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: zone });
    let date: string;
    // Their own zone and no other (D96). With none, the date is not worked out in another zone.
    try { date = words(timezone); } catch {
      console.error("[program-position-answer] the member's time zone is not a real zone:", JSON.stringify(timezone ?? null));
      date = "a date that could not be worked out (their time zone is not on file)";
    }
    text = text.replace("{date}", date);
  }
  return `NEXT WEEK TO BE WRITTEN, ${weekLabel(month, week)}, as their program page says it: "${text}"`;
}

/** The running weeks that carry an open "tell your coach" box: the latest
 *  written week, and the earliest written week that still has a day not
 *  trained. */
export function notesWeeks(days: PositionDay[], trained: ReadonlySet<string>): Set<number> {
  const written = days.filter((d) => !isOutline(d));
  const out = new Set<number>();
  if (written.length === 0) return out;
  out.add(Math.max(...written.map(runningWeek)));
  const open = written.filter((d) => !trained.has(d.id)).map(runningWeek);
  if (open.length > 0) out.add(Math.min(...open));
  return out;
}

/** Which weeks of the first month are written, as the starting-point note says it. */
export function writtenWeeksLine(days: PositionDay[]): string {
  const weeks = [...new Set(days.filter((d) => monthOf(d) === 1 && !isOutline(d)).map((d) => d.week_num))].sort((a, b) => a - b);
  if (weeks.length <= 1) return `Week ${weeks[0] ?? 1} is written`;
  if (weeks.length === 2) return `Weeks ${weeks[0]} and ${weeks[1]} are written`;
  return `Weeks ${weeks[0]} to ${weeks[weeks.length - 1]} are written`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One line on what a day holds: "Snatch · 21-15-9 for time (8-min cap)". */
export function daySummary(blocks: PositionNextBlock[]): string | null {
  const strength = blocks.find((b) => b.block_type === "strength");
  const metcon = blocks.find((b) => b.block_type === "metcon");
  const lifts = strength ? [...new Set(strength.movements.filter(Boolean))] : [];
  return [lifts.join(" + "), metcon?.block_scheme ?? ""].filter((t) => t.trim() !== "").join(" · ") || null;
}

export function positionAnswer(input: PositionInput): PositionAnswer {
  const { program, days, logs, now } = input;
  // Only a log in progress or finished can hold training.
  const readable = new Set(logs.filter((l) => l.source_id && (TRAINED_LOG_STATUSES as readonly string[]).includes(l.status ?? "")).map((l) => l.id));
  const savedBlocks = input.savedBlocks.filter((b) => readable.has(b.log_id));
  const writing = input.job && input.job.week != null ? { job_id: input.job.job_id, month: input.job.month ?? 1, week: input.job.week } : null;
  const notes = input.notes.filter((n) => n.expires_at == null || Date.parse(n.expires_at) > now.getTime());
  const isV3 = program.program_version === "v3";
  const archived = program.archived_at != null;
  const months = program.generated_months ?? 1;
  const trained = trainedDays(logs, savedBlocks, { proseCounts: !isV3 });
  const next = nextDayOf(days, trained);

  // Logs in progress. A day opens its newest log, so with more than one the
  // badge is the newest one's.
  const savedByLog = new Map<string, number>();
  for (const b of savedBlocks) {
    if (b.block_type != null && countsTowardDay(b.block_type)) savedByLog.set(b.log_id, (savedByLog.get(b.log_id) ?? 0) + 1);
  }
  const totalByDay = new Map<string, number>();
  for (const b of input.writtenBlocks) {
    if (b.block_type != null && countsTowardDay(b.block_type)) totalByDay.set(b.program_workout_id, (totalByDay.get(b.program_workout_id) ?? 0) + 1);
  }
  const inProgress = new Map<string, PositionLog>();
  for (const l of logs) {
    if (l.status !== "in_progress" || !l.source_id) continue;
    const have = inProgress.get(l.source_id);
    if (!have || String(l.created_at ?? "") > String(have.created_at ?? "") || (String(l.created_at ?? "") === String(have.created_at ?? "") && l.id > have.id)) {
      inProgress.set(l.source_id, l);
    }
  }

  const name = (d: PositionDay) => `${months > 1 ? `Month ${monthOf(d)} · ` : ""}Week ${runningWeek(d)} · Day ${d.day_num}`;
  const shortName = (d: PositionDay) => `${months > 1 ? `Mo ${monthOf(d)} ` : ""}Wk ${runningWeek(d)} Day ${d.day_num}`;

  const dayAnswers: PositionAnswer["days"] = {};
  for (const d of days) {
    const isTrained = trained.has(d.id);
    const ip = isTrained ? undefined : inProgress.get(d.id);
    const total = isV3 ? (totalByDay.get(d.id) ?? 0) : 0;
    dayAnswers[d.id] = {
      month: monthOf(d),
      running_week: runningWeek(d),
      trained: isTrained,
      next: next?.id === d.id,
      in_progress: ip ? { log_id: ip.id, badge: total > 0 ? `${savedByLog.get(ip.id) ?? 0}/${total} blocks` : "In progress" } : null,
      short_name: shortName(d),
      name: name(d),
      week_day: `Week ${runningWeek(d)} · Day ${d.day_num}`,
    };
  }

  // When an unwritten week arrives.
  const startOf = (month: number) => input.monthStarts.find((r) => r.month_number === month)?.created_at ?? null;
  const arrivalFor = (month: number, weekInMonth: number): Arrival => {
    const lowestOutline = Math.min(...days.filter((w) => monthOf(w) === month && isOutline(w)).map((w) => w.week_num));
    return weekArrival({
      monthStartedAt: startOf(month),
      weekInMonth,
      previousWeekLabel: (month - 1) * 4 + weekInMonth - 1,
      isNext: weekInMonth === lowestOutline,
      beingWritten: writing?.month === month && writing.week === weekInMonth,
      retryAt: input.monthStarts.find((r) => r.month_number === month)?.retry_at ?? null,
      now,
    });
  };
  const outline = days.filter(isOutline);
  let next_arrival: Arrival | null = null;
  if (outline.length > 0) {
    const month = Math.min(...outline.map(monthOf));
    const week = Math.min(...outline.filter((w) => monthOf(w) === month).map((w) => w.week_num));
    next_arrival = arrivalFor(month, week);
  }

  // Months and weeks, as the page lists them.
  const openBoxes = notesWeeks(days, trained);
  const notesHere = notes.filter((n) => n.program_id == null || n.program_id === program.id);
  const monthNumbers = [...new Set(days.map(monthOf))].sort((a, b) => a - b);
  const monthAnswers: PositionAnswer["months"] = [];
  const weekAnswers: PositionAnswer["weeks"] = [];
  const byMonth: Record<string, number> = {};
  for (const month of monthNumbers) {
    const inMonth = days.filter((d) => monthOf(d) === month);
    const done = inMonth.filter((d) => trained.has(d.id)).length;
    byMonth[String(month)] = done;
    monthAnswers.push({ month, logged_line: `${done}/${inMonth.length} logged` });
    const weekNumbers = [...new Set(inMonth.map((d) => d.week_num || 1))].sort((a, b) => a - b);
    for (const week of weekNumbers) {
      const inWeek = inMonth.filter((d) => (d.week_num || 1) === week);
      const running = (month - 1) * 4 + week;
      const written = !inWeek.every(isOutline);
      const noteCount = notesHere.filter((n) => n.week_num === running).length;
      weekAnswers.push({
        month,
        week,
        running_week: running,
        written,
        status_line: written
          ? `${inWeek.filter((d) => trained.has(d.id)).length}/${inWeek.length} logged`
          : archived ? "not written" : "not written yet",
        notes_line: noteCount > 0 ? plural(noteCount, "note") : null,
        notes_open: !archived && written && openBoxes.has(running),
        arrival: written || archived ? null : arrivalFor(month, inWeek[0].week_num),
      });
    }
  }

  const leftBehind = daysLeftBehind(days, trained);
  return {
    program_id: program.id,
    opens_day_page: isV3,
    archived,
    days_trained: days.filter((d) => trained.has(d.id)).length,
    days_trained_by_month: byMonth,
    written_weeks_line: writtenWeeksLine(days),
    first_month_unfinished: days.some((d) => monthOf(d) === 1 && isOutline(d)),
    written_weeks_word: days.some((d) => monthOf(d) === 1 && !isOutline(d) && d.week_num > 1) ? "them" : "it",
    days_left_behind: leftBehind,
    next: next
      ? {
        day_id: next.id,
        month: monthOf(next),
        running_week: runningWeek(next),
        name: name(next),
        summary: isV3 && input.nextBlocks ? daySummary(input.nextBlocks(next.id)) : null,
      }
      : null,
    up_to_date: next ? null : upToDateCard(leftBehind, next_arrival != null),
    next_arrival,
    writing,
    job_id: input.job?.job_id ?? null,
    notes_line: notes.length > 0 ? `${plural(notes.length, "note")} for your coach` : null,
    // A program is on the page, so AI Programming reads the note.
    notes_read_by: input.noteReaders ? noteReadBy({ hasProgramming: true, ...input.noteReaders }) : null,
    months: monthAnswers,
    weeks: weekAnswers,
    days: dayAnswers,
  };
}

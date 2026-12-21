/**
 * member-record-text — the member record as words: the member's text,
 * section by section, each section under one name and written one way.
 * It is part of the member record (member-record.ts reads the database;
 * this turns what was read into text). It sits in its own file only because
 * the section writers import the record's types.
 *
 * Founder, 2026-11-30: "All of the writers and rewriter should see
 * everything every time." and "There should be no difference in what the
 * different writers see."
 *
 * The sections:
 *   profile            the whole profile, with the member's own words
 *   standings          where their numbers stand against the reference standards
 *   saved_requests     what they have asked the coach to keep, still in force
 *   position           which days of their program are trained, and which are not
 *   program            the month's plan and every week written
 *   program_day        the program day page open on their screen (the chat only)
 *   last_month_metcons the metcons of the month before
 *   did                what they did on their written program days
 *   logged             what else they logged, this month and last
 *   outside            training they logged outside the program
 *   add_ons            two days a week
 *   competition        their official competition history, when linked
 *   evaluation         the evaluation they were last shown (coach only)
 *   engine             their Engine: program, time trials, each session type, the days ahead
 *   engine_day         the Engine day page open on their screen (the chat only)
 *   today              today's date where they are
 *   library            for a writer: the metcon samples and articles
 *
 * Read by every AI that is told about a member (founder, 2026-12-07): the
 * planner, the metcon composer, the week writer and the day writer read
 * BUILDER_SECTIONS, each with the same reading lines (writer-rules.ts); the
 * chat and the briefing read COACH_SECTIONS. One section is written one way
 * and has one heading, whoever reads it. Three things differ by reader, on
 * purpose: the coach is shown a saved request a written week has already
 * used (marked as used), the day open on the member's screen is marked for
 * the chat, and the evaluation and the open-day sections are the coach's only.
 *
 * It reads nothing from the database and saves nothing.
 */
import { MemberZoneError } from "./account-status.ts";
import { LIFT_LOADS_TITLE, liftLoadsText } from "./lift-loads.ts";
import { PACES_TITLE, pacesText } from "./member-paces.ts";
import { STRENGTH_COUNTS_TITLE, strengthCountsText } from "./strength-counts.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { editViewFromRows, type ProgramPosition } from "./block-edit.ts";
import { activeNotes, type CoachNote, type NoteReaderPosition, recurringNotes, savedRequestsText } from "./coach-notes.ts";
import { COACH_CHANGES_TITLE, coachChangesText } from "./coach-changes-text.ts";
import { competitionHistoryText, LINKED_HISTORY_UNREAD, loggedCompetitionText } from "./competition-text.ts";
import { renderSavedEvaluationForCoach } from "./evaluation.ts";
import { trainedDayLogs } from "./day-trained.ts";
import { buildActivityChatContext, outsideTrainingFromRows } from "./athlete-activities.ts";
import { type ComposedMetcon, describeComposedPiece } from "./metcon-composer.ts";
import { COMPOSER_ARTICLES, loadArticleBlock, loadExampleBlock } from "./metcon-library.ts";
import { nextWeekLine, weekLabel } from "./program-position-answer.ts";
import { COACH_CHANGES_READ_LIMIT, COACH_NOTES_READ_LIMIT, currentMonthOf, engineSettingsOf, loadMemberRecord, LOGGED_COMPETITION_READ_LIMIT, type MemberRecord, SCHEDULE_READ_LIMIT, type Section, TIME_TRIALS_READ_LIMIT, zoneOfRecord } from "./member-record.ts";
import { type MemberProfileRow, memberProfileText, type OnFileProfile } from "./profile-on-file.ts";
import { engineSectionText } from "./engine-section.ts";
import { EVIDENCE_HEADING_MONTH, writtenDaysEvidence } from "./program-evidence.ts";
import { SCHEDULE_TITLE, scheduleText } from "./schedule-text.ts";
import { STANDINGS_TITLE, standingsText } from "./standings.ts";
import type { RawProfileRow } from "./athlete-model.ts";
import { localDateAnchor, recentHistoryFromRows } from "./training-history.ts";
import { monthPlanText, programContextFromRows } from "./training-program.ts";
import { BLOCK_COLUMNS, type BlockRow, MOVEMENT_COLUMNS, type MovementRow } from "./v3-workout-prose.ts";

/** This month and last: what "numbers and notes in full" is read over. */
export const MEMBER_TEXT_LOG_DAYS = 62;
/** Enough for two months of blocks, one line each. */
export const MEMBER_TEXT_LOG_LINES = 600;

export interface MemberTextSection { key: string; title: string; text: string }
export interface MemberText {
  /** The sections that have something in them, in reading order. */
  sections: MemberTextSection[];
  /** What a program builder reads (BUILDER_SECTIONS), as one text. */
  text: string;
  position: ProgramPosition | null;
}

/** The sections a program builder reads. */
export const BUILDER_SECTIONS = ["profile", "paces", "standings", "saved_requests", "position", "program", "strength_counts", "last_month_metcons", "did", "logged", "outside", "add_ons", "competition", "engine", "today", "library"] as const;
/** The sections the chat and the briefing read. The chat leaves some out by
 *  what the member pays for; that is access, and is decided there. */
export const COACH_SECTIONS = ["profile", "loads", "paces", "standings", "saved_requests", "position", "schedule", "program", "program_day", "coach_changes", "last_month_metcons", "did", "logged", "outside", "add_ons", "competition", "evaluation", "engine", "engine_day", "today"] as const;

/** Pure: the named sections of a member's text, in reading order, as one text. */
export function sectionsText(file: MemberText, keys: readonly string[]): string {
  return assembleMemberText(file.sections.filter((s) => keys.includes(s.key)));
}

export interface MemberTextInput {
  /** The metcon samples and articles, already read ("" to leave them out). */
  library?: string;
  /** Who reads the saved requests: a builder is given those still to be acted
   *  on; the coach is given every one in force, a used one marked as used. */
  reader?: "builder" | "coach";
  /** The program day open on the member's screen, marked among their days. */
  openWorkoutId?: string | null;
  /** The program day open on their screen, written out ("" or absent when
   *  none is). It is then a section of its own, and THEIR PROGRAM names that
   *  day without writing it a second time. */
  programDay?: string;
  /** The Engine day page open on the member's screen ("" when none), and its day number. */
  engineDay?: string;
  engineOpenDay?: number | null;
  now?: Date;
}

export interface MemberTextOptions {
  /** Add the metcon samples and articles (a writer reads them; the coach does not). */
  library?: boolean;
}

type NumbersRow = OnFileProfile & {
  lifts?: Record<string, unknown> | null;
  skills?: Record<string, unknown> | null;
  conditioning?: Record<string, unknown> | null;
  gender?: string | null;
  age?: number | null;
};

/** Pure: the add-ons a member is on, as plain facts. */
export function addOnsSection(p: NumbersRow | null): string {
  if (!p) return "";
  const lines: string[] = [];
  if (p.days_per_week === 2) lines.push("They train two days a week.");
  return lines.map((l) => `- ${l}`).join("\n");
}

/**
 * Pure: the member's saved requests that are STILL IN FORCE, as plain lines.
 *
 * In force is the build's rule (coach-notes.ts activeNotes, "programming"): a
 * next-week request a written week has already used is left out; a this-month
 * request counts only in its own program month; a standing one always counts.
 *
 * The coach is shown every request, used or not, so it can answer "did you
 * get my note?". A writer shown the same list could write a second week from
 * a request meant for one. The lines themselves are the one text every AI is
 * given (coach-notes.ts savedRequestsText).
 */
export function savedRequestsSection(notes: CoachNote[], at: NoteReaderPosition | null, now: Date = new Date(), timezone?: string | null): string {
  return savedRequestsText(activeNotes(notes, "programming", now, at), { timezone });
}

/** Pure: the saved requests as the COACH is given them: every one in force,
 *  a next-week request a written week has used marked as used, then any
 *  request they have made again and again. */
export function savedRequestsForCoach(notes: CoachNote[], at: NoteReaderPosition | null, now: Date = new Date(), timezone?: string | null): string {
  const lines = savedRequestsText(activeNotes(notes, "coach", now, at), { markUsed: true, timezone });
  const recurring = recurringNotes(notes);
  return lines + (recurring.length > 0
    // What is saved, as it is saved: the same words, on how many different
    // dates. Nobody said it is a preference that stands, so the text does not (D95).
    ? `\nRECURRING NOTE: ${recurring.map((r) => `"${r.text}" (saved on ${r.times} different dates)`).join("; ")}.`
    : "");
}

/** What a section that was read and holds nothing says (D117). */
export const NONE_ON_FILE = "None on file.";

/** Pure: put the sections together. Empty sections are left out. */
export function assembleMemberText(sections: MemberTextSection[]): string {
  return sections
    .filter((s) => s.text.trim() !== "")
    .map((s) => `=== ${s.title} ===\n${s.text.trim()}`)
    .join("\n\n");
}

/** What a section that could not be read says in the file: said to be unread,
 *  never silently missing. */
function unread(what: string): string {
  return `(${what} could not be read just now)`;
}

/** A read that takes at most `limit` rows and was given that many: said, so
 *  nothing older is taken for "there is none" (D94). "" below the limit. */
export function atReadLimit(rows: unknown[] | null | undefined, limit: number, what: string, which = "newest", rest = "Older"): string {
  return (rows?.length ?? 0) >= limit ? `(Only the ${which} ${limit} ${what} are read. ${rest} ones, if there are any, are not shown here.)` : "";
}
const withNote = (text: string, note: string) => [text, note].filter((t) => t.trim() !== "").join("\n");

/** Run a loader for something that is not the member's data (the library). */
async function read(what: string, load: () => Promise<string>): Promise<string> {
  try {
    return (await load()) ?? "";
  } catch (e) {
    console.warn(`[member-record-text] ${what} could not be read:`, e instanceof Error ? e.message : String(e));
    return unread(what);
  }
}

type DayRow = { id: string; week_num: number; day_num: number; month_number?: number | null; status?: string | null };

/** Pure: the metcon blocks of one month as they were written, one line each. */
export function writtenMetconsFromRows(days: DayRow[], month: number, blocks: BlockRow[], movements: MovementRow[]): string {
  const inMonth = days.filter((d) => (d.month_number ?? 1) === month && d.status !== "outline");
  if (inMonth.length === 0) return "";
  const dayOf = new Map(inMonth.map((d) => [d.id, d]));
  const movesOf = new Map<string, MovementRow[]>();
  for (const m of movements) movesOf.set(m.block_id, [...(movesOf.get(m.block_id) ?? []), m]);
  return blocks
    .filter((b) => b.block_type === "metcon" && b.program_workout_id != null && dayOf.has(b.program_workout_id))
    .sort((a, b) => {
      const x = dayOf.get(a.program_workout_id!)!, y = dayOf.get(b.program_workout_id!)!;
      return x.week_num - y.week_num || x.day_num - y.day_num;
    })
    .map((b) => {
      const d = dayOf.get(b.program_workout_id!)!;
      const moves = [...(movesOf.get(b.id) ?? [])].sort((x, y) => x.sort_order - y.sort_order).map((m) => m.movement).join(", ");
      return `- ${weekLabel(month, d.week_num)} Day ${d.day_num}: ${b.block_scheme ? `${b.block_scheme} — ` : ""}${moves}`;
    })
    .join("\n");
}

/** One section of the file from one or more sections of the record: the
 *  unread line when any of them failed, else what `write` makes of them. */
function from(what: string, parts: Array<Section<unknown>>, write: () => string): string {
  const failed = parts.find((p) => p.status === "failed");
  if (failed) {
    console.warn(`[member-record-text] ${what} could not be read:`, failed.error ?? "read failed");
    return unread(what);
  }
  try {
    return write() ?? "";
  } catch (e) {
    console.warn(`[member-record-text] ${what} could not be read:`, e instanceof Error ? e.message : String(e));
    return unread(what);
  }
}

/**
 * Pure: the member's file from the member's record (member-record.ts). The
 * record is the only thing read here: nothing in this function touches the
 * database. `library` is the metcon samples and articles, already read ("" to
 * leave them out).
 */
export function memberTextFromRecord(record: MemberRecord, input: MemberTextInput = {}): MemberText {
  const r = record.sections;
  const now = input.now ?? new Date();
  const profileUnread = r.profile.status === "failed";
  if (profileUnread) console.warn("[member-record-text] their profile could not be read:", r.profile.error ?? "read failed");
  const profile = (profileUnread ? null : r.profile.data ?? null) as NumbersRow | null;
  const { program, days } = r.program.data;

  // Their program days: from the program's days and the logs that make them
  // trained. Facts only (block-edit.ts programDaysFacts): which days are
  // trained, and on what date, and which are not. Nothing says which day
  // they are "on" (founder, 2026-12-03).
  const trainedLogs = trainedDayLogs(r.trained.data.logs, r.trained.data.savedBlocks);
  // Today where they are: the zone their logs were read in.
  // Their own zone and no other (D96). With none (the read failed, or none is
  // saved) today's date is not worked out: every section that needs it says so.
  const zone = zoneOfRecord(record);
  const anchor = zone ? localDateAnchor(zone) : null;
  const needAnchor = () => { if (!anchor) throw new MemberZoneError(); return anchor; };
  const view = r.program.status === "failed" || r.trained.status === "failed" || !anchor
    ? null
    : editViewFromRows(program?.id ?? null, days, trainedLogs, input.openWorkoutId ?? null, anchor.todayIso, record.month ?? null);
  const position = view?.position ?? null;

  const at = position ? { programId: position.programId, month: position.month } : null;
  const needZone = (): string => { if (!zone) throw new MemberZoneError(); return zone; };
  const saved = from("their saved requests", [r.saved_requests], () =>
    withNote(input.reader === "coach" ? savedRequestsForCoach(r.saved_requests.data, at, now, zone) : savedRequestsSection(r.saved_requests.data, at, now, zone),
      atReadLimit(r.saved_requests.data, COACH_NOTES_READ_LIMIT, "saved requests")));

  // When the next week arrives: the program page's own sentence, so the
  // coach quotes a date and never works one out (owner, 2026-12-18).
  const nextWeek = r.month_plans.status === "failed" || !zone ? "" : nextWeekLine(days, r.month_plans.data, zone, now);
  const trained = from("which days are trained", [r.program, r.trained], () =>
    // Which days are trained needs their own date today: with no zone it is said to be unread.
    (needAnchor(), [view?.facts ?? "", view?.facts ? nextWeek : ""].filter(Boolean).join("\n")));

  // The month the record was read for: the newest, or for the coach the
  // month the member is in.
  const month = record.month ?? currentMonthOf(days);
  const planOf = (m: number) => r.month_plans.data.find((p) => p.month_number === m) ?? null;
  const programText = from("their program", [r.program, r.month_plans, r.day_blocks], () => {
    // One plan is written: the newest month's. It is the current month's
    // while that month has days. A build holds a newer one between planning
    // a month and saving its first week: that plan is then written after the
    // days of the month before it.
    const newest = [...r.month_plans.data].sort((a, b) => b.month_number - a.month_number)[0] ?? null;
    const hasDays = newest != null && days.some((d) => (d.month_number ?? 1) === newest.month_number);
    const written = programContextFromRows({
      program,
      days,
      skeleton: hasDays && newest!.month_number === month ? newest!.skeleton : null,
      blocks: r.day_blocks.data.blocks as BlockRow[],
      movements: r.day_blocks.data.movements as MovementRow[],
      month,
      openDayId: input.programDay?.trim() ? input.openWorkoutId ?? null : null,
    });
    const planned = newest != null && !hasDays ? monthPlanText(newest.month_number, newest.skeleton) : "";
    return [written, planned].filter((t) => t.trim() !== "").join("\n\n");
  });

  const strengthCounts = from("their strength, counted", [r.program, r.day_blocks], () =>
    strengthCountsText(days, r.day_blocks.data.blocks as BlockRow[], r.day_blocks.data.movements as MovementRow[], month));

  // The changes the coach made to the written blocks above, when the record
  // was read with them (the chat and the briefing).
  const coachChanges = r.coach_changes
    ? from("the changes the coach made", [r.coach_changes, r.program, r.day_blocks, r.recent_training], () =>
      withNote(coachChangesText(r.coach_changes!.data, days, r.day_blocks.data.blocks, needZone()),
        atReadLimit(r.coach_changes!.data, COACH_CHANGES_READ_LIMIT, "changes")))
    : "";

  const lastMetcons = from("last month's metcons", [r.program, r.trained, r.month_plans, r.day_blocks], () => {
    if (!position || position.month <= 1) return "";
    const composed = ((planOf(position.month - 1)?.composed_metcons ?? []) as ComposedMetcon[]).map(describeComposedPiece);
    if (composed.length) return composed.map((l) => `- ${l}`).join("\n");
    // A month built before composed pieces were stored: read the metcons as written.
    return writtenMetconsFromRows(days, position.month - 1, r.day_blocks.data.blocks as BlockRow[], r.day_blocks.data.movements as MovementRow[]);
  });

  // What they did on the written days of the latest month, by program day:
  // weights, notes, skips, days not done. Those days are then left out of the
  // dated log below, so each logged day is in the file once.
  let didLogIds: string[] = [];
  const did = from("what they did on their program days", [r.program, r.trained], () => {
    const e = writtenDaysEvidence(record, month);
    didLogIds = e.logIds;
    return e.text;
  });

  const logged = from("what they logged", [r.recent_training], () =>
    recentHistoryFromRows(r.recent_training.data, { days: MEMBER_TEXT_LOG_DAYS, maxLines: MEMBER_TEXT_LOG_LINES, hideArchivedPrograms: true, fullNotes: true, withoutLogIds: didLogIds }));

  const outside = from("their outside training", [r.outside_training], () =>
    buildActivityChatContext(outsideTrainingFromRows(r.outside_training.data.activities, r.outside_training.data.benchmarks, needAnchor().todayIso)));

  // Two parts, each read on its own: the linked history (a failed read for a
  // linked member is said, never taken for "not linked"), and what they
  // logged themselves.
  const linkedHistory = r.competition_linked.status === "failed"
    ? (console.warn("[member-record-text] their linked competition history could not be read:", r.competition_linked.error ?? "read failed"), LINKED_HISTORY_UNREAD)
    : from("their linked competition history", [r.competition_linked], () =>
      r.competition_linked.data ? competitionHistoryText(r.competition_linked.data) : "");
  const loggedCompetition = from("the competition workouts they logged", [r.competition_logged], () =>
    withNote(loggedCompetitionText(r.competition_logged.data), atReadLimit(r.competition_logged.data, LOGGED_COMPETITION_READ_LIMIT, "competition workouts they logged")));
  const competition = [linkedHistory, loggedCompetition].filter(Boolean).join("\n\n");

  const evaluation = from("their evaluation", [r.evaluations], () => renderSavedEvaluationForCoach(r.evaluations.data.shown));

  // Their Engine, when the record was read with the Engine in full.
  const engineDetail = r.engine_detail;
  const engine = engineDetail ? from("their Engine", [r.profile, engineDetail], () =>
    withNote(engineSectionText(r.profile.data, engineDetail.data, { openDay: input.engineDay ? input.engineOpenDay : null }),
      atReadLimit(engineDetail.data.timeTrials, TIME_TRIALS_READ_LIMIT, "time trials"))) : "";

  // What they put on their calendar, when the record was read with it.
  const scheduled = r.schedule
    ? from("what they have scheduled", [r.schedule, r.program, ...(engineDetail ? [engineDetail] : [])], () =>
      withNote(scheduleText(r.schedule!.data, days, engineDetail?.data.program ?? null, needAnchor().todayIso, engineSettingsOf(r.profile.data).track),
        atReadLimit(r.schedule!.data, SCHEDULE_READ_LIMIT, "scheduled days", "first", "Later")))
    : "";

  const today = anchor ? `${anchor.todayLine}.` : "(Today's date where they are could not be worked out: their time zone is not on file. Do not state today's date or work out any date from it.)";

  const built: Array<MemberTextSection & { read?: boolean }> = [
    // The one profile text (profile-on-file.ts memberProfileText): the same
    // words the coach and the briefing read. Until 2026-12-06 the file wrote
    // the profile its own, older way, in two sections.
    // A profile that could not be read is said, never taken for "none saved"
    // (D94): their loads, standings and add-ons come from it and are then not written.
    { key: "profile", title: "THEIR PROFILE (what they have saved, in the order the intake asks it)", text: profileUnread ? `${unread("their profile")} Their loads, their standings and their add-ons come from it and are not shown either. Say the profile could not be read; do not say nothing is saved.` : memberProfileText(profile as MemberProfileRow | null), read: true },
    // Every percentage of a lift on file, worked out by the server so the
    // coach quotes a load and never multiplies one out (owner, 2026-12-18).
    { key: "loads", title: LIFT_LOADS_TITLE, text: liftLoadsText(profile as { lifts?: Record<string, unknown> | null; units?: string | null } | null), read: !profileUnread },
    // Their numbers against the reference standards (standings.ts): the one
    // place these lines are written, for every reader (2026-12-09).
    // Their paces, worked out here from their benchmarks (D98): a writer and
    // the Coach quote a line of it and never divide a benchmark out.
    { key: "paces", title: PACES_TITLE, text: pacesText(profile as { conditioning?: Record<string, unknown> | null } | null), read: !profileUnread },
    { key: "standings", title: STANDINGS_TITLE, text: standingsText(profile as RawProfileRow | null), read: !profileUnread },
    { key: "saved_requests", title: "WHAT THEY HAVE ASKED THE COACH TO KEEP (still in force)", text: saved, read: true },
    { key: "position", title: "WHICH DAYS THEY HAVE TRAINED", text: trained, read: true },
    { key: "schedule", title: SCHEDULE_TITLE, text: scheduled, read: !!r.schedule },
    { key: "program", title: "THEIR PROGRAM (the latest month written)", text: programText, read: true },
    // That month's strength, counted here (D98): the planner steps up from
    // these two numbers and does not count the days itself.
    { key: "strength_counts", title: STRENGTH_COUNTS_TITLE, text: strengthCounts, read: true },
    { key: "program_day", title: "THE PROGRAM DAY OPEN ON THEIR SCREEN", text: input.programDay ?? "" },
    { key: "coach_changes", title: COACH_CHANGES_TITLE, text: coachChanges, read: !!r.coach_changes },
    { key: "last_month_metcons", title: "THE METCONS OF THE MONTH BEFORE THAT", text: lastMetcons, read: true },
    { key: "did", title: EVIDENCE_HEADING_MONTH, text: did, read: true },
    { key: "logged", title: did.trim() ? `WHAT ELSE THEY LOGGED (the last ${MEMBER_TEXT_LOG_DAYS} days)` : `WHAT THEY LOGGED (the last ${MEMBER_TEXT_LOG_DAYS} days)`, text: logged, read: true },
    { key: "outside", title: "TRAINING OUTSIDE THE PROGRAM", text: outside, read: true },
    { key: "add_ons", title: "ADD-ONS", text: addOnsSection(profile), read: !profileUnread },
    { key: "competition", title: "THEIR COMPETITION HISTORY", text: competition, read: true },
    { key: "evaluation", title: "THEIR EVALUATION", text: evaluation, read: true },
    { key: "engine", title: "THEIR ENGINE", text: engine, read: !!engineDetail },
    { key: "engine_day", title: "THE ENGINE DAY OPEN ON THEIR SCREEN", text: input.engineDay ?? "" },
    { key: "today", title: "TODAY'S DATE (the athlete's local date)", text: today },
    { key: "library", title: "METCON SAMPLES AND ARTICLES", text: input.library ?? "" },
  ];
  // A member with nothing but today's date has no text for a builder, as before.
  const anything = built.some((s) => s.key !== "today" && s.text.trim() !== "");
  // D117 (owner, 2026-12-19): a section about the member's own records that
  // was read and holds nothing says so, in the same words everywhere, so
  // "they have none" is never mistaken for "this was not given to me". A
  // section that was not read for this reader, and the three about what is on
  // the screen (the open program day, the open Engine day, the samples), are
  // left out as before.
  const sections: MemberTextSection[] = built
    .map(({ read, ...s }) => (anything && read && s.text.trim() === "" ? { ...s, text: NONE_ON_FILE } : s))
    .filter((s) => s.text.trim() !== "");
  const file: MemberText = { sections, text: "", position };
  // A member with nothing but today's date has no text for a builder.
  file.text = sections.some((s) => s.key !== "today") ? sectionsText(file, BUILDER_SECTIONS) : "";
  return file;
}

/** A record with one month's plan set to the plan given: the month's stored
 *  plan replaced, or the plan added when the month has none stored yet. A
 *  build uses it when it has just planned or re-planned a month, so the text
 *  its writers read holds the plan they are writing from. Pure. */
export function recordWithMonthPlan(record: MemberRecord, month: number, skeleton: unknown): MemberRecord {
  const plans = record.sections.month_plans;
  const stored = plans.data.some((p) => p.month_number === month);
  const data = stored
    ? plans.data.map((p) => (p.month_number === month ? { ...p, skeleton } : p))
    : [...plans.data, { id: "", month_number: month, skeleton, composed_metcons: null, written_weeks: null, replan_count: null, built_from: null }];
  return { ...record, sections: { ...record.sections, month_plans: { ...plans, data } } };
}

/** The member's record, read with what the file needs to turn it into text. */
export function loadRecordForText(supa: SupabaseClient, userId: string): Promise<MemberRecord> {
  return loadMemberRecord(supa, userId, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["engine_detail"]);
}

/** Read the member's record and write their file from it. */
export async function loadMemberText(supa: SupabaseClient, userId: string, opts: MemberTextOptions = {}): Promise<MemberText> {
  const [record, library] = await Promise.all([
    loadRecordForText(supa, userId),
    opts.library
      ? read("the metcon samples and articles", async () => {
        const [examples, articles] = await Promise.all([loadExampleBlock(supa), loadArticleBlock(supa, COMPOSER_ARTICLES)]);
        return [examples, articles].filter(Boolean).join("\n\n");
      })
      : Promise.resolve(""),
  ]);
  return memberTextFromRecord(record, { library });
}

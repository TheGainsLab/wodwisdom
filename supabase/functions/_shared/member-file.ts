/**
 * member-file — everything we hold about one member, built in ONE place, as
 * the text every planner, composer, writer, rewriter, coach and briefing is
 * to read (stage 1 of the build order agreed 2026-11-30).
 *
 * Why. Each AI call was handed its own cut of the member: the week writer a
 * payload with parts taken out, the rewriter four fields, the change writer a
 * list of "absolute restrictions", the coach a profile block and a program
 * text. The same member looked different to each, and a change written by one
 * contradicted what another had been told. Founder, 2026-11-30: "All of the
 * writers and rewriter should see everything every time." and "There should
 * be no difference in what the different writers see."
 *
 * What is in it (founder's list, 2026-11-30):
 *   - the whole profile, with the member's own sign-up words and injury note
 *   - their equipment
 *   - their saved requests to the coach
 *   - where they are in the program, and which days are trained
 *   - the month's plan and every week written
 *   - last month's metcons
 *   - what they logged, this month and last, numbers and notes in full
 *   - training they logged outside the program
 *   - the add-ons they are on (the Engine, two days a week)
 *   - for a writer: the metcon samples and articles (option `library`)
 * What is NOT in it: the evaluation and the month in review. Those are
 * written for the member to read.
 *
 * Read by: the week writer, the metcon composer, the rewriter and the change
 * writer, each with the same reading lines (writer-rules.ts). The coach and
 * the block briefing still build their own view and are next.
 *
 * Every section is text a builder elsewhere already produces for the coach,
 * so the file says nothing in a new way. This module only gathers. It reads;
 * it saves nothing.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { editViewFromRows, positionLine, type ProgramPosition } from "./block-edit.ts";
import { activeNotes, type CoachNote, type NoteReaderPosition } from "./coach-notes.ts";
import { trainedDayLogs } from "./day-trained.ts";
import { buildActivityChatContext, outsideTrainingFromRows } from "./athlete-activities.ts";
import { type ComposedMetcon, describeComposedPiece } from "./metcon-composer.ts";
import { COMPOSER_ARTICLES, loadArticleBlock, loadExampleBlock } from "./metcon-library.ts";
import { currentMonthOf, loadMemberRecord, type MemberRecord, type Section } from "./member-record.ts";
import { buildProfileOnFileBlock, type OnFileProfile } from "./profile-on-file.ts";
import { recentHistoryFromRows } from "./training-history.ts";
import { programContextFromRows } from "./training-program.ts";
import { BLOCK_COLUMNS, type BlockRow, MOVEMENT_COLUMNS, type MovementRow } from "./v3-workout-prose.ts";

/** This month and last: what "numbers and notes in full" is read over. */
export const MEMBER_FILE_LOG_DAYS = 62;
/** Enough for two months of blocks, one line each. */
export const MEMBER_FILE_LOG_LINES = 600;

export interface MemberFileSection { key: string; title: string; text: string }
export interface MemberFile {
  /** The sections that have something in them, in reading order. */
  sections: MemberFileSection[];
  /** The whole file as one text. */
  text: string;
  position: ProgramPosition | null;
}

export interface MemberFileOptions {
  /** Add the metcon samples and articles (a writer reads them; the coach does not). */
  library?: boolean;
}

type NumbersRow = OnFileProfile & {
  lifts?: Record<string, unknown> | null;
  skills?: Record<string, unknown> | null;
  conditioning?: Record<string, unknown> | null;
  gender?: string | null;
  age?: number | null;
  engine_current_day?: number | null;
};

const label = (key: string) => key.replace(/_/g, " ");

/** Pure: one line of "name value" pairs for the entries that hold something. */
export function filledPairs(record: Record<string, unknown> | null | undefined): string {
  return Object.entries(record ?? {})
    .filter(([, v]) => v != null && String(v).trim() !== "" && v !== 0)
    .map(([k, v]) => `${label(k)} ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

/** Pure: the member's numbers, as entered. Nothing worked out from them. */
export function numbersSection(p: NumbersRow | null): string {
  if (!p) return "";
  const u = p.units === "kg" ? "kg" : "lbs";
  const lines = [
    `Sex: ${p.gender ?? "not set"} · Age: ${p.age ?? "not set"}`,
    `Lifts, 1-rep max in ${u}: ${filledPairs(p.lifts) || "none entered"}`,
    `Skills, as they rated them: ${filledPairs(p.skills) || "none rated"}`,
    `Conditioning benchmarks: ${filledPairs(p.conditioning) || "none entered"}`,
  ];
  return lines.map((l) => `- ${l}`).join("\n");
}

/** Pure: the add-ons a member is on, as plain facts. */
export function addOnsSection(p: NumbersRow | null): string {
  if (!p) return "";
  const lines: string[] = [];
  if (p.engine_program_version) {
    lines.push(`They also train the Engine (conditioning program "${p.engine_program_version}"${p.engine_current_day != null ? `, on day ${p.engine_current_day}` : ""}). Its sessions are in what they logged.`);
  }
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
 * The file took the coach's list at first (2026-12-01). The coach is shown
 * every request, used or not, so it can answer "did you get my note?". A
 * writer shown the same list could write a second week from a request meant
 * for one. The coach's list also ends with a paragraph on who reads notes,
 * which is no use to a writer; these are the requests and nothing else.
 */
export function savedRequestsSection(notes: CoachNote[], at: NoteReaderPosition | null, now: Date = new Date()): string {
  const length = (n: CoachNote) => n.horizon === "until_removed" ? "until they remove it" : n.horizon === "this_month" ? "for this month" : "for the next week written";
  return activeNotes(notes, "programming", now, at)
    .map((n) => `- "${n.text.replace(/\s+/g, " ").trim()}" (${length(n)}; asked ${n.created_at.slice(0, 10)})`)
    .join("\n");
}

/** Pure: put the sections together. Empty sections are left out. */
export function assembleMemberFile(sections: MemberFileSection[]): string {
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

/** Run a loader for something that is not the member's data (the library). */
async function read(what: string, load: () => Promise<string>): Promise<string> {
  try {
    return (await load()) ?? "";
  } catch (e) {
    console.warn(`[member-file] ${what} could not be read:`, e instanceof Error ? e.message : String(e));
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
      return `- Week ${d.week_num} Day ${d.day_num}: ${b.block_scheme ? `${b.block_scheme} — ` : ""}${moves}`;
    })
    .join("\n");
}

/** One section of the file from one or more sections of the record: the
 *  unread line when any of them failed, else what `write` makes of them. */
function from(what: string, parts: Array<Section<unknown>>, write: () => string): string {
  const failed = parts.find((p) => p.status === "failed");
  if (failed) {
    console.warn(`[member-file] ${what} could not be read:`, failed.error ?? "read failed");
    return unread(what);
  }
  try {
    return write() ?? "";
  } catch (e) {
    console.warn(`[member-file] ${what} could not be read:`, e instanceof Error ? e.message : String(e));
    return unread(what);
  }
}

/**
 * Pure: the member's file from the member's record (member-record.ts). The
 * record is the only thing read here: nothing in this function touches the
 * database. `library` is the metcon samples and articles, already read ("" to
 * leave them out).
 */
export function memberFileFromRecord(record: MemberRecord, library = ""): MemberFile {
  const r = record.sections;
  const profile = (r.profile.data ?? null) as NumbersRow | null;
  const { program, days } = r.program.data;

  // Where they are: from the program's days and the logs that make them trained.
  const trainedLogs = trainedDayLogs(r.trained.data.logs, r.trained.data.logIdsWithBlocks);
  const position = r.program.status === "failed" || r.trained.status === "failed"
    ? null
    : editViewFromRows(program?.id ?? null, days, trainedLogs).position;

  const saved = from("their saved requests", [r.saved_requests], () =>
    savedRequestsSection(r.saved_requests.data, position ? { programId: position.programId, month: position.month } : null));

  const trained = from("which days are trained", [r.program, r.trained], () => {
    if (!position) return "";
    const inMonth = days.filter((d) => (d.month_number ?? 1) === position.month && d.status !== "outline");
    const list = inMonth.filter((d) => trainedLogs.has(d.id)).sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num)
      .map((d) => `Week ${d.week_num} Day ${d.day_num}`);
    return `Days of this month already trained: ${list.length ? list.join(", ") : "none"}`;
  });

  const month = currentMonthOf(days);
  const planOf = (m: number) => r.month_plans.data.find((p) => p.month_number === m) ?? null;
  const programText = from("their program", [r.program, r.month_plans, r.day_blocks], () =>
    programContextFromRows({
      program,
      days,
      skeleton: planOf(month)?.skeleton ?? null,
      blocks: r.day_blocks.data.blocks as BlockRow[],
      movements: r.day_blocks.data.movements as MovementRow[],
    }));

  const lastMetcons = from("last month's metcons", [r.program, r.month_plans, r.day_blocks], () => {
    if (!position || position.month <= 1) return "";
    const composed = ((planOf(position.month - 1)?.composed_metcons ?? []) as ComposedMetcon[]).map(describeComposedPiece);
    if (composed.length) return composed.map((l) => `- ${l}`).join("\n");
    // A month built before composed pieces were stored: read the metcons as written.
    return writtenMetconsFromRows(days, position.month - 1, r.day_blocks.data.blocks as BlockRow[], r.day_blocks.data.movements as MovementRow[]);
  });

  const logged = from("what they logged", [r.recent_training], () =>
    recentHistoryFromRows(r.recent_training.data, { days: MEMBER_FILE_LOG_DAYS, maxLines: MEMBER_FILE_LOG_LINES, hideArchivedPrograms: true, fullNotes: true }));

  const outside = from("their outside training", [r.outside_training], () =>
    buildActivityChatContext(outsideTrainingFromRows(r.outside_training.data.activities, r.outside_training.data.benchmarks)));

  const sections: MemberFileSection[] = [
    { key: "numbers", title: "THEIR NUMBERS (as they entered them)", text: numbersSection(profile) },
    { key: "profile", title: "THEIR PROFILE", text: buildProfileOnFileBlock(profile) },
    { key: "saved_requests", title: "WHAT THEY HAVE ASKED THE COACH TO KEEP (still in force)", text: saved },
    { key: "position", title: "WHERE THEY ARE", text: [position ? positionLine(position) : "", trained].filter(Boolean).join("\n") },
    { key: "program", title: "THEIR PROGRAM (the latest month written)", text: programText },
    { key: "last_month_metcons", title: "THE METCONS OF THE MONTH BEFORE THAT", text: lastMetcons },
    { key: "logged", title: "WHAT THEY LOGGED (this month and last)", text: logged },
    { key: "outside", title: "TRAINING OUTSIDE THE PROGRAM", text: outside },
    { key: "add_ons", title: "ADD-ONS", text: addOnsSection(profile) },
    { key: "library", title: "METCON SAMPLES AND ARTICLES", text: library },
  ].filter((s) => s.text.trim() !== "");
  return { sections, text: assembleMemberFile(sections), position };
}

/** The member's record, read with what the file needs to turn it into text. */
export function loadRecordForFile(supa: SupabaseClient, userId: string): Promise<MemberRecord> {
  return loadMemberRecord(supa, userId, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS });
}

/** Read the member's record and write their file from it. */
export async function buildMemberFile(supa: SupabaseClient, userId: string, opts: MemberFileOptions = {}): Promise<MemberFile> {
  const [record, library] = await Promise.all([
    loadRecordForFile(supa, userId),
    opts.library
      ? read("the metcon samples and articles", async () => {
        const [examples, articles] = await Promise.all([loadExampleBlock(supa), loadArticleBlock(supa, COMPOSER_ARTICLES)]);
        return [examples, articles].filter(Boolean).join("\n\n");
      })
      : Promise.resolve(""),
  ]);
  return memberFileFromRecord(record, library);
}

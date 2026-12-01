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
import { loadEditView, positionLine, type ProgramPosition } from "./block-edit.ts";
import { activeNotes, type CoachNote, loadCoachNotes, type NoteReaderPosition } from "./coach-notes.ts";
import { loadTrainedDayLogs } from "./day-trained.ts";
import { buildActivityChatContext, fetchOutsideTraining } from "./athlete-activities.ts";
import { describeComposedPiece } from "./metcon-composer.ts";
import { COMPOSER_ARTICLES, loadArticleBlock, loadExampleBlock } from "./metcon-library.ts";
import { buildProfileOnFileBlock, PROFILE_ON_FILE_COLUMNS, type OnFileProfile } from "./profile-on-file.ts";
import { fetchAndFormatRecentHistory } from "./training-history.ts";
import { fetchAndFormatProgramContext } from "./training-program.ts";
import { loadMonthStore } from "./weekly-fill.ts";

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

/** Run a section's loader; a section that cannot be read is said to be unread,
 *  never silently missing. */
async function read(what: string, load: () => Promise<string>): Promise<string> {
  try {
    return (await load()) ?? "";
  } catch (e) {
    console.warn(`[member-file] ${what} could not be read:`, e instanceof Error ? e.message : String(e));
    return `(${what} could not be read just now)`;
  }
}

/** The metcon blocks of one month as they were written, one line each. */
async function writtenMetcons(supa: SupabaseClient, programId: string, month: number): Promise<string> {
  const { data: days } = await supa.from("program_workouts").select("id, week_num, day_num, month_number, status").eq("program_id", programId);
  const inMonth = ((days ?? []) as Array<{ id: string; week_num: number; day_num: number; month_number: number | null; status: string | null }>)
    .filter((d) => (d.month_number ?? 1) === month && d.status !== "outline");
  if (inMonth.length === 0) return "";
  const { data: blocks } = await supa
    .from("program_blocks_v2")
    .select("program_workout_id, block_scheme, program_movements_v2(movement, sort_order)")
    .eq("block_type", "metcon")
    .in("program_workout_id", inMonth.map((d) => d.id));
  const dayOf = new Map(inMonth.map((d) => [d.id, d]));
  type Row = { program_workout_id: string; block_scheme: string | null; program_movements_v2: Array<{ movement: string; sort_order: number }> | null };
  return ((blocks ?? []) as Row[])
    .sort((a, b) => {
      const x = dayOf.get(a.program_workout_id)!, y = dayOf.get(b.program_workout_id)!;
      return x.week_num - y.week_num || x.day_num - y.day_num;
    })
    .map((b) => {
      const d = dayOf.get(b.program_workout_id)!;
      const moves = [...(b.program_movements_v2 ?? [])].sort((x, y) => x.sort_order - y.sort_order).map((m) => m.movement).join(", ");
      return `- Week ${d.week_num} Day ${d.day_num}: ${b.block_scheme ? `${b.block_scheme} — ` : ""}${moves}`;
    })
    .join("\n");
}

export async function buildMemberFile(supa: SupabaseClient, userId: string, opts: MemberFileOptions = {}): Promise<MemberFile> {
  const columns = [...PROFILE_ON_FILE_COLUMNS, "lifts", "skills", "conditioning", "gender", "age", "engine_current_day"].join(", ");
  const [{ data: profileRow }, view] = await Promise.all([
    supa.from("athlete_profiles").select(columns).eq("user_id", userId).maybeSingle(),
    loadEditView(supa, userId).catch(() => ({ days: [], position: null })),
  ]);
  const profile = (profileRow ?? null) as NumbersRow | null;
  const position = view.position;

  const [saved, trained, program, lastMetcons, logged, outside, library] = await Promise.all([
    read("their saved requests", async () =>
      savedRequestsSection(await loadCoachNotes(supa, userId), position ? { programId: position.programId, month: position.month } : null)),
    read("which days are trained", async () => {
      if (!position) return "";
      const { data } = await supa.from("program_workouts").select("id, week_num, day_num, month_number, status").eq("program_id", position.programId);
      const days = ((data ?? []) as Array<{ id: string; week_num: number; day_num: number; month_number: number | null; status: string | null }>)
        .filter((r) => (r.month_number ?? 1) === position.month && r.status !== "outline");
      const done = await loadTrainedDayLogs(supa, userId, days.map((d) => d.id));
      const list = days.filter((d) => done.has(d.id)).sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num)
        .map((d) => `Week ${d.week_num} Day ${d.day_num}`);
      return `Days of this month already trained: ${list.length ? list.join(", ") : "none"}`;
    }),
    read("their program", () => fetchAndFormatProgramContext(supa, userId)),
    read("last month's metcons", async () => {
      if (!position || position.month <= 1) return "";
      const last = await loadMonthStore(supa, position.programId, position.month - 1);
      const composed = (last?.composed_metcons ?? []).map(describeComposedPiece);
      if (composed.length) return composed.map((l) => `- ${l}`).join("\n");
      // A month built before composed pieces were stored: read the metcons as written.
      return await writtenMetcons(supa, position.programId, position.month - 1);
    }),
    read("what they logged", () =>
      fetchAndFormatRecentHistory(supa, userId, { days: MEMBER_FILE_LOG_DAYS, maxLines: MEMBER_FILE_LOG_LINES, hideArchivedPrograms: true, fullNotes: true })),
    read("their outside training", async () => buildActivityChatContext(await fetchOutsideTraining(supa, userId))),
    opts.library
      ? read("the metcon samples and articles", async () => {
        const [examples, articles] = await Promise.all([loadExampleBlock(supa), loadArticleBlock(supa, COMPOSER_ARTICLES)]);
        return [examples, articles].filter(Boolean).join("\n\n");
      })
      : Promise.resolve(""),
  ]);

  const sections: MemberFileSection[] = [
    { key: "numbers", title: "THEIR NUMBERS (as they entered them)", text: numbersSection(profile) },
    { key: "profile", title: "THEIR PROFILE", text: buildProfileOnFileBlock(profile) },
    { key: "saved_requests", title: "WHAT THEY HAVE ASKED THE COACH TO KEEP (still in force)", text: saved },
    { key: "position", title: "WHERE THEY ARE", text: [position ? positionLine(position) : "", trained].filter(Boolean).join("\n") },
    { key: "program", title: "THEIR PROGRAM (the latest month written)", text: program },
    { key: "last_month_metcons", title: "THE METCONS OF THE MONTH BEFORE THAT", text: lastMetcons },
    { key: "logged", title: "WHAT THEY LOGGED (this month and last)", text: logged },
    { key: "outside", title: "TRAINING OUTSIDE THE PROGRAM", text: outside },
    { key: "add_ons", title: "ADD-ONS", text: addOnsSection(profile) },
    { key: "library", title: "METCON SAMPLES AND ARTICLES", text: library },
  ].filter((s) => s.text.trim() !== "");
  return { sections, text: assembleMemberFile(sections), position };
}

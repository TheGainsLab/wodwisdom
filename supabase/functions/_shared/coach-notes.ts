/**
 * coach-notes — the athlete's "Tell your coach" notes, read by the Engine
 * sequencer, AI Programming generation and the Coach. Founder decisions
 * 2026-11-12 (docs/engine_self_sequencing_plan.md "Tell your coach" notes).
 *
 *  - A note shapes intensity, emphasis and movement/type choice within the
 *    program's structure. It never changes day count, and it never
 *    overrides an injury or the readiness pool.
 *  - 'next_week' notes are spent per product once that product has written
 *    with them in view (markNotesConsumed), and expire after NOTE_TTL_DAYS
 *    regardless. 'until_removed' notes stay until deleted.
 *  - A recurring note is a goal in disguise: recurringNotes() finds a text
 *    that has been written three or more times so the Coach can offer the
 *    promotion to the profile goal.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { runningWeek, weekLabel } from "./program-position-answer.ts";

export const NOTE_TTL_DAYS = 21;
/** A this-month request's backstop: its month's last week is written within
 *  21 days of the build, so it has nothing left to do after that. */
export const NOTE_MONTH_TTL_DAYS = 35;
const DAY_MS = 864e5;

/** When a request stops being read, set by the server and nowhere else
 *  (owner, 2026-12-16): 21 days for the next week written, 35 for this
 *  month, never for one kept until removed. */
export function noteExpiry(horizon: CoachNote["horizon"], now: Date = new Date()): string | null {
  if (horizon === "next_week") return new Date(now.getTime() + NOTE_TTL_DAYS * DAY_MS).toISOString();
  if (horizon === "this_month") return new Date(now.getTime() + NOTE_MONTH_TTL_DAYS * DAY_MS).toISOString();
  return null;
}
export type NoteProduct = "engine" | "programming";
export type NoteAudience = NoteProduct | "coach";

export interface CoachNote {
  id: string;
  text: string;
  horizon: "next_week" | "this_month" | "until_removed";
  /** For a 'this_month' note: the program and month it was made in. */
  program_id?: string | null;
  month_number?: number | null;
  created_at: string;
  expires_at: string | null;
  week_num: number | null;
  consumed_engine_at: string | null;
  consumed_programming_at: string | null;
  /** The month and the week of that month AI Programming was writing when it
   *  used this request. Null on a request not used, and on one used before
   *  this was stored. */
  used_month_number?: number | null;
  used_week_num?: number | null;
  source?: string | null;
}

/** The week a request was used for, as the pages number weeks (running
 *  through the program), or null when none is stored. */
export function usedForWeek(n: Pick<CoachNote, "used_month_number" | "used_week_num">): { month: number; week: number; running_week: number } | null {
  if (n.used_month_number == null || n.used_week_num == null) return null;
  return { month: n.used_month_number, week: n.used_week_num, running_week: runningWeek({ month_number: n.used_month_number, week_num: n.used_week_num }) };
}

/** One saved request as a page shows it. The page works none of it out. */
export interface NoteView {
  id: string;
  text: string;
  horizon: CoachNote["horizon"];
  program_id: string | null;
  /** The week it was typed under on the program page; null otherwise. */
  week_num: number | null;
  created_at: string;
  /** The chip beside the note: how long it lasts, or the week it was used for. */
  label: string;
  /** For the list under a finished week: " · used for Week 6", or "". */
  used_line: string;
}

/** Pure: the member's unexpired requests as the pages show them, newest
 *  first. A one-week request that was used says which week it was used for,
 *  from what the writer stored; a standing or this-month request says how
 *  long it lasts. */
export function noteViews(notes: CoachNote[], now: Date = new Date()): NoteView[] {
  const nowMs = now.getTime();
  return notes
    .filter((n) => !n.expires_at || new Date(n.expires_at).getTime() > nowMs)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .map((n) => {
      const used = usedForWeek(n);
      const spent = [n.consumed_engine_at && "Engine", n.consumed_programming_at && "Programming"].filter(Boolean);
      const label = n.horizon === "until_removed" ? "until removed"
        : n.horizon === "this_month" ? "this month"
        : used ? `used for Week ${used.running_week}`
        : spent.length ? `read by ${spent.join(" and ")}`
        : "next week";
      const used_line = n.horizon !== "next_week" || !n.consumed_programming_at ? ""
        : used ? ` · used for Week ${used.running_week}`
        : " · used, week not recorded";
      return { id: n.id, text: n.text, horizon: n.horizon, program_id: n.program_id ?? null, week_num: n.week_num, created_at: n.created_at, label, used_line };
    });
}

/** Where a reader is in the athlete's program: used for 'this_month' notes. */
export interface NoteReaderPosition { programId: string | null; month: number | null }

/** Pure: which notes are active for an audience at `now`. The Coach sees
 *  every unexpired note; a product sees only what it has not yet spent.
 *
 *  A 'this_month' note (2026-11-29) belongs to one month of one program: it
 *  is active only for a reader AT that program and month (`at`). The Engine
 *  has no program months and never reads one. A reader that does not say
 *  where it is does not get one either, so it can never leak into another
 *  month's writing. */
export function activeNotes(
  notes: CoachNote[],
  audience: NoteAudience,
  now: Date = new Date(),
  at?: NoteReaderPosition | null,
): CoachNote[] {
  const nowMs = now.getTime();
  return notes.filter((n) => {
    if (n.expires_at && new Date(n.expires_at).getTime() <= nowMs) return false;
    if (n.horizon === "this_month") {
      if (audience === "engine" || !at || !at.programId || at.month == null) return false;
      return n.program_id === at.programId && n.month_number === at.month;
    }
    if (n.horizon === "next_week") {
      if (audience === "engine" && n.consumed_engine_at) return false;
      if (audience === "programming" && n.consumed_programming_at) return false;
    }
    return true;
  });
}

/** Pure: a request's text as it is compared, so "No sit-ups." and "no  sit-ups" are one request. */
export function requestKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
}

/**
 * Pure: the saved request that a new one would only repeat, or null (owner,
 * 2026-12-24: five members had the same request saved twice, seconds apart,
 * after a short follow-up message). The same words, kept for the same length,
 * still in force: for a this-month request the same program and month, for a
 * next-week request one no product has read yet. A request kept for a
 * different length is a different request and is saved.
 */
export function repeatedRequest<N extends Pick<CoachNote, "id" | "text" | "horizon" | "expires_at" | "program_id" | "month_number" | "consumed_engine_at" | "consumed_programming_at">>(
  notes: N[],
  next: { text: string; horizon: CoachNote["horizon"]; programId?: string | null; month?: number | null },
  now: Date = new Date(),
): N | null {
  const key = requestKey(next.text);
  if (!key) return null;
  return notes.find((n) => {
    if (n.horizon !== next.horizon || requestKey(n.text) !== key) return false;
    if (n.expires_at && new Date(n.expires_at).getTime() <= now.getTime()) return false;
    if (n.horizon === "this_month") return n.program_id === (next.programId ?? null) && n.month_number === (next.month ?? null);
    if (n.horizon === "next_week") return !n.consumed_engine_at && !n.consumed_programming_at;
    return true;
  }) ?? null;
}

/**
 * Pure: the member's saved requests as plain lines, one per request. The one
 * text every AI is given (2026-12-06): the coach, the briefing, the Engine
 * and the program writers. Facts only; what an AI is to do with them is in
 * that AI's instructions (SAVED_REQUESTS_RULES_*). "" when there are none.
 */
export function savedRequestsText(notes: CoachNote[], opts: { markUsed?: boolean; /** The member's saved zone: the "asked" date is their own date (D96). */ timezone?: string | null } = {}): string {
  // The date they asked, where they are. With no zone given the date is not
  // worked out in another zone: the line says when it was saved, in UTC, by name.
  const asked = (n: CoachNote) => {
    if (opts.timezone) {
      try { return `asked ${new Date(n.created_at).toLocaleDateString("en-CA", { timeZone: opts.timezone })}`; } catch { /* said below */ }
    }
    return `saved ${n.created_at.slice(0, 10)} UTC`;
  };
  // How long each lasts, by its stored value. A value that is none of the
  // three is said to be that: it is not read as a one-week request (D109).
  const length = (n: CoachNote) => {
    if (n.horizon === "until_removed") return "until they remove it";
    if (n.horizon === "this_month") return "for this month";
    if (n.horizon === "next_week") return "for the next week written";
    console.error("[coach-notes] a saved request has an unknown horizon:", JSON.stringify(n.horizon ?? null), n.id);
    return "how long it lasts is not on file";
  };
  // For the coach, which is shown a request after a week was written with it.
  // The week is named as every reader is given it: the number the member's
  // pages show, with its place in the month after the first month.
  const used = (n: CoachNote) => {
    if (!opts.markUsed || n.horizon !== "next_week" || !n.consumed_programming_at) return "";
    const w = usedForWeek(n);
    return w ? `; used to write ${weekLabel(w.month, w.week)}` : "; used in a written week";
  };
  return notes
    .map((n) => `- "${n.text.replace(/\s+/g, " ").trim()}" (${length(n)}; ${asked(n)}${used(n)})`)
    .join("\n");
}

export const SAVED_REQUESTS_HEADING = "WHAT THEY HAVE ASKED THE COACH TO KEEP (still in force):";

/** The coach's instruction for the saved requests. Who reads them depends on
 *  the athlete (2026-11-24, see note-readers.ts): the Engine reads them only
 *  through AI Sequencing. */
export const SAVED_REQUESTS_RULES_COACH =
  `\n\nUSING WHAT THEY HAVE ASKED THE COACH TO KEEP: AI Programming reads these the next time it writes a week. The Engine reads them ONLY when this athlete's ` +
  `AI SEQUENCING is ON (see that line), when it picks their next block, from their second Engine month; with it ` +
  `OFF the Engine's sessions follow a fixed order and it does not read them. Answer questions about them ` +
  `from that list; never claim one was applied before the next generation.`;

/** The Engine sequencer's instruction for the saved requests. */
export const SAVED_REQUESTS_RULES_ENGINE =
  `Honour each request within this program's structure: shape intensity, emphasis and day-type ` +
  `choice toward it. A request never changes the day count, never overrides an injury or constraint, and never ` +
  `reaches outside what the athlete is ready for. Where a request conflicts with the program's intent, lean ` +
  `toward the request for this week only.`;

function norm(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Pure: texts (normalised to the first written form) that appear
 *  `minTimes` or more across distinct weeks/dates — a goal in disguise. */
export function recurringNotes(notes: CoachNote[], minTimes = 3): Array<{ text: string; times: number }> {
  const groups = new Map<string, { text: string; dates: Set<string> }>();
  for (const n of notes) {
    const k = norm(n.text);
    if (!k) continue;
    const g = groups.get(k) ?? { text: n.text, dates: new Set<string>() };
    g.dates.add(n.created_at.slice(0, 10));
    groups.set(k, g);
  }
  return [...groups.values()].filter((g) => g.dates.size >= minTimes).map((g) => ({ text: g.text, times: g.dates.size }));
}

/** Pure: the requests in force for an audience, under the one heading ("" when
 *  none), and their ids. */
export function savedRequestsBlock(
  notes: CoachNote[],
  audience: NoteAudience,
  at?: NoteReaderPosition | null,
  now: Date = new Date(),
  /** The member's saved zone: the "asked" date is their own date (D96). */
  timezone?: string | null,
): { text: string; ids: string[] } {
  const active = activeNotes(notes, audience, now, at);
  const lines = savedRequestsText(active, { timezone });
  return { text: lines ? `${SAVED_REQUESTS_HEADING}\n${lines}` : "", ids: active.map((n) => n.id) };
}

/** Spend 'next_week' notes for a product after it has written with them.
 *  `usedFor` is the month and the week of that month just written: stored
 *  with the request, so the pages and the Coach can say which week it was
 *  used for. Only the server writes it. */
export async function markNotesConsumed(
  supa: SupabaseClient,
  ids: string[],
  product: NoteProduct,
  usedFor?: { month: number; week: number } | null,
): Promise<void> {
  if (ids.length === 0) return;
  const col = product === "engine" ? "consumed_engine_at" : "consumed_programming_at";
  const at = new Date().toISOString();
  const mark = (row: Record<string, unknown>) => supa.from("coach_notes").update(row).in("id", ids).eq("horizon", "next_week");
  try {
    const week = usedFor && Number.isInteger(usedFor.month) && Number.isInteger(usedFor.week)
      ? { used_month_number: usedFor.month, used_week_num: usedFor.week } : {};
    let { error } = await mark({ [col]: at, ...week });
    // Before the two columns exist, the request is still marked used.
    if (error && /used_(month_number|week_num)/.test(error.message ?? "")) ({ error } = await mark({ [col]: at }));
    if (error) console.warn("[coach-notes] mark consumed failed:", error.message);
  } catch (e) {
    console.warn("[coach-notes] mark consumed failed:", e);
  }
}

/**
 * Pure: the ids of the active Programming notes whose text a payload carried.
 * The payload holds the note TEXTS (they go into prompts); the job state
 * keeps these ids next to it so that, after the save, only the notes this
 * job actually read are marked as used (2026-11-23).
 */
export function noteIdsForTexts(notes: CoachNote[], payloadTexts: string[] | null | undefined, now: Date = new Date(), at?: NoteReaderPosition | null): string[] {
  const read = new Set(payloadTexts ?? []);
  if (read.size === 0) return [];
  return activeNotes(notes, "programming", now, at).filter((n) => read.has(n.text)).map((n) => n.id);
}

/** Spend every unspent 'next_week' note for a product.
 *  NOT used by Programming any more (2026-11-23): it also spent notes written
 *  after the payload was built, which nobody had read. Programming marks the
 *  ids it read with markNotesConsumed. */
export async function markUserNotesConsumed(supa: SupabaseClient, userId: string, product: NoteProduct): Promise<void> {
  const col = product === "engine" ? "consumed_engine_at" : "consumed_programming_at";
  await supa.from("coach_notes").update({ [col]: new Date().toISOString() })
    .eq("user_id", userId).eq("horizon", "next_week").is(col, null)
    .then(() => {}, (e: unknown) => console.warn("[coach-notes] mark user consumed failed:", e));
}

// ── The Coach's second front door ───────────────────────────────────────────

/** Tool the Coach uses to DRAFT a note; the athlete taps Save. Nothing is
 *  written server-side — the card saves through the athlete's own session. */
export function buildProposeCoachNoteTool() {
  return {
    name: "propose_coach_note",
    description:
      "Draft a 'Tell your coach' note from what the athlete just said — a week-scale ask about their training " +
      "(more or less of something, go easier/harder, a travel week, equipment for a week). Renders as a card with " +
      "two Save buttons (next week only / until I remove it) and Not now; nothing is saved unless they tap one. AI Programming reads it the next time it writes a " +
      "week; the Engine reads it only when this athlete's AI Sequencing is on. NOT for durable facts (injuries, days per week, a goal shift) — those are " +
      "propose_profile_update.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", maxLength: 200, description: "The note, in the athlete's own words, one line. e.g. \"more chest-to-bar pull-ups\"" },
        horizon: { type: "string", enum: ["next_week", "until_removed"], description: "ONLY when they said how long: next_week (just the coming week) or until_removed (ongoing). Leave it out when they did not say: the card asks them." },
        rationale: { type: "string", maxLength: 200, description: "One athlete-facing sentence: what this note will do." },
      },
      required: ["text", "rationale"],
    },
  };
}

export const COACH_NOTE_PROMPT =
  "\n\nNOTES FOR THE COACH (propose_coach_note): When the athlete asks for a WEEK-SCALE change to their training " +
  "— more or less of a movement or kind of work, go easier or harder next week, a travel or hotel-gym week, " +
  "equipment for a while — draft a note with propose_coach_note. The athlete sees a card with the note and " +
  "two Save buttons (next week only / until I remove it) and Not now; NOTHING is saved unless they tap one. WHO READS A SAVED NOTE DEPENDS ON THE ATHLETE: AI Programming " +
  "reads it the next time it writes a week; the Engine reads it ONLY when the athlete's AI SEQUENCING is ON, when it picks " +
  "their next block, and only from their second Engine month (month one is a fixed assessment). For an Engine athlete with " +
  "AI SEQUENCING OFF the sessions follow a fixed order and a note changes NOTHING in the Engine — never tell them the Engine " +
  "will act on it; say so plainly and that AI Sequencing can be switched on in Settings. Where it is read, a note shapes " +
  "emphasis, dose and movement choice, never the day count. " +
  "ALWAYS call the tool — never write 'save that note' or 'I'll note that' in text: the athlete can only save a " +
  "note you have drafted as a card, and a sentence about saving with no card is a broken promise. " +
  "HOW LONG A NOTE LASTS IS THE ATHLETE'S CHOICE: the card offers 'Next week only' and 'Until I remove it' and they tap one to save. Set horizon ONLY when they said which; when they did not, leave it out and never choose for them or tell them which it will be. Durable facts (injuries, days per week, a goal shift) " +
  "are propose_profile_update instead. A change to HOW MANY DAYS A WEEK they train — fewer or more, even for a " +
  "short while — is ALWAYS a profile update (propose_profile_update days_per_week), NEVER a note: a note cannot " +
  "change the day count, and one that asks for it changes nothing. One card per message. After they save: say when it is read using the " +
  "tool result's own wording for THIS athlete (it is computed from what they hold) — never a general promise. For AI Programming that is the NEXT WEEK, written once every day of the current week has something logged or on its weekly date, whichever comes first. " +
  "If a RECURRING NOTE line is present below, offer once, in one sentence, to make it part of their goal " +
  "(propose_profile_update edit_goal, which shows them their goal box to edit) — only if they agree.";

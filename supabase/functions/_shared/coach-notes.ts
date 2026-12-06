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
import { pullCoachNotes } from "./member-record.ts";

export const NOTE_TTL_DAYS = 21;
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

/**
 * Pure: the member's saved requests as plain lines, one per request. The one
 * text every AI is given (2026-12-06): the coach, the briefing, the Engine
 * and the program writers. Facts only; what an AI is to do with them is in
 * that AI's instructions (SAVED_REQUESTS_RULES_*). "" when there are none.
 */
export function savedRequestsText(notes: CoachNote[]): string {
  const length = (n: CoachNote) => n.horizon === "until_removed" ? "until they remove it" : n.horizon === "this_month" ? "for this month" : "for the next week written";
  return notes
    .map((n) => `- "${n.text.replace(/\s+/g, " ").trim()}" (${length(n)}; asked ${n.created_at.slice(0, 10)})`)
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

/** Every note the athlete has, newest first (the reader filters). The rows
 *  are read by member-record.ts; a read that fails reads as none. */
export async function loadCoachNotes(supa: SupabaseClient, userId: string, limit = 60): Promise<CoachNote[]> {
  try {
    return await pullCoachNotes(supa, userId, limit);
  } catch {
    return [];
  }
}

/** Pure: the requests in force for an audience, under the one heading ("" when
 *  none), and their ids. */
export function savedRequestsBlock(
  notes: CoachNote[],
  audience: NoteAudience,
  at?: NoteReaderPosition | null,
  now: Date = new Date(),
): { text: string; ids: string[] } {
  const active = activeNotes(notes, audience, now, at);
  const lines = savedRequestsText(active);
  return { text: lines ? `${SAVED_REQUESTS_HEADING}\n${lines}` : "", ids: active.map((n) => n.id) };
}

/** The same, reading the requests first. Used by the Engine sequencer. */
export async function buildCoachNotesBlock(
  supa: SupabaseClient,
  userId: string,
  audience: NoteAudience,
  at?: NoteReaderPosition | null,
): Promise<{ text: string; ids: string[] }> {
  try {
    return savedRequestsBlock(await loadCoachNotes(supa, userId), audience, at);
  } catch (e) {
    console.warn(`[coach-notes] load failed for ${userId}:`, e instanceof Error ? e.message : String(e));
    return { text: "", ids: [] };
  }
}

/** Spend 'next_week' notes for a product after it has written with them. */
export async function markNotesConsumed(supa: SupabaseClient, ids: string[], product: NoteProduct): Promise<void> {
  if (ids.length === 0) return;
  const col = product === "engine" ? "consumed_engine_at" : "consumed_programming_at";
  await supa.from("coach_notes").update({ [col]: new Date().toISOString() }).in("id", ids).eq("horizon", "next_week")
    .then(() => {}, (e: unknown) => console.warn("[coach-notes] mark consumed failed:", e));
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
      "Save / Not now; nothing is saved unless they tap Save. AI Programming reads it the next time it writes a " +
      "week; the Engine reads it only when this athlete's AI Sequencing is on. NOT for durable facts (injuries, days per week, a goal shift) — those are " +
      "propose_profile_update.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", maxLength: 200, description: "The note, in the athlete's own words, one line. e.g. \"more chest-to-bar pull-ups\"" },
        horizon: { type: "string", enum: ["next_week", "until_removed"], description: "next_week unless they said it is ongoing." },
        rationale: { type: "string", maxLength: 200, description: "One athlete-facing sentence: what this note will do." },
      },
      required: ["text", "horizon", "rationale"],
    },
  };
}

export const COACH_NOTE_PROMPT =
  "\n\nNOTES FOR THE COACH (propose_coach_note): When the athlete asks for a WEEK-SCALE change to their training " +
  "— more or less of a movement or kind of work, go easier or harder next week, a travel or hotel-gym week, " +
  "equipment for a while — draft a note with propose_coach_note. The athlete sees a card with the note and " +
  "Save / Not now; NOTHING is saved unless they tap Save. WHO READS A SAVED NOTE DEPENDS ON THE ATHLETE: AI Programming " +
  "reads it the next time it writes a week; the Engine reads it ONLY when the athlete's AI SEQUENCING is ON, when it picks " +
  "their next block, and only from their second Engine month (month one is a fixed assessment). For an Engine athlete with " +
  "AI SEQUENCING OFF the sessions follow a fixed order and a note changes NOTHING in the Engine — never tell them the Engine " +
  "will act on it; say so plainly and that AI Sequencing can be switched on in Settings. Where it is read, a note shapes " +
  "emphasis, dose and movement choice, never the day count. " +
  "ALWAYS call the tool — never write 'save that note' or 'I'll note that' in text: the athlete can only save a " +
  "note you have drafted as a card, and a sentence about saving with no card is a broken promise. " +
  "Horizon is next_week unless they say it is ongoing. Durable facts (injuries, days per week, a goal shift) " +
  "are propose_profile_update instead. A change to HOW MANY DAYS A WEEK they train — fewer or more, even for a " +
  "short while — is ALWAYS a profile update (propose_profile_update days_per_week), NEVER a note: a note cannot " +
  "change the day count, and one that asks for it changes nothing. One card per message. After they save: say when it is read using the " +
  "tool result's own wording for THIS athlete (it is computed from what they hold) — never a general promise. For AI Programming that is the NEXT WEEK, written once every day of the current week has something logged or on its weekly date, whichever comes first. " +
  "If a RECURRING NOTE line is present below, offer once, in one sentence, to make it part of their goal " +
  "(propose_profile_update edit_goal, which shows them their goal box to edit) — only if they agree.";

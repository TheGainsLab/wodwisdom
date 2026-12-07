// deno test supabase/functions/_shared/coach-notes_test.ts --no-check
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { activeNotes, recurringNotes, SAVED_REQUESTS_HEADING, SAVED_REQUESTS_RULES_COACH, SAVED_REQUESTS_RULES_ENGINE, savedRequestsText, type CoachNote } from "./coach-notes.ts";

const note = (o: Partial<CoachNote> & { id: string; text: string }): CoachNote => ({
  horizon: "next_week", created_at: "2026-11-12T10:00:00Z", expires_at: null, week_num: null,
  consumed_engine_at: null, consumed_programming_at: null, ...o,
});
const now = new Date("2026-11-12T12:00:00Z");

Deno.test("a next_week note spent by the Engine is gone for the Engine, still there for Programming and the Coach", () => {
  const n = note({ id: "a", text: "more pull-ups", consumed_engine_at: "2026-11-12T11:00:00Z" });
  assertEquals(activeNotes([n], "engine", now).length, 0);
  assertEquals(activeNotes([n], "programming", now).length, 1);
  assertEquals(activeNotes([n], "coach", now).length, 1);
});

Deno.test("an until_removed note is never spent; an expired note is gone for everyone", () => {
  const standing = note({ id: "s", text: "keep running three days", horizon: "until_removed", consumed_engine_at: "2026-11-01T00:00:00Z" });
  const expired = note({ id: "e", text: "hotel gym", expires_at: "2026-11-10T00:00:00Z" });
  assertEquals(activeNotes([standing, expired], "engine", now).map((n) => n.id), ["s"]);
  assertEquals(activeNotes([standing, expired], "coach", now).map((n) => n.id), ["s"]);
});

Deno.test("one saved-requests text for every AI: facts only, the instructions are each AI's own", () => {
  const text = savedRequestsText([note({ id: "a", text: "more  chest-to-bar" }), note({ id: "s", text: "run 3 days", horizon: "until_removed" })]);
  assertEquals(text, '- "more chest-to-bar" (for the next week written; asked 2026-11-12)\n- "run 3 days" (until they remove it; asked 2026-11-12)');
  assertEquals(savedRequestsText([]), "");
  for (const told of ["Honour", "never claim", "AI Programming reads"]) assert(!text.includes(told) && !SAVED_REQUESTS_HEADING.includes(told), told);
  assert(SAVED_REQUESTS_RULES_COACH.includes("never claim one was applied"));
  assert(SAVED_REQUESTS_RULES_ENGINE.includes("never changes the day count"));
  const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
  // The writers' file, the coach, the briefing and the Engine all use the one text.
  assert(read("./member-record-text.ts").includes('savedRequestsText(activeNotes(notes, "programming", now, at))'));
  assert(read("./member-record-text.ts").includes('savedRequestsText(activeNotes(notes, "coach", now, at), { markUsed: true })'));
  assert(read("../chat/index.ts").includes('(has("saved_requests") ? SAVED_REQUESTS_RULES_COACH : "")'));
  assert(read("../workout-review/index.ts").includes('(has("saved_requests") ? SAVED_REQUESTS_RULES_COACH : "")'));
  // The coach is shown a request a written week has used, and told it was used; a builder's text never says so.
  const usedNote = note({ id: "u", text: "easy shoulders", consumed_programming_at: "2026-11-20T00:00:00Z" });
  assert(savedRequestsText([usedNote], { markUsed: true }).endsWith("(for the next week written; asked 2026-11-12; used in a written week)"));
  assert(!savedRequestsText([usedNote]).includes("used in a written week"));
  assert(read("./run-resequence.ts").includes("${coachNotes.text}\\n${SAVED_REQUESTS_RULES_ENGINE}"));
  assert(!read("./coach-notes.ts").includes("formatCoachNotes"));
});

Deno.test("a note written three times on different days is recurring; the same day three times is not", () => {
  const three = [
    note({ id: "1", text: "More chest-to-bar pull-ups", created_at: "2026-10-20T10:00:00Z" }),
    note({ id: "2", text: "more chest to bar pull ups!", created_at: "2026-10-27T10:00:00Z" }),
    note({ id: "3", text: "more chest-to-bar pull-ups", created_at: "2026-11-03T10:00:00Z" }),
    note({ id: "4", text: "hotel gym", created_at: "2026-11-03T10:00:00Z" }),
  ];
  const r = recurringNotes(three);
  assertEquals(r.length, 1);
  assertEquals(r[0].times, 3);
  const sameDay = [1, 2, 3].map((i) => note({ id: String(i), text: "more rowing", created_at: "2026-11-03T10:00:00Z" }));
  assertEquals(recurringNotes(sameDay).length, 0);
});

// ── (2026-11-23) notes are marked used only when read; days are the profile's ──
import { COACH_NOTE_PROMPT, markNotesConsumed, noteIdsForTexts } from "./coach-notes.ts";
import { memorySupa } from "./fixtures/memory-supa.ts";

Deno.test("the ids kept for a job are the active Programming notes whose text its payload carried — not a note written afterwards", () => {
  const at = new Date("2026-11-23T12:00:00Z");
  const n = (id: string, text: string, over: Record<string, unknown> = {}) => ({
    id, text, horizon: "next_week" as const, created_at: "2026-11-22T10:00:00Z", expires_at: null, week_num: null,
    consumed_engine_at: null, consumed_programming_at: null, ...over,
  });
  const notes = [
    n("read-1", "more pull-ups"),
    n("read-2", "go easier this week", { horizon: "until_removed" }),
    n("late", "more rowing"), // written after the payload was built: its text is not in the payload
    n("spent", "more pull-ups", { consumed_programming_at: "2026-11-20T00:00:00Z" }), // already used by Programming
    n("expired", "go easier this week", { expires_at: "2026-11-01T00:00:00Z" }),
  ];
  assertEquals(noteIdsForTexts(notes, ["more pull-ups", "go easier this week"], at), ["read-1", "read-2"]);
  assertEquals(noteIdsForTexts(notes, [], at), []);
  assertEquals(noteIdsForTexts(notes, undefined, at), []);
});

Deno.test("marking by id spends only those one-week notes: a note written while the job ran, and standing notes, are untouched", async () => {
  const db = memorySupa({
    coach_notes: [
      { id: "read", user_id: "U", horizon: "next_week", consumed_programming_at: null },
      { id: "late", user_id: "U", horizon: "next_week", consumed_programming_at: null },
      { id: "standing", user_id: "U", horizon: "until_removed", consumed_programming_at: null },
    ],
  });
  await markNotesConsumed(db.supa, ["read", "standing"], "programming");
  const spent = db.tables.coach_notes.filter((r) => r.consumed_programming_at != null).map((r) => r.id);
  assertEquals(spent, ["read"]);
  await markNotesConsumed(db.supa, [], "programming"); // nothing to mark: no write at all
  assertEquals(db.calls.length, 1);
});

Deno.test("the coach is told a change to days per week is a profile update, never a note", () => {
  assertEquals(COACH_NOTE_PROMPT.includes("HOW MANY DAYS A WEEK"), true);
  assertEquals(/DAYS A WEEK[^.]*is ALWAYS a profile update \(propose_profile_update days_per_week\), NEVER a note/.test(COACH_NOTE_PROMPT), true);
  assertEquals(COACH_NOTE_PROMPT.includes("a note cannot change the day count"), true);
});

// ── "This month" (founder, 2026-11-29): a request kept for one program month ──

Deno.test("a this-month note is read only while writing a week of the same program and month", () => {
  const now = new Date("2026-11-29T12:00:00Z");
  const n = { id: "m", text: "Dumbbells only", horizon: "this_month" as const, program_id: "p1", month_number: 2, created_at: "2026-11-29T00:00:00Z", expires_at: null, week_num: null, consumed_engine_at: null, consumed_programming_at: null };
  const ids = (audience: "engine" | "programming" | "coach", at?: { programId: string | null; month: number | null } | null) => activeNotes([n], audience, now, at).map((x) => x.id);
  assertEquals(ids("programming", { programId: "p1", month: 2 }), ["m"]);
  // The next month of the same program, another program, a new program: not read.
  assertEquals(ids("programming", { programId: "p1", month: 3 }), []);
  assertEquals(ids("programming", { programId: "p2", month: 2 }), []);
  assertEquals(ids("programming", { programId: null, month: 1 }), []);
  // A reader that does not say where it is never gets one; the Engine never does.
  assertEquals(ids("programming"), []);
  assertEquals(ids("engine", { programId: "p1", month: 2 }), []);
  // The coach sees it while the athlete is in that month.
  assertEquals(ids("coach", { programId: "p1", month: 2 }), ["m"]);
  assertEquals(ids("coach", { programId: "p1", month: 3 }), []);
  // Being read does not spend it: every remaining week of the month is written from it.
  assertEquals(activeNotes([{ ...n, consumed_programming_at: "2026-11-29T01:00:00Z" }], "programming", now, { programId: "p1", month: 2 }).length, 1);
  assert(savedRequestsText([n]).includes("(for this month; asked 2026-11-29)"));
});

Deno.test("the generator says which program and month it is writing when it reads the notes", () => {
  const payload = Deno.readTextFileSync(new URL("./build-writer-payload.ts", import.meta.url));
  assert(payload.includes('activeNotes(sections.saved_requests.data, "programming", new Date(), { programId: options.programId ?? null, month: monthNumber })'));
  const gen = Deno.readTextFileSync(new URL("../generate-program-v3/index.ts", import.meta.url));
  assert(gen.includes("programId: rs.continuation.programId ?? null,"));
});

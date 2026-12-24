// deno test supabase/functions/_shared/coach-notes_test.ts --no-check
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { activeNotes, markNotesConsumed, noteExpiry, noteViews, recurringNotes, SAVED_REQUESTS_HEADING, SAVED_REQUESTS_RULES_COACH, SAVED_REQUESTS_RULES_ENGINE, savedRequestsText, usedForWeek, type CoachNote } from "./coach-notes.ts";

const note = (o: Partial<CoachNote> & { id: string; text: string }): CoachNote => ({
  horizon: "next_week", created_at: "2026-11-12T10:00:00Z", expires_at: null, week_num: null,
  consumed_engine_at: null, consumed_programming_at: null, ...o,
});
const now = new Date("2026-11-12T12:00:00Z");

// The "asked" date is the member's own date: their saved zone is given (D96).
const Z = { timezone: "UTC" };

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
  const text = savedRequestsText([note({ id: "a", text: "more  chest-to-bar" }), note({ id: "s", text: "run 3 days", horizon: "until_removed" })], Z);
  assertEquals(text, '- "more chest-to-bar" (for the next week written; asked 2026-11-12)\n- "run 3 days" (until they remove it; asked 2026-11-12)');
  assertEquals(savedRequestsText([]), "");
  for (const told of ["Honour", "never claim", "AI Programming reads"]) assert(!text.includes(told) && !SAVED_REQUESTS_HEADING.includes(told), told);
  assert(SAVED_REQUESTS_RULES_COACH.includes("never claim one was applied"));
  assert(SAVED_REQUESTS_RULES_ENGINE.includes("never changes the day count"));
  const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
  // The writers' file, the coach, the briefing and the Engine all use the one text.
  assert(read("./member-record-text.ts").includes('savedRequestsText(activeNotes(notes, "programming", now, at), { timezone })'));
  assert(read("./member-record-text.ts").includes('savedRequestsText(activeNotes(notes, "coach", now, at), { markUsed: true, timezone })'));
  assert(read("../chat/index.ts").includes('(has("saved_requests") ? SAVED_REQUESTS_RULES_COACH : "")'));
  assert(read("../workout-review/index.ts").includes('(has("saved_requests") ? SAVED_REQUESTS_RULES_COACH : "")'));
  // The coach is shown a request a written week has used, and told it was used; a builder's text never says so.
  const usedNote = note({ id: "u", text: "easy shoulders", consumed_programming_at: "2026-11-20T00:00:00Z" });
  assert(savedRequestsText([usedNote], { markUsed: true, ...Z }).endsWith("(for the next week written; asked 2026-11-12; used in a written week)"));
  assert(!savedRequestsText([usedNote]).includes("used in a written week"));
  assert(read("./run-resequence.ts").includes("${coachNotes.text}\\n${SAVED_REQUESTS_RULES_ENGINE}"));
  assert(!read("./coach-notes.ts").includes("formatCoachNotes"));
  // Their own date, not the UTC date part: saved at 02:00 UTC on the 13th is still the 12th in Los Angeles.
  assert(savedRequestsText([note({ id: "z", text: "late", created_at: "2026-11-13T02:00:00Z" })], { timezone: "America/Los_Angeles" }).includes("asked 2026-11-12"));
  // With no zone given the date is not called the day they asked: it is the saved date, named as UTC.
  assert(savedRequestsText([note({ id: "z", text: "late", created_at: "2026-11-13T02:00:00Z" })]).includes("saved 2026-11-13 UTC"));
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
import { COACH_NOTE_PROMPT, noteIdsForTexts } from "./coach-notes.ts";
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
  assert(savedRequestsText([n], Z).includes("(for this month; asked 2026-11-29)"));
});

Deno.test("the generator says which program and month it is writing when it reads the notes", () => {
  const payload = Deno.readTextFileSync(new URL("./build-writer-payload.ts", import.meta.url));
  assert(payload.includes('activeNotes(sections.saved_requests.data, "programming", new Date(), { programId: options.programId ?? null, month: monthNumber })'));
  const gen = Deno.readTextFileSync(new URL("../generate-program-v3/index.ts", import.meta.url));
  assert(gen.includes("programId: rs.continuation.programId ?? null,"));
});

Deno.test("a used request says which week it was used for, from what the writer stored (2026-12-17)", () => {
  const used = (o: Partial<CoachNote>) => note({ id: "u", text: "easy shoulders", consumed_programming_at: "2026-11-20T00:00:00Z", ...o });
  // The week is named as every reader is given it: the pages' number, with its place in the month after the first.
  assert(savedRequestsText([used({ used_month_number: 2, used_week_num: 2 })], { markUsed: true, ...Z })
    .endsWith("(for the next week written; asked 2026-11-12; used to write Week 6 (Month 2, Week 2))"));
  assert(savedRequestsText([used({ used_month_number: 1, used_week_num: 3 })], { markUsed: true }).includes("used to write Week 3)"));
  // Used before the week was stored: said as before, no week made up.
  assert(savedRequestsText([used({})], { markUsed: true }).endsWith("; used in a written week)"));
  assertEquals(usedForWeek({ used_month_number: 2, used_week_num: 1 }), { month: 2, week: 1, running_week: 5 });
  assertEquals(usedForWeek({ used_month_number: null, used_week_num: 2 }), null);
});

Deno.test("the notes as the pages show them: the chip and the used line are the server's", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const views = noteViews([
    note({ id: "old", text: "expired", created_at: "2026-11-01T00:00:00Z", expires_at: "2026-11-22T00:00:00Z" }),
    note({ id: "a", text: "more pull-ups", created_at: "2026-12-10T00:00:00Z", expires_at: "2026-12-31T00:00:00Z", week_num: 5 }),
    note({ id: "b", text: "no squats", created_at: "2026-12-07T00:00:00Z", expires_at: "2026-12-28T00:00:00Z", week_num: 5, consumed_programming_at: "2026-12-07T04:00:00Z", used_month_number: 2, used_week_num: 2 }),
    note({ id: "c", text: "older, used", created_at: "2026-12-06T00:00:00Z", expires_at: "2026-12-27T00:00:00Z", week_num: 2, consumed_programming_at: "2026-12-06T04:00:00Z" }),
    note({ id: "d", text: "run 3 days", created_at: "2026-12-05T00:00:00Z", horizon: "until_removed", expires_at: null }),
    note({ id: "e", text: "deload", created_at: "2026-12-04T00:00:00Z", horizon: "this_month", expires_at: "2027-01-08T00:00:00Z" }),
    note({ id: "f", text: "engine", created_at: "2026-12-03T00:00:00Z", expires_at: "2026-12-24T00:00:00Z", consumed_engine_at: "2026-12-03T05:00:00Z" }),
  ], now);
  // Unexpired only, newest first.
  assertEquals(views.map((v) => v.id), ["a", "b", "c", "d", "e", "f"]);
  assertEquals(views.map((v) => v.label), ["next week", "used for Week 6", "read by Programming", "until removed", "this month", "read by Engine"]);
  // The line under a finished week: the stored week, never the week it was typed under plus one.
  assertEquals(views.map((v) => v.used_line), ["", " · used for Week 6", " · used, week not recorded", "", "", ""]);
  assertEquals(views[1], { id: "b", text: "no squats", horizon: "next_week", program_id: null, week_num: 5, created_at: "2026-12-07T00:00:00Z", label: "used for Week 6", used_line: " · used for Week 6" });
});

Deno.test("how long a request lasts is set by the server: 21 days, 35 days, or until removed", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  assertEquals(noteExpiry("next_week", now), "2026-12-22T00:00:00.000Z");
  assertEquals(noteExpiry("this_month", now), "2027-01-05T00:00:00.000Z");
  assertEquals(noteExpiry("until_removed", now), null);
  const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
  // The pages write no note themselves and work out no expiry and no week.
  const lib = read("../../../src/lib/coachNotes.ts");
  const box = read("../../../src/components/CoachNotesBox.tsx");
  for (const gone of ["from('coach_notes')", "expires_at", "864e5", "TTL_DAYS", "consumed_"]) assert(!lib.includes(gone) && !box.includes(gone), gone);
  assert(!box.includes("weekNum ?? 0") && box.includes("{n.used_line}") && box.includes("{n.label}"));
  assert(lib.includes("functions.invoke('coach-notes'"));
  const fn = read("../coach-notes/index.ts");
  assert(fn.includes("expires_at: noteExpiry(horizon)") && fn.includes(".eq(\"user_id\", user.id)") && fn.includes("noteViews(await pullCoachNotes("));
  // A page cannot make a this-month request, and cannot send the used-for-week record.
  assert(!fn.includes("used_month_number") && !fn.includes("used_week_num") && fn.includes('const PAGE_HORIZONS = ["next_week", "until_removed"]'));
});

Deno.test("marking a request used stores the week just written; before the columns exist it is still marked", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const supa = (failOn: RegExp | null) => ({
    from: () => ({ update: (row: Record<string, unknown>) => ({ in: () => ({ eq: () => { calls.push(row); return Promise.resolve({ error: failOn && Object.keys(row).some((k) => failOn.test(k)) ? { message: 'column "used_month_number" does not exist' } : null }); } }) }) }),
  });
  await markNotesConsumed(supa(null) as never, ["n1"], "programming", { month: 2, week: 3 });
  assertEquals([calls[0].used_month_number, calls[0].used_week_num, typeof calls[0].consumed_programming_at], [2, 3, "string"]);
  calls.length = 0;
  await markNotesConsumed(supa(/used_/) as never, ["n1"], "programming", { month: 2, week: 3 });
  assertEquals(calls.length, 2);
  assertEquals(Object.keys(calls[1]), ["consumed_programming_at"]);
  // The Engine stores no week: it writes none.
  calls.length = 0;
  await markNotesConsumed(supa(null) as never, ["n1"], "engine");
  assertEquals(Object.keys(calls[0]), ["consumed_engine_at"]);
  calls.length = 0;
  await markNotesConsumed(supa(null) as never, [], "programming", { month: 1, week: 1 });
  assertEquals(calls.length, 0);
});

Deno.test("a request that only repeats a saved one is found, so it is not saved twice", async () => {
  const { repeatedRequest, requestKey } = await import("./coach-notes.ts");
  assertEquals(requestKey("  No Sit-Ups.  "), requestKey("no  sit-ups"));
  const saved = [
    note({ id: "a", text: "No sit-ups.", horizon: "until_removed" }),
    note({ id: "b", text: "Cap metcons at 8 minutes", horizon: "this_month", program_id: "p1", month_number: 2 }),
    note({ id: "c", text: "Easier week", horizon: "next_week", consumed_programming_at: "2026-11-12T11:00:00Z" }),
    note({ id: "d", text: "More squats", horizon: "until_removed", expires_at: "2026-11-01T00:00:00Z" }),
  ];
  // The same words, kept for the same length: the one already saved.
  assertEquals(repeatedRequest(saved, { text: "no sit-ups", horizon: "until_removed" }, now)?.id, "a");
  // Kept for a different length, it is a different request.
  assertEquals(repeatedRequest(saved, { text: "No sit-ups.", horizon: "next_week" }, now), null);
  // This month: the same program and month only.
  assertEquals(repeatedRequest(saved, { text: "Cap metcons at 8 minutes", horizon: "this_month", programId: "p1", month: 2 }, now)?.id, "b");
  assertEquals(repeatedRequest(saved, { text: "Cap metcons at 8 minutes", horizon: "this_month", programId: "p1", month: 3 }, now), null);
  // A next-week request already read, and one that has ended, are no longer in force: the new one is saved.
  assertEquals(repeatedRequest(saved, { text: "Easier week", horizon: "next_week" }, now), null);
  assertEquals(repeatedRequest(saved, { text: "More squats", horizon: "until_removed" }, now), null);
  // Different words are a different request, and an empty one matches nothing.
  assertEquals(repeatedRequest(saved, { text: "No sit-ups or V-ups", horizon: "until_removed" }, now), null);
  assertEquals(repeatedRequest(saved, { text: "  ", horizon: "until_removed" }, now), null);
  // The chat looks before it saves, and is told what "going forward" means.
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assert(chat.indexOf("repeatedRequest(mine") > 0 && chat.indexOf("repeatedRequest(mine") < chat.indexOf('source: "coach"'), "the look comes before the save");
  assert(chat.includes("'going forward', 'from now on', 'further on', 'always', 'never' and 'until I say' all mean for good"));
});

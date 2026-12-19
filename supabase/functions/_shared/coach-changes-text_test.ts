// deno test supabase/functions/_shared/coach-changes-text_test.ts --no-check --allow-all
//
// THE COACH IS TOLD WHICH CHANGES IT MADE ARE SAVED, AND WHICH WERE UNDONE
// (founder, 2026-12-10).
//
// The coach swapped the air bike for the rower at a member's request. On the
// member's next message it said "I haven't actually saved it yet" and made
// the change again: it was shown its own words and nothing that said the
// change was saved. The record of the change was in the database all along.
//
//   1. a change in force is written: when, which block, what they asked, and
//      the block as it was before;
//   2. a change the member undid is written as undone, with the day;
//   3. a change that never applied, or whose block the text does not hold, is
//      not written;
//   4. it is a section of the coach's text, beside the program, and no
//      builder reads it;
//   5. the chat and the briefing read the record with it, and the coach's
//      rule points at it;
//   6. an Undo is saved as "undone", and the database allows that value.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { COACH_CHANGES_TITLE, coachChangesText } from "./coach-changes-text.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS } from "./member-record-text.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

const DAYS = [{ id: "d3", week_num: 1, day_num: 3, month_number: 1 }];
const BLOCKS = [{ id: "b1", program_workout_id: "d3", block_type: "metcon" }];
const BEFORE = {
  block_type: "metcon", block_scheme: "EMOM 12", time_cap_seconds: 720,
  movements: [
    { movement: "Power Clean", reps: 4, weight: 135, weight_unit: "lbs" },
    { movement: "Burpee", reps: 8 },
    { movement: "Air Bike", calories: 12 },
  ],
};
const change = (over: Record<string, unknown>) => ({
  id: "c1", block_id: "b1", request: "ok. can we change that Air Bike to rowing? My bike is broken",
  original: BEFORE, proposal: {}, outcome: "accepted", created_at: "2026-12-10T15:00:00Z", resolved_at: "2026-12-10T15:00:05Z", ...over,
});

Deno.test("1. a change in force: when, which block, what they asked, and the block as it was before", () => {
  const text = coachChangesText([change({})], DAYS, BLOCKS, "America/New_York");
  const lines = text.split("\n");
  assertEquals(lines[0], `- 2026-12-10, Week 1 Day 3 Metcon. They asked: "ok. can we change that Air Bike to rowing? My bike is broken". Applied; no Undo is recorded for it. Before this change the block was:`);
  assert(text.includes("EMOM 12"), text);
  for (const m of ["Power Clean", "135lbs", "Burpee", "Air Bike", "12 cal"]) assert(text.includes(m), `${m} missing:\n${text}`);
  // What the block holds now is in THEIR PROGRAM: it is not written here.
  assert(!/row/i.test(text.split("\n").slice(1).join("\n")), text);
});

Deno.test("1b. the date is the member's own: a change late in the evening is not dated the next day", () => {
  const text = coachChangesText([change({ created_at: "2026-12-11T03:30:00Z" })], DAYS, BLOCKS, "America/Los_Angeles");
  assert(text.startsWith("- 2026-12-10, "), text);
});

Deno.test("2. a change the member undid is written as undone, with the day, and nothing more", () => {
  const text = coachChangesText([change({ outcome: "undone", resolved_at: "2026-12-11T16:00:00Z" })], DAYS, BLOCKS, "America/New_York");
  assertEquals(text, `- 2026-12-10, Week 1 Day 3 Metcon. They asked: "ok. can we change that Air Bike to rowing? My bike is broken". They tapped Undo on 2026-12-11: the block was put back as it was before this change.`);
});

Deno.test("3. a change that never applied, or whose block the text does not hold, is not written", () => {
  assertEquals(coachChangesText([change({ outcome: "refused" }), change({ outcome: null })], DAYS, BLOCKS, "UTC"), "");
  // A change to a block that was not read is counted and said, not passed over (D94).
  assertEquals(coachChangesText([change({ block_id: "a-block-of-an-older-month" })], DAYS, BLOCKS, "UTC"),
    "(1 more change is on record for a block that is not in the two months of their program read here; it is not listed.)");
  assertEquals(coachChangesText([], DAYS, BLOCKS, "UTC"), "");
});

Deno.test("3b. the newest change is first", () => {
  const text = coachChangesText([
    change({ id: "old", request: "first", created_at: "2026-12-08T15:00:00Z" }),
    change({ id: "new", request: "second", created_at: "2026-12-10T15:00:00Z" }),
  ], DAYS, BLOCKS, "UTC");
  assert(text.indexOf('"second"') < text.indexOf('"first"'), text);
});

Deno.test("4. it is a section of the coach's text, beside the program, and no builder reads it", () => {
  const coach = COACH_SECTIONS as readonly string[];
  assert(coach.includes("coach_changes"));
  assert(coach.indexOf("coach_changes") > coach.indexOf("program") && coach.indexOf("coach_changes") < coach.indexOf("last_month_metcons"));
  assert(!(BUILDER_SECTIONS as readonly string[]).includes("coach_changes"));
  const src = read("./member-record-text.ts");
  assert(src.includes(`{ key: "coach_changes", title: COACH_CHANGES_TITLE, text: coachChanges, read: !!r.coach_changes }`));
  assertEquals(COACH_CHANGES_TITLE, "CHANGES THE COACH MADE TO THEIR PROGRAM (each was saved when it was made)");
});

Deno.test("5. the chat and the briefing read the record with it, and the coach's rule points at it", () => {
  const chat = read("../chat/index.ts"), review = read("../workout-review/index.ts");
  for (const src of [chat, review]) assert(src.includes(`["account", "engine_detail", "coach_changes"`));
  assert(chat.includes("or it is listed in CHANGES THE COACH MADE TO THEIR PROGRAM"));
  assert(chat.includes("A change listed there as in force is made: do not make it again."));
  // The conversation the app sends back is not where the coach learns it.
  assert(!chat.includes("The app's receipt"));
});

Deno.test("6. an Undo is saved as \"undone\", and the database allows that value", () => {
  const apply = read("../apply-block-edit/index.ts");
  assert(apply.includes(`.update({ outcome: "undone", resolved_at: new Date().toISOString() })`));
  const sql = read("../../migrations/20261210100000_ai_edit_log_undone.sql");
  assert(sql.includes("CHECK (outcome IN ('accepted', 'refused', 'undone'))"));
});

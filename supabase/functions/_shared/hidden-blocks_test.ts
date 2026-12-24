// deno test supabase/functions/_shared/hidden-blocks_test.ts --no-check --allow-read --allow-env
//
// A hidden block (owner, 2026-12-24): the member asked the coach to hide it.
// It is still written and the coach still reads it. The member is not shown
// it, and it does not count toward a day being done. No block is deleted.
//
// The danger the counting rule's own file records (day-block-count.ts): a
// block that is counted but cannot be logged leaves a day "in progress" for
// good. So every count of a day's written blocks goes through one rule, and
// these tests hold that each of them does.
import { assert, assertEquals } from "jsr:@std/assert";
import { writtenBlockCounts } from "./day-block-count.ts";
import { dayLogAnswer, hiddenLine, type SavedDayBlock } from "./day-log-answer.ts";
import { dayProgress } from "./training-calendar-answer.ts";
import { repoFile } from "./lock-files.ts";

const saved = (sort_order: number, block_type: string, o: Partial<SavedDayBlock> = {}): SavedDayBlock => ({
  sort_order, block_type, rx: true, rpe: 7, notes: null, score: null, capped: false,
  // One set done: a block saved with work in it is a logged block.
  entries: [{ movement: "Back Squat", set_number: 1, reps: 5, hold_seconds: null, distance: null, distance_unit: null, weight: 100, rpe: null, calories: null, faults_observed: null, completed: true, skip_reason: null }] as never,
  ...o,
});
const WRITTEN = [
  { sort_order: 0, block_type: "warm-up" },
  { sort_order: 1, block_type: "skills", hidden: true },
  { sort_order: 2, block_type: "strength" },
  { sort_order: 3, block_type: "accessory", hidden: true },
  { sort_order: 4, block_type: "metcon" },
];

Deno.test("the rule: a written block counts when its type counts and it is not hidden", () => {
  assertEquals(writtenBlockCounts({ block_type: "strength" }), true);
  assertEquals(writtenBlockCounts({ block_type: "strength", hidden: false }), true);
  assertEquals(writtenBlockCounts({ block_type: "strength", hidden: null }), true);
  assertEquals(writtenBlockCounts({ block_type: "strength", hidden: true }), false);
  assertEquals(writtenBlockCounts({ block_type: "warm-up" }), false);
  assertEquals(writtenBlockCounts({ block_type: null }), false);
});

Deno.test("the day: hidden blocks are not counted and not left to log, and one line says they are hidden", () => {
  const part = dayLogAnswer({ written: WRITTEN, saved: [saved(2, "strength")], units: "lbs" });
  assertEquals([part.total, part.complete, part.count_line, part.left_line], [2, false, "1 of 2 blocks logged.", "Still to log: Metcon."]);
  assertEquals(part.hidden_line, "Skills and Accessory blocks hidden. Ask the coach to show them.");
  // With the two shown blocks logged, the day is done: the hidden ones do not hold it open.
  const done = dayLogAnswer({ written: WRITTEN, saved: [saved(2, "strength"), saved(4, "metcon")], units: "lbs" });
  assertEquals([done.total, done.complete], [2, true]);
  // Nothing hidden: no line.
  assertEquals(dayLogAnswer({ written: WRITTEN.map((b) => ({ ...b, hidden: false })), saved: [], units: "lbs" }).hidden_line, "");
  assertEquals(hiddenLine(["Skills"]), "Skills block hidden. Ask the coach to show it.");
  assertEquals(hiddenLine(["Skills", "Accessory", "Metcon"]), "Skills, Accessory and Metcon blocks hidden. Ask the coach to show them.");
});

Deno.test("a day with every counted block hidden has nothing to do and is not complete", () => {
  const all = WRITTEN.map((b) => ({ ...b, hidden: true }));
  const a = dayLogAnswer({ written: all, saved: [], units: "lbs" });
  assertEquals([a.total, a.complete, a.trained], [0, false, false]);
  assertEquals(dayProgress(all, new Set()), { total: 0, logged: 0, complete: false });
});

Deno.test("the calendar counts the same blocks as the day", () => {
  assertEquals(dayProgress(WRITTEN, new Set([2])), { total: 2, logged: 1, complete: false });
  assertEquals(dayProgress(WRITTEN, new Set([2, 4])), { total: 2, logged: 2, complete: true });
});

Deno.test("every count of a day's written blocks uses the one rule, and each read that feeds one asks for the mark", () => {
  for (const f of ["day-log-answer.ts", "program-position-answer.ts", "training-calendar-answer.ts"]) {
    const src = (repoFile(`supabase/functions/_shared/${f}`) ?? "");
    assert(src.includes("writtenBlockCounts"), `${f} counts written blocks through the rule`);
  }
  const record = (repoFile("supabase/functions/_shared/member-record.ts") ?? "");
  assert(record.includes('"id, program_workout_id, block_type, sort_order, hidden, scheme_format"'), "the calendar's read asks for hidden");
  assert(record.includes('"program_workout_id, block_type, hidden"'), "the position's read asks for hidden");
  assert(record.includes("block_intent, time_cap_seconds, hidden"), "the day's read asks for hidden");
  // The save that finishes a day counts the written blocks in the database: hidden ones are left out there too.
  const save = (repoFile("supabase/functions/save-workout-block/index.ts") ?? "");
  assert(/program_blocks_v2[\s\S]{0,220}\.eq\("hidden", false\)/.test(save), "the save's count leaves hidden blocks out");
});

Deno.test("the member's pages do not show a hidden block, and no page sets the mark", () => {
  for (const f of ["src/pages/DayPage.tsx", "src/pages/ProgramDetailPage.tsx", "src/pages/TrainingLogPage.tsx"]) {
    const src = (repoFile(f) ?? "");
    assert(/from\('program_blocks_v2'\)[\s\S]{0,400}\.eq\('hidden', false\)/.test(src), `${f} leaves hidden blocks out of its read`);
    assert(!/hidden:\s*(true|false)/.test(src), `${f} does not set hidden`);
  }
  assert((repoFile("src/pages/DayPage.tsx") ?? "").includes("day.hidden_line"), "the day page shows the line");
});

// deno test supabase/functions/_shared/program-evidence_month_test.ts --no-check --allow-env
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { evidenceFromRecord, writtenDaysEvidence } from "./program-evidence.ts";
import { recordOf } from "./fixtures/record-of.ts";
import { buildComposerUserMessage } from "./metcon-composer.ts";
// deno-lint-ignore no-explicit-any
type Any = any;

const pw = (id: string, month: number, week: number, day: number) => ({ id, month_number: month, week_num: week, day_num: day, status: "written" });
const RECORD = recordOf({
  program_workouts: [pw("m1w1", 1, 1, 1), pw("m2w1", 2, 1, 1), pw("m2w2", 2, 2, 1), pw("m2w3", 2, 3, 1)],
  workout_logs: [{ id: "old", source_id: "m1w1", status: "completed", workout_date: "2026-10-20" }, { id: "new", source_id: "m2w1", status: "completed", workout_date: "2026-11-20" }],
  workout_log_blocks: [{ id: "bo", log_id: "old", block_type: "strength", block_label: "Strength" }, { id: "bn", log_id: "new", block_type: "strength", block_label: "Strength" }],
  workout_log_entries: [
    { log_id: "old", block_id: "bo", movement: "Back Squat", sets: 1, reps: 5, weight: 100, weight_unit: "kg", completed: true, sort_order: 0 },
    { log_id: "new", block_id: "bn", movement: "Back Squat", sets: 1, reps: 5, weight: 105, weight_unit: "kg", completed: true, sort_order: 0 },
  ],
});

Deno.test("progress evidence is read from the CURRENT month only", () => {
  // Week 3 of month 2: weeks 1 and 2 of month 2, and nothing of month 1.
  assertEquals(evidenceFromRecord(RECORD, 3, 2).map((d) => `${d.week}:${d.status}:${d.date}`), ["1:logged:2026-11-20", "2:not_done:null"]);
});

Deno.test("the member's file is given the written days of ONE month, and nothing when none is logged", () => {
  const e = writtenDaysEvidence(RECORD, 2);
  assert(e.text.includes("W1D1 (2026-11-20)"), e.text);
  assertEquals(e.text.includes("2026-10-20"), false);
  assertEquals(e.text.includes("WHAT THE ATHLETE ACTUALLY DID"), false); // the heading is the section's title
  assert(e.dayIds.length > 0);
  // Untrained days are not listed here: the file says which days are trained in its own section.
  assertEquals(e.text.includes("NOT DONE"), false);
  assertEquals(e.text.includes("not done"), false);
  assertEquals(writtenDaysEvidence(RECORD, 4), { text: "", dayIds: [] });
});

const COMPOSER_BASE: Any = {
  slots: [], member_file: "=== THEIR NUMBERS ===\n- Lifts: back squat 120", vocabulary: [],
  examples: "", articles: "", engine_training: null,
};

Deno.test("conditioning is sized in the athlete's own unit: a kilo athlete is given every weight in kg", () => {
  const kg = buildComposerUserMessage({ ...COMPOSER_BASE, units: "kg" });
  assertEquals(kg.includes("Their weights are in kg."), true);
  const lbs = buildComposerUserMessage({ ...COMPOSER_BASE, units: "lbs" });
  assertEquals(lbs.includes("Their weights are in lbs."), true);
  assertEquals(buildComposerUserMessage(COMPOSER_BASE).includes("Their weights are in lbs."), true); // unset stays lbs
});

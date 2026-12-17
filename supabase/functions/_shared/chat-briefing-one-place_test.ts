// deno test supabase/functions/_shared/chat-briefing-one-place_test.ts --no-check --allow-all
//
// THE CHAT AND THE BRIEFING ADD NOTHING ABOUT THE MEMBER BESIDE THE MEMBER'S
// TEXT, AND CODE LABELS NOTHING (founder, 2026-12-09: "info should be in one
// place, one time"; "the code guessing needs to stop").
//
//   1. the program day open on their screen is a section of the member's
//      text, written once: THEIR PROGRAM names that day and does not write it
//      a second time;
//   2. with no day open, THEIR PROGRAM writes every day and there is no such
//      section; a program writer is never given the section;
//   3. the chat builds no "TODAY'S TRAINING" of its own and says nothing
//      about which day is "today's";
//   4. the chat sends no second copy of their outside training, and nothing
//      tells the coach what to do with one;
//   5. the briefing labels no block from the words in it, and has no notes
//      that hang on such a label.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ACTIVITY_RULES_COACH } from "./athlete-activities.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS, memberTextFromRecord, sectionsText } from "./member-record-text.ts";
import { loadMemberRecord } from "./member-record.ts";
import { formatProgramContext, OPEN_DAY_LINE } from "./training-program.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

/** A database that answers each table with the rows given. */
function db(tables: Record<string, unknown[]>) {
  const supa: Any = {
    from(table: string) {
      const answer = (one: boolean) => {
        const rows = tables[table] ?? [];
        return Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
      };
      let none = false;
      const q: Any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (ok: Any, bad: Any) => (none ? Promise.resolve({ data: [], error: null }) : answer(false)).then(ok, bad);
          if (prop === "maybeSingle" || prop === "single") return () => answer(true);
          if (prop === "not") return () => { none = true; return q; };
          return () => q;
        },
      });
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  return supa;
}

const move = (block_id: string, movement: string) => ({
  block_id, movement, sets: 5, reps: 5, rep_scheme: null, calories: null, weight: 100, weight_unit: "kg", rpe: null, time_seconds: null,
  distance: null, distance_unit: null, distance_scheme: null, cal_scheme: null, max_effort: null, cardio_modality: null, scaling_note: null, target_pct_1rm: null, sort_order: 1,
});
const TABLES = {
  athlete_profiles: [{ age: 40, gender: "female", units: "kg", lifts: { back_squat: 120 }, days_per_week: 3 }],
  programs: [{ id: "P", name: "Program", program_version: "v3" }],
  program_workouts: [
    { id: "d1", week_num: 1, day_num: 1, workout_text: null, sort_order: 1, status: "written", month_number: 1 },
    { id: "d2", week_num: 1, day_num: 2, workout_text: null, sort_order: 2, status: "written", month_number: 1 },
  ],
  program_month_skeletons: [{ id: "s1", month_number: 1, skeleton: { weeks: [] }, composed_metcons: null, written_weeks: [], replan_count: 0, built_from: null }],
  program_blocks_v2: [
    { id: "b1", program_workout_id: "d1", block_type: "strength", block_label: null, block_scheme: "5 x 5", time_cap_seconds: null, sort_order: 1 },
    { id: "b2", program_workout_id: "d2", block_type: "strength", block_label: null, block_scheme: "5 x 5", time_cap_seconds: null, sort_order: 1 },
  ],
  program_movements_v2: [move("b1", "ZZ-OTHER-DAY-LIFT"), move("b2", "ZZ-OPEN-DAY-LIFT")],
  profiles: [{ timezone: "UTC" }],
  movements: [{ display_name: "Back Squat" }],
};
const record = await loadMemberRecord(db(TABLES), "u", { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS });
const count = (text: string, what: string) => text.split(what).length - 1;
const OPEN_DAY = "Week 1, Day 2:\nStrength\n5 x 5\nZZ-OPEN-DAY-LIFT — 5×5 · 100kg";

Deno.test("1. the day open on their screen is in the member's text once, and THEIR PROGRAM names it without writing it again", () => {
  const file = memberTextFromRecord(record, { reader: "coach", openWorkoutId: "d2", programDay: OPEN_DAY });
  const text = sectionsText(file, COACH_SECTIONS);
  assertEquals(count(text, "ZZ-OPEN-DAY-LIFT"), 1, "the open day's lift is written once");
  assertEquals(count(text, "THE PROGRAM DAY OPEN ON THEIR SCREEN"), 1);
  const day = file.sections.find((s) => s.key === "program_day")!;
  assertEquals(day.text, OPEN_DAY);
  const program = file.sections.find((s) => s.key === "program")!.text;
  assert(program.includes("=== Week 1, Day 2 ===\nThe day page open on their screen now."), program);
  assert(!program.includes("ZZ-OPEN-DAY-LIFT"));
  // Every other day is still written in full.
  assert(program.includes("ZZ-OTHER-DAY-LIFT"));
  // The section comes straight after their program.
  assertEquals(COACH_SECTIONS.indexOf("program_day"), COACH_SECTIONS.indexOf("program") + 1);
});

Deno.test("2. with no day open THEIR PROGRAM writes every day, and a program writer is never given the section", () => {
  const file = memberTextFromRecord(record, { reader: "coach" });
  const text = sectionsText(file, COACH_SECTIONS);
  assertEquals(count(text, "ZZ-OPEN-DAY-LIFT"), 1);
  assert(!text.includes("THE PROGRAM DAY OPEN ON THEIR SCREEN"));
  assert(!text.includes("open on their screen now"));
  // An id with no text written for it marks nothing: the day stays in full.
  const idOnly = sectionsText(memberTextFromRecord(record, { reader: "coach", openWorkoutId: "d2" }), COACH_SECTIONS);
  assertEquals(count(idOnly, "ZZ-OPEN-DAY-LIFT"), 1);
  assert(!(BUILDER_SECTIONS as readonly string[]).includes("program_day"));
  // A program of the older kind, one line a day: the same rule.
  const old = formatProgramContext({ name: "Old" } as Any, [
    { id: "a", week_num: 1, day_num: 1, workout_text: "ZZ-A", sort_order: 1 },
    { id: "b", week_num: 1, day_num: 2, workout_text: "ZZ-B", sort_order: 2 },
  ], "b");
  assert(old.includes("Week 1, Day 1: ZZ-A") && old.includes(`Week 1, Day 2: ${OPEN_DAY_LINE}`) && !old.includes("ZZ-B"), old);
});

Deno.test("3. the chat builds no TODAY'S TRAINING of its own and never calls the open day today's", () => {
  const chat = read("../chat/index.ts");
  for (const gone of ["TODAY'S TRAINING", "today's training", "today's workout", "workoutContext"]) assert(!chat.includes(gone), `chat/index.ts still has "${gone}"`);
  // The day's text goes into the member's text, and nowhere else in the prompt.
  assertEquals(count(chat, "programDay,"), 1);
  assert(chat.includes("programDay = `${weekLabel(workout.month_number ?? 1, workout.week_num)}, Day ${workout.day_num}:\\n${workoutText}`;"));
  const athlete = chat.slice(chat.indexOf("const systemAthlete ="), chat.indexOf("const systemAthlete =") + 600);
  assert(athlete.includes('sectionsText(file, read) +') && !athlete.includes("programDay"));
});

Deno.test("4. the chat sends no second copy of their outside training, and no line says what to do with one", () => {
  const chat = read("../chat/index.ts"), edit = read("./block-edit.ts"), acts = read("./athlete-activities.ts");
  for (const [name, src] of [["chat/index.ts", chat], ["block-edit.ts", edit], ["athlete-activities.ts", acts]] as const) {
    for (const gone of ["RECENT OUTSIDE TRAINING", "recentOutsideTraining", "buildRecentLoadLine"]) assert(!src.includes(gone), `${name} still has "${gone}"`);
  }
  assert(!ACTIVITY_RULES_COACH.includes("RECENT OUTSIDE TRAINING"));
  assert(!chat.includes("outsideTrainingFromRows"));
});

Deno.test("5. the briefing labels no block from the words in it", () => {
  const briefing = read("../workout-review/index.ts");
  for (const gone of ["detectSessionIntent", "applyIntentModifier", "INTENT_MODIFIERS", "INTENT-SPECIFIC COACHING", "SessionIntent", "AthleteProfileData"]) {
    assert(!briefing.includes(gone), `workout-review/index.ts still has "${gone}"`);
  }
  // Each block's instructions are picked by the block's stored kind, and by nothing else.
  for (const kind of ["METCON", "STRENGTH", "SKILLS"]) assert(briefing.includes(`claudeOpts(${kind}_PROMPT + COACH_OUTPUT_RULES + `), kind);
  // No pattern is run over the workout's words to decide what it is.
  assert(!/\.test\(t\)|t\.match\(/.test(briefing));
});

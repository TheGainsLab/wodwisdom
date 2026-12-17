// deno test supabase/functions/_shared/day-text_test.ts --no-check --allow-read --allow-env
//
// The text stored with a day's log, and each saved block's label, text,
// scheme and cap, are read from the written day by the save. The page sends
// none of them (owner, 2026-12-16).
import { assert, assertEquals } from "jsr:@std/assert";
import { repoFile } from "./lock-files.ts";
import { dayText, writtenBlockLabel, writtenBlockText } from "./day-text.ts";

Deno.test("the day's text: one section per block, in the wording members see", () => {
  const text = dayText([
    { block_type: "warm-up", movements: [{ movement: "Row", distance: 500, distance_unit: "m", reps: 500 }, { movement: "Air Squat", sets: 2, reps: 10 }] },
    { block_type: "strength", block_label: "Primary Deadlift", block_scheme: "5×5 @ 80%", time_cap_seconds: 900, movements: [{ movement: "Deadlift", sets: 5, reps: 5, weight: 265, weight_unit: "lbs", rpe: 8 }] },
    { block_type: "skills", movements: [{ movement: "Handstand Hold", sets: 3, time_seconds: 30 }, { movement: "Plank", time_seconds: 90 }, { movement: "Pull-up", sets: 3, scaling_note: "band if needed" }] },
    { block_type: "metcon", block_scheme: "AMRAP 12", time_cap_seconds: 720, movements: [
      { movement: "Thruster", rep_scheme: [21, 15, 9], weight: 43 },
      { movement: "Row", cal_scheme: [21, 15, 9] }, { movement: "Bike", calories: 15, sets: 4 }, { movement: "Run", distance_scheme: [400, 400], distance_unit: "m" },
      { movement: "Burpee", max_effort: true }, { movement: "Wall Ball", rep_scheme: [20, 20, 20] }, { movement: "Rest" },
    ] },
    { block_type: "cool-down", movements: [] },
  ], "kg");
  assertEquals(text, [
    "Warm-up:\n  Row — 500m\n  Air Squat — 2×10",
    "Strength: Primary Deadlift — 5×5 @ 80% — cap 15 min\n  Deadlift — 5×5 · 265lbs · RPE 8",
    "Skills:\n  Handstand Hold — 3 sets · 30s\n  Plank — 1:30\n  Pull-up — 3 sets (band if needed)",
    // The cap is not repeated when the scheme states the length. A written
    // weight with no unit of its own takes the member's.
    "Metcon: AMRAP 12\n  Thruster — 21-15-9 reps · 43kg\n  Row — 21-15-9 cal\n  Bike — 4×15 cal\n  Run — 2×400m\n  Burpee — Max effort\n  Wall Ball — 3×20\n  Rest",
    "Cool down:",
  ].join("\n\n"));
  assertEquals(dayText([], "lbs"), "");
  assertEquals(dayText([{ block_type: "metcon", movements: [{ movement: "Wall Ball", reps: 150, weight: 10 }] }], "lbs"), "Metcon:\n  Wall Ball — 150 reps · 10lbs");
});

Deno.test("a saved block's label and text come from the written block", () => {
  assertEquals(writtenBlockLabel({ block_type: "strength", block_label: " Primary Deadlift " }), "Primary Deadlift");
  // No label written: the kind's name, as the logger sent it.
  for (const [type, label] of [["strength", "Strength"], ["skills", "Skills"], ["accessory", "Accessory"], ["metcon", "Metcon"], ["cardio", "Cardio"]]) {
    assertEquals(writtenBlockLabel({ block_type: type, block_label: null }), label);
  }
  assertEquals(writtenBlockLabel({ block_type: "warm-up", block_label: "" }), null);
  assertEquals(writtenBlockText({ block_scheme: "AMRAP 12", block_label: "Grinder" }), "AMRAP 12");
  assertEquals(writtenBlockText({ block_scheme: null, block_label: "Grinder" }), "Grinder");
  assertEquals(writtenBlockText({ block_scheme: "", block_label: null }), "");
});

Deno.test("the day page sends no day text and no block label, text, scheme or cap: the save reads them", () => {
  const page = repoFile("src/pages/DayPage.tsx") ?? "";
  const logger = repoFile("src/components/blockLog.tsx") ?? "";
  const save = repoFile("supabase/functions/save-workout-block/index.ts") ?? "";
  assert(page && logger && save, "the three files are read");
  for (const gone of ["workout_text:", "workout_type:"]) assert(!page.includes(gone), `DayPage.tsx still sends ${gone}`);
  for (const gone of ["blockText", "label:", "text:", "block_scheme:", "time_cap_seconds:"]) assert(!logger.includes(gone), `blockLog.tsx still has ${gone}`);
  assert(save.includes("dayText(") && save.includes("writtenBlockLabel(") && save.includes("writtenBlockText("), "the save builds them from the written day");
  // Built before the log row is made.
  assert(save.indexOf("dayText(") < save.indexOf("// Create a new in-progress log"), "the day's text is built before the first write");
});

// deno test supabase/functions/_shared/change-report_test.ts --no-check --allow-read --allow-env
//
// Owner, 2026-12-19 (D101, D102): what the Coach says after a change comes
// from the server's own comparison of the block before and the block saved.
import { assert, assertEquals } from "jsr:@std/assert";
import { blockChangeLine } from "./change-report.ts";

const squat = { movement: "Back Squat", sets: 5, reps: 5, weight: 225 };
const metcon = {
  block_type: "metcon", block_scheme: "21-15-9 for time", time_cap_seconds: 600,
  movements: [{ movement: "Thruster", rep_scheme: [21, 15, 9], weight: 95, weight_unit: "lbs" }, { movement: "Toes-to-Bar", rep_scheme: [21, 15, 9] }],
};

Deno.test("a movement swapped: what was taken out and what was put in, in the stored wording", () => {
  const after = { ...metcon, movements: [metcon.movements[0], { movement: "Sit-Up", rep_scheme: [21, 15, 9] }] };
  assertEquals(blockChangeLine(metcon, after, "lbs"), 'taken out: "Toes-to-Bar — 21-15-9 reps"; put in: "Sit-Up — 21-15-9 reps"');
});

Deno.test("a weight changed: before and after for that movement, with the member's unit where none is written", () => {
  const before = { block_type: "strength", movements: [squat] }, after = { block_type: "strength", movements: [{ ...squat, weight: 205 }] };
  assertEquals(blockChangeLine(before, after, "kg"), 'changed: was "Back Squat — 5×5 · 225kg", now "Back Squat — 5×5 · 205kg"');
});

Deno.test("a changed format is said, with the cap", () => {
  const after = { ...metcon, block_scheme: "AMRAP 12", time_cap_seconds: 720 };
  assertEquals(blockChangeLine(metcon, after, "lbs"), 'format was "21-15-9 for time — cap 10 min", now "AMRAP 12"');
});

Deno.test("the same block: it says nothing written differs, and a new order is said as one", () => {
  assertEquals(blockChangeLine(metcon, { ...metcon }, "lbs"), "nothing written differs");
  const swapped = { ...metcon, movements: [metcon.movements[1], metcon.movements[0]] };
  assertEquals(blockChangeLine(metcon, swapped, "lbs"), "same movements in a new order: Toes-to-Bar, Thruster");
});

Deno.test("a movement written twice is compared in order", () => {
  const before = { block_type: "strength", movements: [squat, { ...squat, weight: 245 }] };
  const after = { block_type: "strength", movements: [squat, { ...squat, weight: 255 }] };
  assertEquals(blockChangeLine(before, after, "lbs"), 'changed: was "Back Squat — 5×5 · 245lbs", now "Back Squat — 5×5 · 255lbs"');
});

Deno.test("the chat reports from the saved blocks read back, not from the writer's sentence", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assert(chat.includes("const again = await loadDaysBlocks(supa, [...new Set(saved.map((c) => c.day.id))]);"));
  assert(chat.includes("blockChangeLine(c.original, now, editContext!.units)"));
  assert(!chat.includes("c.what ||"), "the writer's own sentence is no longer passed on");
  // The receipt is sent the exact sentence saved.
  assert(chat.includes("kept_request: noteId ? request : null"));
});

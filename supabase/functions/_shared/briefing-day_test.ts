// deno test supabase/functions/_shared/briefing-day_test.ts --no-check --allow-read --allow-env
//
// Owner, 2026-12-19 (D99, D105, C2): the briefing's day is read by the
// server, its instructions follow the Coach's rule on numbers, and no copy
// of a briefing is kept on the phone.
import { assert, assertEquals } from "jsr:@std/assert";
import { blocksInOrder } from "./briefing-day.ts";
import { dayText } from "./day-text.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

Deno.test("the day's text is built from its blocks in page order, in the wording the page showed", () => {
  const blocks = [
    { id: "b2", block_type: "metcon", block_label: null, block_scheme: "21-15-9 for time", time_cap_seconds: 600, sort_order: 2 },
    { id: "b1", block_type: "strength", block_label: "Primary Strength", block_scheme: null, time_cap_seconds: null, sort_order: 1 },
  ];
  const movements = [
    { block_id: "b2", movement: "Toes-to-Bar", rep_scheme: [21, 15, 9], sort_order: 2 },
    { block_id: "b2", movement: "Thruster", rep_scheme: [21, 15, 9], weight: 95, weight_unit: "lbs", sort_order: 1 },
    { block_id: "b1", movement: "Back Squat", sets: 5, reps: 5, weight: 100, weight_unit: null, sort_order: 1 },
  ];
  assertEquals(
    dayText(blocksInOrder(blocks, movements), "kg"),
    "Strength: Primary Strength\n  Back Squat — 5×5 · 100kg\n\nMetcon: 21-15-9 for time — cap 10 min\n  Thruster — 21-15-9 reps · 95lbs\n  Toes-to-Bar — 21-15-9 reps",
  );
});

Deno.test("for a program day the server reads the day, before the saved briefing is looked for, and a failed read writes nothing", () => {
  const fn = read("../workout-review/index.ts");
  const readDay = fn.indexOf("dayText = await briefingDayText(supa, user.id, day);");
  const lookup = fn.indexOf('.eq("workout_text", trimmed)');
  assert(readDay > 0 && lookup > readDay, "the day is read first and the saved briefing is found by the server's own text");
  assert(fn.includes('JSON.stringify({ error: DAY_UNREAD_MESSAGE, code: "DAY_UNAVAILABLE" })'));
  // The browser's text is taken only when there is no program day.
  assert(fn.includes("const workout_text = dayText ?? ("));
  const lib = read("./briefing-day.ts");
  for (const refuses of ["the day has no blocks and no stored text", "no unit on the member's profile", "profile: "]) assert(lib.includes(refuses), refuses);
});

Deno.test("the pages send only the day's id for a program day, and keep no copy of a briefing", () => {
  const hook = read("../../../src/lib/useWorkoutReview.ts");
  assert(hook.includes("body: { source_id: sourceId },"));
  assert(hook.includes("body: { source_id: sourceId, saved_only: true }"));
  const page = read("../../../src/pages/WorkoutReviewPage.tsx");
  assert(page.includes("body: fromProgramState?.source_id ? { source_id: fromProgramState.source_id } : { workout_text: trimmed },"));
  for (const src of [hook, page]) {
    assert(!src.includes("localStorage") && !src.includes("sessionStorage"), "no copy on the phone");
  }
  assert(!hook.includes("workout_text"));
});

Deno.test("asking for a saved briefing writes none", () => {
  const fn = read("../workout-review/index.ts");
  const savedOnly = fn.indexOf("if (body?.saved_only === true && !dryRun) {");
  assert(savedOnly > 0 && savedOnly < fn.indexOf("const record = await loadMemberRecord("), "answered before anything is loaded for a new briefing");
  assert(savedOnly < fn.indexOf('.from("workout_reviews")\n      .insert(insertPayload)'));
});

Deno.test("the briefing is asked for no predicted duration, limiter or worked-out weight", () => {
  const fn = read("../workout-review/index.ts");
  const prompts = fn.slice(0, fn.indexOf("function parseJSON("));
  for (const gone of ["duration estimate", "Expected duration", "expected duration", "primary limiter", "what will limit this specific athlete", "calculate specific working weights", "specific loads from their 1RMs", "RPE progression"]) {
    assert(!prompts.includes(gone), `still asked for: ${gone}`);
  }
  for (const said of ["never multiply a percentage out", "Never predict how long the session or a block will take them, what will limit them", "from a line of THEIR LOADS"]) assert(prompts.includes(said), said);
  // Every one of the five calls carries the rule.
  assert(fn.includes('INTENT_PROMPT + "\\n" + BRIEFING_NUMBERS_RULE'));
  assert(fn.includes("OUTPUT RULES (these OVERRIDE any conflicting instruction above):\n${BRIEFING_NUMBERS_RULE}"));
  assert(!read("./profile-on-file.ts").includes("suggest appropriate weights"));
});

// Owner, 2026-12-19 (C3): the Coach's instructions promise no time the server does not supply.
Deno.test("the Coach's instructions say what releases the next days or month, and promise no time", () => {
  const tracks = read("./engine-tracks.ts"), next = read("./next-month-text.ts");
  for (const gone of ["usually within the hour", "usually within a day", "day 30, day 60"]) assert(!tracks.includes(gone) && !next.includes(gone), gone);
  assert(tracks.includes("give no time for it"));
  assert(next.includes("state neither, and say what releases it"));
});

// deno test supabase/functions/_shared/coach-inputs_test.ts --no-check --allow-read --allow-env
//
// Owner, 2026-12-19 (D100, D104, D106, D113): what the Coach and the other
// AI readers are given comes from the server's own records, not the browser.
import { assert, assertEquals } from "jsr:@std/assert";
import { savedTurns } from "./research-thread.ts";
import { paceWithoutTrial } from "./engine-pace-without-trial.ts";
import { timeTrialDayOfMonth } from "./engine-chat-context.ts";
import { engineMachineLabel, engineUnitLabel } from "./engine-machine-names.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

// A stand-in for the catalog: engine_workouts rows by day number.
// deno-lint-ignore no-explicit-any
function catalog(rows: Record<number, string>, fail = false): any {
  return {
    from: (_t: string) => {
      const q: Record<string, unknown> = {};
      // deno-lint-ignore no-explicit-any
      const api: any = {
        select: () => api,
        eq: (k: string, v: unknown) => { q[k] = v; return api; },
        in: (_k: string, v: number[]) => Promise.resolve(fail ? { data: null, error: { message: "down" } } : {
          data: v.filter((n) => rows[n] === q.day_type).map((n) => ({ day_number: n })), error: null,
        }),
        maybeSingle: () => Promise.resolve(fail ? { data: null, error: { message: "down" } } : {
          data: rows[q.day_number as number] ? { day_type: rows[q.day_number as number] } : null, error: null,
        }),
      };
      return api;
    },
  };
}
// Month 1 of a program whose time trial is its THIRD day, not its first.
const days = [
  { program_sequence_order: 1, month: 1, week_number: 1, engine_workout_day_number: 11 },
  { program_sequence_order: 2, month: 1, week_number: 1, engine_workout_day_number: 12 },
  { program_sequence_order: 3, month: 1, week_number: 1, engine_workout_day_number: 13 },
];
const KINDS = { 11: "endurance", 12: "threshold", 13: "time_trial" };
// deno-lint-ignore no-explicit-any
const engine = (timeTrials: unknown[]): any => ({ program: { days }, dayOverrides: [], sequencedDays: [], timeTrials });

Deno.test("the time-trial day is found by its kind, not by being first in the month", async () => {
  assertEquals(await timeTrialDayOfMonth(catalog(KINDS), engine([]), 1), 3);
  assertEquals(await timeTrialDayOfMonth(catalog({ 11: "endurance" }), engine([]), 1), null);
});

Deno.test("no time trial at all: the server writes the fixed answer and names the time-trial day", async () => {
  const got = await paceWithoutTrial(catalog(KINDS), engine([]), "v", 1, "c2_row_erg", "watts");
  assertEquals(got!.trialDay, 3);
  assert(got!.answer.startsWith("You haven't recorded a time trial yet."));
  assert(got!.answer.includes("on Day 3"));
  assert(got!.answer.includes("pace it by feel: an easy, steady effort"));
});

Deno.test("a time trial on another machine or in another unit: the answer uses the picker's own names", async () => {
  const bike = [{ is_current: true, calculated_rpm: 12, modality: "echo_bike", units: "cal" }];
  const a = await paceWithoutTrial(catalog(KINDS), engine(bike), "v", 2, "c2_row_erg", "watts");
  assert(a!.answer.includes("Your Echo Bike time trial is on record"));
  assert(a!.answer.includes("on the C2 Rowing Erg"));
  const b = await paceWithoutTrial(catalog(KINDS), engine(bike), "v", 2, "echo_bike", "watts");
  assert(b!.answer.includes("Your Echo Bike time trial is on record in calories"));
});

Deno.test("with a time trial on this machine and unit, or on the time-trial day itself, the Coach is asked", async () => {
  const row = [{ is_current: true, calculated_rpm: 12, modality: "c2_row_erg", units: "watts" }];
  assertEquals(await paceWithoutTrial(catalog(KINDS), engine(row), "v", 1, "c2_row_erg", "watts"), null);
  assertEquals(await paceWithoutTrial(catalog(KINDS), engine([]), "v", 3, "c2_row_erg", "watts"), null);
  // A time trial no longer in force is not one.
  const old = [{ is_current: false, calculated_rpm: 12, modality: "c2_row_erg", units: "watts" }];
  assert((await paceWithoutTrial(catalog(KINDS), engine(old), "v", 1, "c2_row_erg", "watts")) !== null);
});

Deno.test("a catalog read that fails gives no half-made answer", async () => {
  let threw = false;
  try { await paceWithoutTrial(catalog(KINDS, true), engine([]), "v", 1, "c2_row_erg", "watts"); } catch { threw = true; }
  assert(threw);
});

Deno.test("machine and unit names are the picker's", () => {
  assertEquals([engineMachineLabel("c2_bike_erg"), engineMachineLabel("new_machine"), engineUnitLabel("cal")], ["C2 Bike Erg", "new machine", "calories"]);
});

Deno.test("a research thread is given from what is saved: the latest ten, whole turns only", () => {
  const saved = Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}`, at: "x" }));
  const turns = savedTurns([...saved, { role: "assistant", content: "" }, { role: "system", content: "no" }]);
  assertEquals(turns.length, 10);
  assertEquals(turns[0], { role: "user", content: "m4" });
  assertEquals(savedTurns(null), []);
});

Deno.test("no page sends the conversation, and no server reads one from the browser", () => {
  for (const f of ["../../../src/pages/ChatPage.tsx", "../../../src/components/CoachChat.tsx", "../../../src/components/KnowledgeDiscuss.tsx", "../../../src/pages/EngineTrainingDayReviewPage.tsx"]) {
    assert(!/\bhistory:/.test(read(f)), `${f} still sends a history`);
  }
  assert(!read("../discuss-paper/index.ts").includes("body.history"));
  const nudge = read("../chat-nudge-classify/index.ts");
  assert(!nudge.includes("body?.question") && !nudge.includes("body?.answer"));
  assert(nudge.includes("pullSavedExchange(supa, user.id, messageId)"));
  // The chat reads only a yes or no from the browser about the conversation.
  const chat = read("../chat/index.ts");
  assert(chat.includes('typeof body.first_on_screen === "boolean"'));
});

Deno.test("the day page works out no pacing answer of its own", () => {
  const page = read("../../../src/pages/EngineTrainingDayPage.tsx");
  assert(!page.includes("noTimeTrialAnswer") && !page.includes("noTrialCase"));
  assert(!read("../../../src/pages/EngineTrainingDayReviewPage.tsx").includes("paceWithoutTrial"));
});

Deno.test("competition results are in the Coach's file whatever the question was labelled", () => {
  assert(!/k === "competition" \? !isMeta/.test(read("../chat/index.ts")));
});

Deno.test("an effort word is not turned into a number", () => {
  const src = read("../parse-activity/index.ts");
  assert(!src.includes("≈"));
  assert(src.includes("An effort word alone"));
});

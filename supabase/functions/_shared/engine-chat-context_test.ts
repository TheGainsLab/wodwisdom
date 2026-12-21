// What the chat adds for an Engine day page open on the member's screen is
// checked in engine-one-place_test.ts. Here: how an Engine day is put into
// words, and what the Engine's machines are called.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("an Engine day in words: repeats are folded, a single pace is not written as a range", async () => {
  const { describeEngineDay } = await import("./engine-day-text.ts");
  const day = (over: Record<string, unknown>) => ({ day_number: 1, day_type: "x", phase: null, month: null, block_count: 1, set_rest_seconds: null, block_1_params: null, block_2_params: null, block_3_params: null, block_4_params: null, ...over });
  assertEquals(describeEngineDay(day({ block_1_params: { rounds: 10, workDuration: 90, restDuration: 90, paceRange: [0.85, 1.05] } })), "10 rounds · 1:30 work / 1:30 rest (segment by segment: 10 x (1:30 Work @ 85–105%, 1:30 Rest)); 15:00 of work");
  assertEquals(describeEngineDay(day({ block_1_params: { rounds: 1, workDuration: 1260, paceRange: [0.7, 0.7], workProgression: "continuous" } })), "21:00 continuous (segment by segment: 21:00 Work @ 70%); 21:00 of work");
  assertEquals(describeEngineDay(day({})), "");
});

// ── "Equipment" means one thing: the profile's checklist (2026-12-04) ──────
// The Engine blocks called the machines picked for Engine sessions
// "Equipment". A member with a jump rope ticked was told they had none: the
// coach read "Equipment (last 90 days): echo bike, c2 ski erg" as what they own.
Deno.test("the Engine text calls Engine machines 'machines', never the member's equipment", () => {
  for (const f of ["./engine-chat-context.ts", "./engine-section.ts"]) {
    const src = Deno.readTextFileSync(new URL(f, import.meta.url));
    if (/equipment/i.test(src)) throw new Error(`${f} speaks of equipment`);
  }
});

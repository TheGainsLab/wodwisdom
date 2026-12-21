import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildReadProgramDaysTool, lookedUpDays, LOOKUP_MAX_DAYS, lookupText } from "./program-day-lookup.ts";
import type { MemberRecord } from "./member-record.ts";

const day = (m: number, w: number, d: number, status = "written") => ({ id: `m${m}w${w}d${d}`, month_number: m, week_num: w, day_num: d, status, day_type: null, classified_archetype: null, workout_text: null, sort_order: d });
// Three months; Month 3 has a week that is only an outline.
const DAYS = [...[1, 2].flatMap((m) => [1, 2].flatMap((w) => [1, 2, 3].map((d) => day(m, w, d)))), day(3, 1, 1), day(3, 2, 1, "outline")];
const record = (trainedId?: string) => ({
  sections: {
    program: { data: { program: { id: "p", name: "P" }, days: DAYS } },
    trained: { data: {
      logs: trainedId ? [{ id: "log1", source_id: trainedId, workout_date: "2026-10-05", status: "completed" }] : [],
      savedBlocks: trainedId ? [{ log_id: "log1", block_type: "strength", score: null, sets_logged: 2, rx: null, rpe: null }] : [],
      blocks: [], entries: [],
    } },
  },
} as unknown as MemberRecord);
// deno-lint-ignore no-explicit-any
const ids = (raw: unknown) => lookedUpDays(DAYS as any, raw).days.map((d) => d.id);

Deno.test("a day is named by the week number on the member's screen; a week with no day is every written day of it", () => {
  // Week 6 is Month 2, Week 2.
  assertEquals(ids([{ week: 6, day: 2 }]), ["m2w2d2"]);
  assertEquals(ids([{ week: 6 }]), ["m2w2d1", "m2w2d2", "m2w2d3"]);
  // In program order, without repeats.
  assertEquals(ids([{ week: 5, day: 1 }, { week: 1, day: 3 }, { week: 5, day: 1 }]), ["m1w1d3", "m2w1d1"]);
  // Nothing named, nothing guessed.
  assertEquals(ids(undefined), []);
  assertEquals(ids("all"), []);
});

Deno.test("what cannot be read is said by name: no such week, no such day, a week not written yet", () => {
  // deno-lint-ignore no-explicit-any
  const r = lookedUpDays(DAYS as any, [{ week: 40 }, { week: 6, day: 9 }, { week: 10 }, { week: 10, day: 1 }]);
  assertEquals(r.days, []);
  assertEquals(r.unread, [
    "Week 40: there is no such week in their program.",
    "Week 6 (Month 2, Week 2) Day 9: there is no such day in their program.",
    "Week 10 (Month 3, Week 2): not written yet, so there is no workout to read.",
    "Week 10 (Month 3, Week 2) Day 1: not written yet, so there is no workout to read.",
  ]);
  // No more than a week of days in one call; the rest are said, not dropped in silence.
  // deno-lint-ignore no-explicit-any
  const many = lookedUpDays(DAYS as any, [{ week: 1 }, { week: 2 }, { week: 5 }]);
  assertEquals(many.days.length, LOOKUP_MAX_DAYS);
  assertEquals(many.cut, 2);
  // deno-lint-ignore no-explicit-any
  assert(lookupText(record(), many as any, [], [], { blocks: [], entries: [] }).includes("2 more days were named and not read: at most 7 days in one call."));
});

Deno.test("the answer holds the workout as written, whether it is trained and when, and what they logged", () => {
  const blocks = [{ id: "b1", program_workout_id: "m2w2d2", block_type: "strength", block_label: null, block_scheme: "5 x 5", time_cap_seconds: null }];
  const movements = [{ block_id: "b1", movement: "Back Squat", sort_order: 1 }];
  const logged = {
    blocks: [{ id: "lb1", log_id: "log1", block_type: "strength", block_label: "Strength", score: null, time_domain: null, rpe: null, notes: "felt heavy", sort_order: 1 }],
    entries: [1, 2].map((n) => ({ log_id: "log1", block_id: "lb1", block_label: "Strength", movement: "Back Squat", sets: 1, reps: 5, reps_completed: 5, weight: 100, weight_unit: "kg", prescribed_weight: 100, prescribed_reps: 5, rpe: null, completed: true, skip_reason: null, sort_order: n })),
  };
  // deno-lint-ignore no-explicit-any
  const text = lookupText(record("m2w2d2"), lookedUpDays(DAYS as any, [{ week: 6, day: 2 }, { week: 6, day: 3 }]), blocks as any, movements as any, logged);
  const [first, second] = text.split("\n\n=== ");
  assert(first.startsWith("=== Week 6 (Month 2, Week 2), Day 2 (trained 2026-10-05) ===\nStrength\n5 x 5\nBack Squat"), first);
  assert(first.endsWith('WHAT THEY LOGGED ON THIS DAY: Strength: Back Squat 2×5 at 100 kg — "felt heavy"'), first);
  // An untrained day says so and has no logged line; a day with no stored workout says so.
  assert(second.startsWith("Week 6 (Month 2, Week 2), Day 3 (not trained) ===\n(no workout is stored for this day)"), second);
  assert(!second.includes("WHAT THEY LOGGED"));
  assert(text.endsWith("Answer from what is above. Say nothing about having looked it up."));
  // deno-lint-ignore no-explicit-any
  assert(lookupText(record(), lookedUpDays(DAYS as any, []), [], [], { blocks: [], entries: [] }).startsWith("No day was named."));
});

Deno.test("the lookup reads and saves nothing; the chat mounts it for a Programming member and answers it twice a message at most", () => {
  const src = Deno.readTextFileSync(new URL("./program-day-lookup.ts", import.meta.url));
  for (const write of [".insert(", ".update(", ".upsert(", ".delete(", ".rpc("]) assert(!src.includes(write), `the lookup has ${write}`);
  // One source for each part of the answer.
  for (const one of ["trainedDayLogs(", "v3DaysFromRows(", "evidenceFromRecord(", "evidenceDayParts(", "weekLabel(", "runningWeek(d) === week"]) assert(src.includes(one), one);
  assertEquals(buildReadProgramDaysTool().input_schema.required, ["days"]);
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assert(chat.includes('const lookupTool = (userTier === "ai_programming" || userTier === "all_access") && R.program.status !== "failed" && R.trained.status !== "failed" && R.program.data.program?.id'));
  assertEquals(chat.split("...(lookupTool ? [lookupTool] : []),").length - 1, 2);
  assert(chat.includes("if (lookupsMade >= LOOKUPS_PER_MESSAGE) {") && chat.includes("const readText = await readProgramDays(supa, record, tu.input);") && chat.includes("answer(readText);"));
  assert(chat.includes("read it with read_program_days before you answer") && chat.includes("Never describe a workout you have not been given or read."));
  // What the file's own section writes for a day is what the lookup writes.
  const ev = Deno.readTextFileSync(new URL("./program-evidence.ts", import.meta.url));
  assert(ev.includes("lines.push(`  ${name} (${d.date ?? \"date not on file\"}): ${evidenceDayParts(d)}`);") && ev.includes("const name = `${weekLabel(d.month ?? 1, d.week)} Day ${d.day}`;"));
});

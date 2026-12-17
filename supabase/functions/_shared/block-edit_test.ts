/**
 * block-edit_test.ts — the pure halves of the chat coach's hands: proposal
 * validation (safety is forever-hard), rep reconciliation, and the tool's
 * block_id fence.
 */

import { assert, assertEquals } from "jsr:@std/assert";
import type { BlockPrescription } from "./v2-output-schema.ts";
import {
  applyBlockProposal,
  buildChangeBlocksTool,
  editViewFromRows,
  KEEP_FOR,
  keepOf,
  keptAs,
  namedDays,
  programDaysFacts,
  programPosition,
  dayList,
  openDays,
  requestedIds,
  sameWork,
  purposeAfterEdit,
  reconcileReps,
} from "./block-edit.ts";

Deno.test("reconcileReps matches the client: reps = sum of cleaned scheme", () => {
  assertEquals(reconcileReps(null, [21, 15, 9]), { reps: 45, rep_scheme: [21, 15, 9] });
  assertEquals(reconcileReps(10, null), { reps: 10, rep_scheme: null });
  assertEquals(reconcileReps(10, [0, -5]), { reps: 10, rep_scheme: null });
});

const REFS = [
  { id: "b1", block_type: "strength", block_label: null, block_scheme: "4x5", week_num: 2, day_num: 1, open_now: true },
  { id: "b2", block_type: "metcon", block_label: null, block_scheme: "AMRAP 12", week_num: 2, day_num: 1, open_now: true },
  { id: "b3", block_type: "metcon", block_label: "Grind", block_scheme: "5 RFT", week_num: 2, day_num: 3 },
];
const okBlock = () => proposal([{ movement: "Plank Hold", sets: 3, time_seconds: 40 }]);

Deno.test("the tool: the coach says what, names the days, and says what is kept; it names no block", () => {
  const tool = buildChangeBlocksTool();
  assertEquals(tool.name, "change_blocks");
  assert(tool.description.includes("SAVED AT ONCE"));
  assert(tool.description.includes("no approval step"));
  assert(tool.description.includes("You say WHAT they want changed and ON WHICH DAYS."));
  assert(tool.description.includes("You do not pick blocks and you do not write a block"));
  // deno-lint-ignore no-explicit-any
  const schema = tool.input_schema as any;
  assertEquals(schema.required, ["title", "keep"]);
  assertEquals(Object.keys(schema.properties).sort(), ["days", "keep", "request", "request_to_keep", "title"]);
  // The period word is gone: the server turns no word into days.
  assert(!("scope" in schema.properties));
  assertEquals(schema.properties.keep.enum, ["none", "next_week", "this_month", "forever"]);
  // Days: the word "all", or a list of exact days.
  assertEquals(schema.properties.days.anyOf[0].enum, ["all"]);
  assertEquals(schema.properties.days.anyOf[1].items.required, ["week", "day"]);
  // The kept request records what the athlete asked and nothing the coach adds.
  assert(schema.properties.request_to_keep.description.includes("NOTHING else: no replacements, no suggestions"));
  assert(schema.properties.request.description.includes("Say nothing about blocks"));
});

Deno.test("the days a change covers are the days the coach named; the server works none out and refuses one it cannot reach", () => {
  const days = [
    { id: "a", week_num: 2, day_num: 2 }, { id: "b", week_num: 2, day_num: 3 },
    { id: "c", week_num: 3, day_num: 1 }, { id: "d", week_num: 3, day_num: 2 },
  ];
  const ids = (raw: unknown) => namedDays(days, raw).days.map((d) => d.id);
  assertEquals(ids([{ week: 2, day: 3 }]), ["b"]);
  // In order, without repeats, whatever order they were named in.
  assertEquals(ids([{ week: 3, day: 1 }, { week: 2, day: 2 }, { week: 3, day: 1 }]), ["a", "c"]);
  assertEquals(ids("all"), ["a", "b", "c", "d"]);
  // Nothing named: nothing is guessed.
  assertEquals(namedDays(days, undefined), { days: [], refused: [] });
  assertEquals(namedDays(days, "this_week"), { days: [], refused: [] });
  assertEquals(namedDays(days, []), { days: [], refused: [] });
  // A day that is trained, not written or not in this month is not reachable: it is refused by name.
  const mixed = namedDays(days, [{ week: 2, day: 2 }, { week: 1, day: 1 }, { week: 4, day: 1 }, { week: 1, day: 1 }]);
  assertEquals(mixed.days.map((d) => d.id), ["a"]);
  assertEquals(mixed.refused, ["Week 1 Day 1", "Week 4 Day 1"]);
  assertEquals(dayList([{ ...days[0], open_now: true }, days[2]]), "Week 2 Day 2 (the day open now), Week 3 Day 1");
  // Nothing in the code that checks days reads a movement, or works out a week.
  const src = Deno.readTextFileSync(new URL("./block-edit.ts", import.meta.url));
  const fn = src.slice(src.indexOf("export function namedDays("), src.indexOf("export function dayList("));
  assert(!/movement/i.test(fn));
  for (const gone of ["daysInScope", "trainingWeek", "positionLine", "EDIT_SCOPES", "scopeOf"]) assert(!src.includes(gone), `${gone} is back`);
  // The next day is the pages' own (nextDayOf); no second rule for it here.
  assert(!/nextDay(?!Of\b)/.test(src), "a next-day rule of its own is back");
});

Deno.test("no block type is shut out of a change, and there is no limit on how many blocks one change covers", () => {
  const src = Deno.readTextFileSync(new URL("./block-edit.ts", import.meta.url)) + Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  for (const gone of ["EDITABLE_BLOCK_TYPES", "MAX_EDITS_PER_CARD", "One change per message", "BLOCKS YOU CAN CHANGE", "changesMade"]) {
    assert(!src.includes(gone), gone);
  }
});

function proposal(movements: BlockPrescription["movements"]): BlockPrescription {
  return { block_type: "strength", block_scheme: "4x5", scheme_format: { format: "straight_sets", rest_seconds: 90 }, movements };
}

Deno.test("a block sent back with the work it already has is not a change", () => {
  // The stored block (reps reconciled) and the same work as the coach writes it.
  const stored = proposal([
    { movement: "Ring Muscle Up Transition", sets: 4, reps: 12, rep_scheme: [3, 3, 3, 3] },
    { movement: "Ring Muscle Up", sets: 5, reps: 10, rep_scheme: [2, 2, 2, 2, 2], rpe: 7 },
  ]);
  const resent = { ...proposal([
    { movement: "Ring Muscle Up Transition", sets: 4, rep_scheme: [3, 3, 3, 3], counts_toward: "none" },
    { movement: "Ring Muscle Up", sets: 5, rep_scheme: [2, 2, 2, 2, 2], rpe: 7, counts_toward: "muscle_ups" },
  ]), scheme_format: { format: "work_sets", rest_seconds: 60 }, block_scheme: undefined } as BlockPrescription;
  assert(sameWork(stored, resent), "a different format label or counts_toward tag is not different work");
  // One notation or another, 3x10 is 3x10; a time cap or scaling note left out is not a difference.
  const noted = { ...proposal([{ movement: "Dumbbell Row", sets: 3, reps: 30, rep_scheme: [10, 10, 10], weight: 55, weight_unit: "lbs", scaling_note: "Brace on the bench" }]), time_cap_seconds: 600 };
  assert(sameWork(noted, proposal([{ movement: "Dumbbell Row", sets: 3, rep_scheme: [10], weight: 55, weight_unit: "lbs" }])));
  assert(sameWork(noted, proposal([{ movement: "Dumbbell Row", sets: 3, reps: 10, weight: 55, weight_unit: "lbs" }])));
  assert(!sameWork(noted, proposal([{ movement: "Dumbbell Row", sets: 3, reps: 10, weight: 55, weight_unit: "lbs", scaling_note: "Use a band" }])));
  assert(!sameWork(noted, { ...proposal([{ movement: "Dumbbell Row", sets: 3, reps: 10, weight: 55, weight_unit: "lbs" }]), time_cap_seconds: 480 }));
  assert(!sameWork(noted, proposal([{ movement: "Dumbbell Row", sets: 4, reps: 10, weight: 55, weight_unit: "lbs" }])));
  // A percentage left out is not a difference (found 2026-11-30: an untouched block was "changed" and lost its 60%); a different one is.
  const pct = proposal([{ movement: "Romanian Deadlift", sets: 3, reps: 8, weight: 320, weight_unit: "lbs", target_pct_1rm: 60 }]);
  assert(sameWork(pct, proposal([{ movement: "Romanian Deadlift", sets: 3, reps: 8, weight: 320, weight_unit: "lbs" }])));
  assert(!sameWork(pct, proposal([{ movement: "Romanian Deadlift", sets: 3, reps: 8, weight: 320, weight_unit: "lbs", target_pct_1rm: 70 }])));
  // Any real difference is a change: a movement out, a load, a rep, the order.
  const [a, b] = stored.movements!;
  assert(!sameWork(stored, proposal([a])));
  assert(!sameWork(stored, proposal([a, { ...b, rep_scheme: [3, 3, 3, 3, 3], reps: 15 }])));
  assert(!sameWork(stored, proposal([a, { ...b, weight: 20, weight_unit: "lbs" }])));
  assert(!sameWork(stored, proposal([b, a])));
  assert(!sameWork(stored, proposal([a, { ...b, movement: "Bar Muscle Up" }])));
});

Deno.test("what is kept for the weeks not written yet: nothing, the next week written, this month, or for good", () => {
  assertEquals([...KEEP_FOR], ["none", "next_week", "this_month", "forever"]);
  for (const k of KEEP_FOR) assertEquals(keepOf(k), k);
  assertEquals(keepOf("whenever"), "none"); // unknown keeps nothing
  assertEquals(keepOf(undefined), "none");
  assertEquals(keptAs("none"), null);
  assertEquals(keptAs("next_week"), "next_week");
  assertEquals(keptAs("this_month"), "this_month");
  assertEquals(keptAs("forever"), "until_removed");
});

Deno.test("their program days: facts only (trained with its date, or not trained), and no day they are 'on'", () => {
  const day = (id: string, week_num: number, day_num: number, status: string | null = null, month_number = 4) => ({ id, week_num, day_num, status, month_number });
  const rows = [
    day("old", 4, 3, null, 3), // an untrained day of an earlier month: not listed
    day("a", 1, 1), day("b", 1, 2), day("c", 1, 3), day("d", 1, 4), day("e", 1, 5),
    day("f", 2, 1), day("g", 2, 2), day("h", 2, 3), day("i", 2, 4), day("j", 2, 5),
    day("k", 3, 1, "outline"), day("l", 4, 1, "outline"),
  ];
  // Skipped Week 1 Day 3 and Day 5, and trained Week 2 Day 1 after.
  const trained = new Map<string, { workout_date?: string | null }>([
    ["a", { workout_date: "2026-11-23" }], ["b", { workout_date: "2026-11-24" }], ["d", { workout_date: "2026-11-27" }], ["f", { workout_date: "2026-12-01" }],
  ]);
  assertEquals(programDaysFacts(rows, trained), [
    "THEIR PROGRAM DAYS, MONTH 4",
    "Week 13 (Month 4, Week 1): Day 1 trained Mon Nov 23 · Day 2 trained Tue Nov 24 · Day 3 not trained · Day 4 trained Fri Nov 27 · Day 5 not trained",
    "Week 14 (Month 4, Week 2): Day 1 trained Tue Dec 1 · Days 2, 3, 4, 5 not trained",
    "Week 15 (Month 4, Week 3); Week 16 (Month 4, Week 4): not written yet",
    "Trained: 4 of 10 written days of Month 4.",
    "THE WHOLE PROGRAM, week by week (only the month above is given in full below):",
    "Week 12 (Month 3, Week 4): 0 of 1 trained",
    "Week 13 (Month 4, Week 1): 3 of 5 trained",
    "Week 14 (Month 4, Week 2): 1 of 5 trained",
    "Week 15 (Month 4, Week 3): not written yet",
    "Week 16 (Month 4, Week 4): not written yet",
  ].join("\n"));
  // The day open in a day chat is said on its own, trained or not.
  const open = programDaysFacts(rows, trained, "h");
  assert(open.includes("Week 14 (Month 4, Week 2): Day 1 trained Tue Dec 1 · Day 2 not trained · Day 3 not trained (the day open on their screen now) · Days 4, 5 not trained"));
  assert(programDaysFacts(rows, trained, "a").includes("Day 1 trained Mon Nov 23 (the day open on their screen now)"));
  // In a day chat the code says what 'this week' is; in the Chat tab it does not.
  assert(open.includes("This chat is open on Week 14 (Month 4, Week 2) Day 3. 'This week' here means Week 14 (Month 4, Week 2): Days 2, 3, 4, 5.\n"));
  assert(!programDaysFacts(rows, trained).includes("This chat"));
  // A log with no date is still trained; nothing trained at all; no program.
  assert(programDaysFacts(rows, new Map([["a", {}]])).includes("Week 13 (Month 4, Week 1): Day 1 trained · Days 2, 3, 4, 5 not trained"));
  assert(programDaysFacts(rows, new Map()).includes("Week 13 (Month 4, Week 1): Days 1, 2, 3, 4, 5 not trained"));
  assertEquals(programDaysFacts([], new Map()), "");
  // The position is the program, the month and its weeks: no training week, no next session.
  assertEquals(programPosition("p1", rows), { programId: "p1", month: 4, writtenWeeks: [1, 2], unwrittenWeeks: [3, 4] });
  assertEquals(programPosition("p1", []), null);
  // One view: the facts, and the days a change can reach (untrained, plus the open day).
  const view = editViewFromRows("p1", rows, trained, "a");
  assertEquals(view.facts, programDaysFacts(rows, trained, "a"));
  assertEquals(view.days.map((d) => d.id), ["a", "c", "e", "g", "h", "i", "j"]);
  assertEquals(editViewFromRows(null, rows, trained), { days: [], position: null, facts: "" });
  for (const guess of ["training week", "next session", "current day", "Current:"]) assert(!view.facts.includes(guess), guess);
});

Deno.test("open days: written days of the current month that have not been trained, in order", () => {
  const rows = [
    { id: "old", week_num: 4, day_num: 1, status: null, month_number: 1 },
    { id: "d3", week_num: 1, day_num: 3, status: null, month_number: 2 },
    { id: "d1", week_num: 1, day_num: 1, status: null, month_number: 2 },
    { id: "d2", week_num: 1, day_num: 2, status: null, month_number: 2 },
    { id: "o1", week_num: 2, day_num: 1, status: "outline", month_number: 2 },
  ];
  assertEquals(openDays(rows, ["d1"]).map((r) => r.id), ["d2", "d3"]);
  assertEquals(openDays(rows, ["d1", "d2", "d3"]), []);
  assertEquals(openDays([], []), []);
});





Deno.test("apply: one id or a list, without repeats or junk", () => {
  assertEquals(requestedIds({ ai_edit_log_id: "a" }), ["a"]);
  assertEquals(requestedIds({ ai_edit_log_ids: ["a", "b", "a", 3, ""] }), ["a", "b"]);
  assertEquals(requestedIds({}), []);
  assertEquals(requestedIds(null), []);
});

// ── Applied edit: the old purpose line is replaced by the coach's reason (2026-11-26) ──

function fakeSupa(failColumn?: string) {
  const updates: Array<Record<string, unknown>> = [];
  // deno-lint-ignore no-explicit-any
  const from = (table: string): any => ({
    update: (row: Record<string, unknown>) => ({
      eq: () => {
        if (table === "program_blocks_v2") {
          if (failColumn && failColumn in row) return Promise.resolve({ error: { message: `column "${failColumn}" does not exist` } });
          updates.push(row);
        }
        return Promise.resolve({ error: null });
      },
    }),
    delete: () => ({ eq: () => Promise.resolve({ error: null }) }),
    insert: () => Promise.resolve({ error: null }),
  });
  // deno-lint-ignore no-explicit-any
  return { supa: { from } as any, updates };
}

const metcon = (extra: Record<string, unknown> = {}): BlockPrescription => ({
  block_type: "metcon", block_scheme: "AMRAP 12", scheme_format: { format: "amrap", minutes: 12 },
  movements: [{ movement: "Burpee", rep_scheme: [10] }], ...extra,
} as BlockPrescription);

Deno.test("an applied edit replaces the old purpose line with the coach's reason for the change", async () => {
  const { supa, updates } = fakeSupa();
  await applyBlockProposal(supa, "b1", metcon({ stimulus_note: "  Swapped the wall balls for burpees: same 12-minute push, no ball needed.  " }));
  assertEquals(updates[0].stimulus_note, "Swapped the wall balls for burpees: same 12-minute push, no ball needed.");
});

Deno.test("an applied edit with no reason still clears the old purpose line", async () => {
  const { supa, updates } = fakeSupa();
  await applyBlockProposal(supa, "b1", metcon());
  assert("stimulus_note" in updates[0]);
  assertEquals(updates[0].stimulus_note, null);
  assertEquals(purposeAfterEdit(metcon({ stimulus_note: "   " })), null);
});

Deno.test("before the purpose column exists, the edit still saves", async () => {
  const { supa, updates } = fakeSupa("stimulus_note");
  await applyBlockProposal(supa, "b1", metcon({ stimulus_note: "Reason" }));
  assertEquals(updates.length, 1);
  assertEquals("stimulus_note" in updates[0], false);
});

Deno.test("the coach's reason is stored with the proposal it applies to", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assert(chat.includes("proposal: { ...c.block, stimulus_note: c.purpose || undefined },"));
});

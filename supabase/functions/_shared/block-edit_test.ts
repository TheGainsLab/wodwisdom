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
  EDIT_SCOPES,
  keptAs,
  positionLine,
  programPosition,
  scopeOf,
  dayList,
  daysInScope,
  openDays,
  requestedIds,
  sameWork,
  purposeAfterEdit,
  reconcileReps,
  validateBlockProposal,
} from "./block-edit.ts";

function proposal(movements: BlockPrescription["movements"]): BlockPrescription {
  // Every prescription block declares its typed format (the checker requires it).
  return { block_type: "strength", block_scheme: "4x5", scheme_format: { format: "straight_sets", rest_seconds: 90 }, movements };
}

Deno.test("a legal proposal passes", () => {
  const p = proposal([{ movement: "Dumbbell Bench Press", sets: 4, reps: 8, weight: 50 }]);
  assertEquals(validateBlockProposal(p, { doNotProgram: [] }), []);
});

Deno.test("the format check does not match names against the avoid list (2026-11-26): the restriction check reads the proposal by meaning", () => {
  const p = proposal([{ movement: "Back Squat", sets: 4, reps: 5, weight: 225 }]);
  assertEquals(validateBlockProposal(p, { doNotProgram: ["Back Squat"] }), []);
  assertEquals(validateBlockProposal(p), []);
});

Deno.test("movement naming is free — off-catalog names pass (2026-09: Echo Bike / KB Row)", () => {
  const p = proposal([{ movement: "Kettlebell Row", sets: 3, reps: 10, weight: 40 }]);
  assertEquals(validateBlockProposal(p, { doNotProgram: [] }), []);
});

Deno.test("movements need a name and at least one volume specifier", () => {
  const noWork = proposal([{ movement: "Strict Press" }]);
  assert(validateBlockProposal(noWork, { doNotProgram: [] })
    .some((s) => s.includes("no work specified")));
  const empty = proposal([]);
  assert(validateBlockProposal(empty, { doNotProgram: [] })
    .some((s) => s.includes("no movements")));
  // rep_scheme alone is a valid specifier (the writer's preferred shape).
  const schemeOnly = proposal([{ movement: "Wall Ball", rep_scheme: [21, 15, 9] }]);
  assertEquals(validateBlockProposal(schemeOnly, { doNotProgram: [] }), []);
});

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

Deno.test("the tool: the coach says what and for how long; it names no day and no block", () => {
  const tool = buildChangeBlocksTool();
  assertEquals(tool.name, "change_blocks");
  assert(tool.description.includes("SAVED AT ONCE"));
  assert(tool.description.includes("no approval step"));
  assert(tool.description.includes("You do not pick days or blocks and you do not write a block"));
  // deno-lint-ignore no-explicit-any
  const schema = tool.input_schema as any;
  assertEquals(schema.required, ["title", "scope", "request"]);
  assertEquals(Object.keys(schema.properties).sort(), ["request", "request_to_keep", "scope", "title"]);
  assertEquals(schema.properties.scope.enum, ["today", "this_week", "next_week", "this_month", "forever"]);
  // The kept request records what the athlete asked and nothing the coach adds.
  assert(schema.properties.request_to_keep.description.includes("NOTHING else: no replacements, no suggestions"));
  assert(schema.properties.request.description.includes("Say nothing about days or blocks"));
});

Deno.test("which days a change covers is worked out from where they are, not from what is in them", () => {
  const days = [
    { id: "a", week_num: 2, day_num: 2 }, { id: "b", week_num: 2, day_num: 3 },
    { id: "c", week_num: 3, day_num: 1 }, { id: "d", week_num: 3, day_num: 2 },
  ];
  const pos = { programId: "p", month: 1, trainingWeek: 2, nextDay: 2, writtenWeeks: [1, 2, 3], unwrittenWeeks: [4] };
  const ids = (scope: Parameters<typeof daysInScope>[2], ds = days) => daysInScope(ds, pos, scope).map((d) => d.id);
  // Chat tab: today is their next session. Day chat: the day they have open.
  assertEquals(ids("today"), ["a"]);
  assertEquals(ids("today", [{ ...days[0] }, { ...days[1], open_now: true }, days[2], days[3]]), ["b"]);
  assertEquals(ids("this_week"), ["a", "b"]);
  assertEquals(ids("next_week"), ["c", "d"]);
  assertEquals(ids("this_month"), ["a", "b", "c", "d"]);
  assertEquals(ids("forever"), ["a", "b", "c", "d"]);
  // No program position, or no next session: nothing is guessed.
  assertEquals(daysInScope(days, null, "this_week"), []);
  assertEquals(daysInScope(days, { ...pos, nextDay: null }, "today"), []);
  assertEquals(dayList([{ ...days[0], open_now: true }, days[2]]), "Week 2 Day 2 (the day open now), Week 3 Day 1");
  // Nothing in the code that picks days reads a movement.
  const src = Deno.readTextFileSync(new URL("./block-edit.ts", import.meta.url));
  const fn = src.slice(src.indexOf("export function daysInScope("), src.indexOf("export function dayList("));
  assert(!/movement/i.test(fn));
});

Deno.test("no block type is shut out of a change, and there is no limit on how many blocks one change covers", () => {
  const src = Deno.readTextFileSync(new URL("./block-edit.ts", import.meta.url)) + Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  for (const gone of ["EDITABLE_BLOCK_TYPES", "MAX_EDITS_PER_CARD", "One change per message", "BLOCKS YOU CAN CHANGE", "changesMade"]) {
    assert(!src.includes(gone), gone);
  }
});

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

Deno.test("how long a change lasts: the five the athlete can mean, and what is kept for weeks not written yet", () => {
  assertEquals([...EDIT_SCOPES], ["today", "this_week", "next_week", "this_month", "forever"]);
  for (const sc of EDIT_SCOPES) assertEquals(scopeOf(sc), sc);
  assertEquals(scopeOf("from_now_on"), "forever"); // the word it had for one day
  assertEquals(scopeOf("whenever"), "today");      // unknown is the narrowest
  assertEquals(scopeOf(undefined), "today");
  assertEquals(keptAs("today"), null);
  assertEquals(keptAs("this_week"), null);
  assertEquals(keptAs("next_week"), "next_week");
  assertEquals(keptAs("this_month"), "this_month");
  assertEquals(keptAs("forever"), "until_removed");
});

Deno.test("where they are: the training week is the week of their next session, in the program's own weeks", () => {
  const day = (id: string, week_num: number, day_num: number, status: string | null = null, month_number = 2) => ({ id, week_num, day_num, status, month_number });
  const rows = [
    day("old", 4, 1, null, 1),
    day("a", 5, 1), day("b", 5, 2), day("c", 5, 3),
    day("d", 6, 1, "outline"), day("e", 7, 1, "outline"), day("f", 8, 1, "outline"),
  ];
  // Mid-week: next session is Week 5 Day 2.
  assertEquals(programPosition("p1", rows, ["a"]), { programId: "p1", month: 2, trainingWeek: 5, nextDay: 2, writtenWeeks: [5], unwrittenWeeks: [6, 7, 8] });
  // Every written day trained: the training week is the next one to be written.
  const done = programPosition("p1", rows, ["a", "b", "c"])!;
  assertEquals([done.trainingWeek, done.nextDay], [6, null]);
  // Week 6 already written and nothing of it trained: that is "this week".
  const ahead = programPosition("p1", [...rows.slice(0, 4), day("d", 6, 1), day("d2", 6, 2), ...rows.slice(5)], ["a", "b", "c"])!;
  assertEquals([ahead.trainingWeek, ahead.nextDay, ahead.writtenWeeks, ahead.unwrittenWeeks], [6, 1, [5, 6], [7, 8]]);
  // A day skipped in an earlier week does not hold them there: Week 5 Day 2 skipped, Week 6 Day 1 done.
  const skipped = programPosition("p1", [...rows.slice(0, 4), day("d", 6, 1), day("d2", 6, 2), ...rows.slice(5)], ["a", "c", "d"])!;
  assertEquals([skipped.trainingWeek, skipped.nextDay], [6, 2]);
  assertEquals(programPosition("p1", [], []), null);
  const line = positionLine(programPosition("p1", rows, ["a"])!);
  assert(line.includes("Month 2. Their training week is Week 5 (next session: Week 5 Day 2)."));
  assert(line.includes('"This week" means that training week and "next week" means Week 6, whatever the calendar says.'));
  assert(line.includes("Weeks written: 5. Weeks of this month not written yet: 6, 7, 8."));
  assert(positionLine(done).includes("Their training week is Week 6, which is not written yet."));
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

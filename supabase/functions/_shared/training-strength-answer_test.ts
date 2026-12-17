/**
 * The Training Log's Strength tab, worked out on the server (stage 4c-3).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/training-strength-answer_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { type LiftBlock, type LiftLog, type LiftSet, liftCardOf, strengthAnswer } from "./training-strength-answer.ts";

const TODAY = "2026-12-17";
const log = (id: string, date: string, status = "completed"): LiftLog => ({ id, workout_date: date, status });
const block = (id: string, log_id: string, p: Partial<LiftBlock> = {}): LiftBlock => ({ id, log_id, performed_date: null, rpe: null, ...p });
let n = 0;
const set = (block_id: string, p: Partial<LiftSet> = {}): LiftSet => ({
  id: `s${String(++n).padStart(3, "0")}`, log_id: "x", block_id, movement: "Back Squat", sets: 1, reps: 5, weight: 100, weight_unit: "lbs", rpe: null,
  set_number: 1, reps_completed: null, hold_seconds: null, quality: null, faults_observed: null, sort_order: n, counts_toward: "back_squat", ...p,
});
const answer = (p: { logs: LiftLog[]; blocks: LiftBlock[]; sets: LiftSet[]; lifts?: Record<string, number>; unit?: "kg" | "lb"; window?: "d30" | "d90" | "d180" | "all" }) =>
  strengthAnswer({ lifts: {}, unit: "lb", window: "d90", today: TODAY, ...p });
const cardOf = (a: ReturnType<typeof answer>, key: string) => a.cards.find((c) => c.key === key);

Deno.test("the card is read from the stored label; a set with no lift label is Other Strength", () => {
  assertEquals(liftCardOf("power_clean"), "clean_and_jerk");
  assertEquals(liftCardOf("power_snatch"), "snatch");
  assertEquals(liftCardOf("none"), "other");
  assertEquals(liftCardOf(null), "other");
  assertEquals(liftCardOf("kipping_pull_ups"), "other");
  const a = answer({
    logs: [log("l1", "2026-12-10")], blocks: [block("b1", "l1")],
    // Named a snatch, labelled a deadlift: the label decides.
    sets: [set("b1", { movement: "Snatch Grip Deadlift", counts_toward: "deadlift" }), set("b1", { movement: "Back Squat", counts_toward: null })],
  });
  assertEquals(a.cards.map((c) => c.key), ["deadlift", "other"]);
});

Deno.test("days, sets, reps, volume and best set of a card", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b1", { weight: 200, reps: 5 }), set("b1", { weight: 200, reps: 5 }),
      // A row that stands for three sets.
      set("b2", { weight: 100, weight_unit: "kg", reps: 3, sets: 3 }),
      // No weight: it makes a day, not a set.
      set("b2", { weight: null, reps: 10 }),
    ],
    lifts: { back_squat: 250 },
  });
  const c = cardOf(a, "back_squat")!;
  assertEquals([c.days, c.sets, c.reps], [2, 5, 19]);
  // 100 kg (220.5 lb) is heavier than 200 lb: shown as logged.
  assertEquals(c.best, { weight: 100, unit: "kg", reps: 3, date: "2026-12-08", pct_of_one_rm: 88 });
  assertEquals(c.one_rm, { label: "1RM", value: 250, unit: "lb" });
  assertEquals(c.last_trained, "2026-12-08");
  // 200×5×2 + 220.462×3×3 = 3984.2 lb
  assertEquals(a.volume, [{ key: "back_squat", name: "Back Squat", value: 3984, unit: "lb", share: 100 }]);
  assertEquals(a.top_set, [{ key: "back_squat", name: "Back Squat", weight: 100, unit: "kg", share: 100 }]);
});

Deno.test("the window runs from the member's date; a set counts on the date its block was done", () => {
  const rows = {
    logs: [log("old", "2026-08-01"), log("l2", "2026-11-10")],
    blocks: [block("b1", "old"), block("b2", "l2"), block("b3", "l2", { performed_date: "2026-12-16" })],
    sets: [set("b1", { weight: 300 }), set("b2", { weight: 150 }), set("b3", { weight: 160 })],
  };
  assertEquals(cardOf(answer({ ...rows, window: "d30" }), "back_squat")!.ledger.map((l) => l.date), ["2026-12-16"]);
  assertEquals(cardOf(answer({ ...rows, window: "d90" }), "back_squat")!.days, 2);
  assertEquals(cardOf(answer({ ...rows, window: "all" }), "back_squat")!.days, 3);
  // Thirty days back from the 17th is 17 November: that date is in.
  const edge = answer({ logs: [log("l", "2026-11-17")], blocks: [block("b", "l")], sets: [set("b")], window: "d30" });
  assertEquals(edge.cards.length, 1);
  assertEquals(answer({ logs: [log("l", "2026-11-16")], blocks: [block("b", "l")], sets: [set("b")], window: "d30" }).cards.length, 0);
});

Deno.test("only sessions that count as training are read", () => {
  const a = answer({
    logs: [log("l1", "2026-12-10", "abandoned"), log("l2", "2026-12-11", "in_progress")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [set("b1", { weight: 500 }), set("b2", { weight: 100 })],
  });
  assertEquals(cardOf(a, "back_squat")!.best?.weight, 100);
});

Deno.test("a PR is heavier than everything before it on the card, all time; the first weighted set is not one", () => {
  const rows = {
    logs: [log("l0", "2026-01-05"), log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b0", "l0"), block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b0", { id: "first", weight: 250 }),
      set("b1", { id: "lighter", weight: 240 }),
      set("b2", { id: "pr", weight: 255 }), set("b2", { id: "after", weight: 255 }),
    ],
  };
  const prs = (w: "d90" | "all") => cardOf(answer({ ...rows, window: w }), "back_squat")!.ledger.flatMap((l) => l.sets).filter((s) => s.pr).map((s) => s.id);
  // In the 90 days the 240 is the first set seen, but 250 was lifted in January.
  assertEquals(prs("d90"), ["pr"]);
  assertEquals(prs("all"), ["pr"]);
});

Deno.test("estimated one-rep max: the one rule, best of each day, in the member's unit", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08"), log("l3", "2026-12-15")],
    blocks: [block("b1", "l1"), block("b2", "l2", { rpe: 8 }), block("b3", "l3")],
    sets: [
      // 300×5, no effort given: 300 × (1 + 5/30) = 350.
      set("b1", { weight: 300, reps: 5 }),
      // The block's effort is used when the set has none: 5 + 2 in reserve = 7 → 370.
      set("b2", { weight: 300, reps: 5 }),
      // A single with nothing in reserve is the weight itself.
      set("b3", { weight: 365, reps: 1 }),
    ],
  });
  const c = cardOf(a, "back_squat")!;
  assertEquals(c.est_one_rm!.points.map((p) => [p.date, p.value, p.is_best]), [["2026-12-01", 350, false], ["2026-12-08", 370, true], ["2026-12-15", 365, false]]);
  assertEquals([c.est_one_rm!.best, c.est_one_rm!.latest, c.est_one_rm!.unit], [370, 365, "lb"]);
  assertEquals(c.trend, [350, 370, 365]);
  assertEquals(c.top_sets!.map((p) => [p.date, p.weight, p.bar]), [["2026-12-01", 300, 82.2], ["2026-12-08", 300, 82.2], ["2026-12-15", 365, 100]]);
  // A member in kilos sees the estimate in kilos.
  const kg = answer({ logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")], blocks: [block("b1", "l1"), block("b2", "l2")], sets: [set("b1", { weight: 100, weight_unit: "kg", reps: 1 }), set("b2", { weight: 100, weight_unit: "kg", reps: 5 })], unit: "kg", lifts: { back_squat: 120 } });
  assertEquals(cardOf(kg, "back_squat")!.est_one_rm!.points.map((p) => p.value), [100, 117]);
  assertEquals(cardOf(kg, "back_squat")!.best?.pct_of_one_rm, 83);
});

Deno.test("one day on a card has no charts; Other Strength never has them", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [set("b1"), set("b1", { movement: "Good Morning", counts_toward: "none" }), set("b2", { movement: "Good Morning", counts_toward: "none" })],
  });
  const squat = cardOf(a, "back_squat")!;
  assertEquals([squat.trend, squat.top_sets, squat.est_one_rm], [null, null, null]);
  const other = cardOf(a, "other")!;
  assertEquals([other.days, other.trend, other.top_sets, other.est_one_rm], [2, null, null, null]);
});

Deno.test("the ledger: newest first, one line per date and movement, with its summary", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b1", { reps: 4, rpe: 7 }), set("b1", { reps: 4, rpe: 9 }), set("b1", { reps: 4 }), set("b1", { reps: 4, faults_observed: ["knees in"] }),
      set("b2", { reps: 5 }), set("b2", { reps: 3 }),
      set("b2", { movement: "Pause Back Squat", reps: 2 }),
    ],
  });
  const lines = cardOf(a, "back_squat")!.ledger;
  assertEquals(lines.map((l) => [l.date, l.movement, l.summary, l.effort, l.faults]), [
    ["2026-12-08", "Pause Back Squat", "2 reps", null, []],
    ["2026-12-08", "Back Squat", "2 sets · 8 reps", null, []],
    ["2026-12-01", "Back Squat", "4×4 · 16 reps", 9, ["knees in"]],
  ]);
  assertEquals(lines[2].sets.length, 4);
});

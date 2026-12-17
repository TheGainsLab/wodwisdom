/**
 * The Training Log's Accessory tab, worked out on the server (stage 4c-3).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/training-accessory-answer_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { accessoryAnswer } from "./training-accessory-answer.ts";
import type { LiftBlock, LiftLog, LiftSet } from "./training-strength-answer.ts";

const TODAY = "2026-12-17";
const log = (id: string, date: string, status = "completed"): LiftLog => ({ id, workout_date: date, status });
const block = (id: string, log_id: string, p: Partial<LiftBlock> = {}): LiftBlock => ({ id, log_id, performed_date: null, rpe: null, ...p });
let n = 0;
const set = (block_id: string, p: Partial<LiftSet> = {}): LiftSet => ({
  id: `s${String(++n).padStart(3, "0")}`, log_id: "x", block_id, movement: "Dumbbell Row", sets: 1, reps: 10, weight: 40, weight_unit: "lbs", rpe: null,
  set_number: 1, reps_completed: null, hold_seconds: null, quality: null, faults_observed: null, sort_order: n, counts_toward: "none", ...p,
});
const answer = (p: { logs: LiftLog[]; blocks: LiftBlock[]; sets: LiftSet[]; window?: "d30" | "d90" | "d180" | "all" }) => accessoryAnswer({ window: "d90", today: TODAY, ...p });

Deno.test("one card per stored movement name; sets and reps count weightless work; best is the heaviest set", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b1", { weight: 40 }), set("b1", { weight: 45, reps: 8, reps_completed: 6 }),
      // A row that carries three sets, with no weight.
      set("b2", { weight: null, sets: 3, reps: 12 }),
      set("b2", { movement: "Plank", weight: null, reps: null, hold_seconds: 30 }),
      // Stored differently: its own card. The name is not read.
      set("b2", { movement: "dumbbell row" }),
    ],
  });
  assertEquals(a.cards.map((c) => c.movement), ["Dumbbell Row", "Plank", "dumbbell row"]);
  const c = a.cards[0];
  assertEquals([c.days, c.sets, c.reps, c.last_date], [2, 5, 52, "2026-12-08"]);
  assertEquals(c.best, { weight: 45, unit: "lbs", reps: 6 });
  // One weighted day: no trend line.
  assertEquals(c.trend, null);
  assertEquals(a.cards[1].best, null);
  // Heaviest best set first; no weight last, by name.
  assertEquals(a.by_weight, ["Dumbbell Row", "dumbbell row", "Plank"]);
});

Deno.test("the window, the block's own date, sets marked not done (left out by the read) and sessions that do not count", () => {
  const rows = {
    logs: [log("old", "2026-08-01"), log("l2", "2026-11-10"), log("dead", "2026-12-12", "abandoned")],
    blocks: [block("b1", "old"), block("b2", "l2"), block("b3", "l2", { performed_date: "2026-12-16" }), block("b4", "dead")],
    sets: [set("b1"), set("b2"), set("b3"), set("b4", { weight: 500 })],
  };
  assertEquals(answer({ ...rows, window: "d30" }).cards[0].ledger.map((l) => l.date), ["2026-12-16"]);
  assertEquals(answer({ ...rows, window: "d90" }).cards[0].days, 2);
  const all = answer({ ...rows, window: "all" }).cards[0];
  assertEquals([all.days, all.best?.weight], [3, 40]);
  assertEquals(answer({ logs: [log("l", "2026-11-16")], blocks: [block("b", "l")], sets: [set("b")], window: "d30" }).cards, []);
});

Deno.test("a PR beats every weighted set of the movement before it, all time; the first is not one", () => {
  const rows = {
    logs: [log("l0", "2026-01-05"), log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b0", "l0"), block("b1", "l1"), block("b2", "l2")],
    sets: [set("b0", { id: "first", weight: 50 }), set("b1", { id: "lighter", weight: 45 }), set("b2", { id: "pr", weight: 55 })],
  };
  const prs = (w: "d90" | "all") => answer({ ...rows, window: w }).cards[0].ledger.flatMap((l) => l.sets).filter((s) => s.pr).map((s) => s.id);
  assertEquals(prs("d90"), ["pr"]);
  assertEquals(prs("all"), ["pr"]);
});

Deno.test("the ledger: newest first, one line per date, with its summary and the heaviest weight per day as the trend", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08"), log("l3", "2026-12-15")],
    blocks: [block("b1", "l1"), block("b2", "l2"), block("b3", "l3")],
    sets: [
      set("b1", { rpe: 7 }), set("b1", { rpe: 8 }), set("b1"),
      set("b2", { weight: 20, weight_unit: "kg", reps: 10 }), set("b2", { weight: 25, weight_unit: "kg", reps: 8 }),
      set("b3", { weight: null, reps: 15 }),
      set("b3", { movement: "Plank", weight: null, reps: null, hold_seconds: 30 }), set("b3", { movement: "Plank", weight: null, reps: null, hold_seconds: 45 }),
    ],
  });
  const row = a.cards.find((c) => c.movement === "Dumbbell Row")!;
  assertEquals(row.ledger.map((l) => [l.date, l.summary, l.effort]), [
    ["2026-12-15", "1 set · 15 reps", null],
    ["2026-12-08", "2 sets · 18 reps · top 25kg", null],
    ["2026-12-01", "3×10 · 30 reps · 40lbs", 8],
  ]);
  assertEquals(row.trend!.map((v) => Math.round(v)), [40, 55]);
  assertEquals(a.cards.find((c) => c.movement === "Plank")!.ledger[0].summary, "2 sets · 75s total");
});

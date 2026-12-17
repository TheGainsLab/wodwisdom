/**
 * The Training Log's Skills and Cardio tabs, worked out on the server (stage 4c-4).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/training-skills-answer_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { cardioAnswer, type CardioBlock, skillCardOf, skillsAnswer } from "./training-skills-answer.ts";
import type { LiftBlock, LiftLog, LiftSet } from "./training-strength-answer.ts";

const TODAY = "2026-12-17";
const log = (id: string, date: string, status = "completed"): LiftLog => ({ id, workout_date: date, status });
const block = (id: string, log_id: string, p: Partial<LiftBlock> = {}): LiftBlock => ({ id, log_id, performed_date: null, rpe: null, ...p });
let n = 0;
const set = (block_id: string, p: Partial<LiftSet> = {}): LiftSet => ({
  id: `s${String(++n).padStart(3, "0")}`, log_id: "x", block_id, movement: "Strict Pull Up", sets: 1, reps: 5, weight: null, weight_unit: null, rpe: null,
  set_number: 1, reps_completed: null, hold_seconds: null, quality: null, faults_observed: null, sort_order: n, counts_toward: "strict_pull_ups", ...p,
});
const answer = (p: { logs: LiftLog[]; blocks: LiftBlock[]; sets: LiftSet[]; ratings?: Record<string, string>; window?: "d30" | "d90" | "d180" | "all" }) =>
  skillsAnswer({ ratings: {}, window: "d90", today: TODAY, ...p });
const cardOf = (a: ReturnType<typeof answer>, key: string) => a.cards.find((c) => c.key === key);

Deno.test("the card is read from the stored label; no skill label is Other Skills; the name is not read", () => {
  assertEquals(skillCardOf("chest_to_bar_pull_ups"), "pull_up");
  assertEquals(skillCardOf("legless_rope_climbs"), "rope_climb");
  assertEquals(skillCardOf("ghd_sit_ups"), "other_skills");
  assertEquals(skillCardOf("none"), "other_skills");
  assertEquals(skillCardOf(null), "other_skills");
  assertEquals(skillCardOf("back_squat"), "other_skills");
  const a = answer({
    logs: [log("l1", "2026-12-10")], blocks: [block("b1", "l1")],
    sets: [set("b1", { movement: "Box Jump", counts_toward: "none" }), set("b1", { movement: "Toes To Bar", counts_toward: null }), set("b1")],
  });
  assertEquals(a.cards.map((c) => [c.key, c.sets]), [["strict_pull_up", 1], ["other_skills", 2]]);
});

Deno.test("a reps card: sets, volume, best set, ratings, and reps done read from either column", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b1", { reps: 5 }), set("b1", { reps: 5, reps_completed: 3 }),
      // A row that carries three sets of 4.
      set("b2", { sets: 3, reps: 4 }),
    ],
    ratings: { strict_pull_ups: "intermediate", kipping_pull_ups: "advanced" },
  });
  const c = cardOf(a, "strict_pull_up")!;
  assertEquals([c.days, c.sets, c.volume, c.best, c.last_trained], [2, 5, "20 reps", { kind: "reps", value: 5 }, "2026-12-08"]);
  assertEquals(c.ratings, [{ label: "Strict", level: "intermediate" }]);
  assertEquals(c.trend, [8, 12]);
  assertEquals(c.chart, { title: "Reps per session", points: [{ date: "2026-12-01", label: "8 reps", bar: 66.7 }, { date: "2026-12-08", label: "12 reps", bar: 100 }] });
  assertEquals(a.reps, [{ key: "strict_pull_up", name: "Strict Pull-Up", label: "20", share: 100 }]);
  assertEquals(a.holds, []);
});

Deno.test("a hold card counts seconds; Other Skills has no volume, best or chart", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b1", { movement: "L Sit", counts_toward: "l_sit", reps: null, hold_seconds: 20, sets: 3 }),
      set("b2", { movement: "L Sit", counts_toward: "l_sit", reps: null, hold_seconds: 30 }),
      set("b1", { movement: "Hollow Rock", counts_toward: "none", reps: 20 }), set("b2", { movement: "Hollow Rock", counts_toward: "none", reps: 20 }),
    ],
  });
  const l = cardOf(a, "l_sit")!;
  assertEquals([l.sets, l.volume, l.best, l.chart?.title], [4, "90s total", { kind: "hold", value: 30 }, "Hold time per session"]);
  assertEquals(l.chart!.points.map((p) => p.label), ["60s", "30s"]);
  const o = cardOf(a, "other_skills")!;
  assertEquals([o.sets, o.volume, o.best, o.trend, o.chart], [2, null, null, null, null]);
  assertEquals(a.holds, [{ key: "l_sit", name: "L-Sit", label: "90s", share: 100 }]);
  // Other Skills is charted with the reps cards, by its reps.
  assertEquals(a.reps, [{ key: "other_skills", name: "Other Skills", label: "40", share: 100 }]);
});

Deno.test("the window, the block's own date, and sessions that do not count", () => {
  const rows = {
    logs: [log("old", "2026-08-01"), log("l2", "2026-11-10"), log("dead", "2026-12-12", "abandoned")],
    blocks: [block("b1", "old"), block("b2", "l2"), block("b3", "l2", { performed_date: "2026-12-16" }), block("b4", "dead")],
    sets: [set("b1"), set("b2"), set("b3"), set("b4", { reps: 50 })],
  };
  assertEquals(cardOf(answer({ ...rows, window: "d30" }), "strict_pull_up")!.ledger.map((l) => l.date), ["2026-12-16"]);
  assertEquals(cardOf(answer({ ...rows, window: "d90" }), "strict_pull_up")!.days, 2);
  const all = cardOf(answer({ ...rows, window: "all" }), "strict_pull_up")!;
  assertEquals([all.days, all.best], [3, { kind: "reps", value: 5 }]);
  assertEquals(answer({ logs: [log("l", "2026-11-16")], blocks: [block("b", "l")], sets: [set("b")], window: "d30" }).cards, []);
});

Deno.test("the ledger: newest first, one line per date and movement; each set's own line", () => {
  const a = answer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-08")],
    blocks: [block("b1", "l1"), block("b2", "l2")],
    sets: [
      set("b1", { reps: 4, rpe: 7 }), set("b1", { reps: 4, rpe: 9, faults_observed: ["kipping"] }),
      set("b2", { sets: 3, reps: 9, variation: "banded", scaling_note: "green band" }),
      set("b2", { movement: "Strict Pull Up Hold", reps: null, hold_seconds: 12 }),
      set("b2", { movement: "Scap Pull", reps: null, sets: null }),
    ],
  });
  const lines = cardOf(a, "strict_pull_up")!.ledger;
  assertEquals(lines.map((l) => [l.date, l.movement, l.summary, l.effort, l.faults]), [
    ["2026-12-08", "Scap Pull", "1 set", null, []],
    ["2026-12-08", "Strict Pull Up Hold", "12s hold", null, []],
    ["2026-12-08", "Strict Pull Up", "3×9 · 27 reps", null, []],
    ["2026-12-01", "Strict Pull Up", "2×4 · 8 reps", 9, ["kipping"]],
  ]);
  assertEquals(lines[0].sets[0].text, null); // shown as "Practiced"
  assertEquals(lines[1].sets[0].text, "12s hold");
  assertEquals([lines[2].sets[0].text, lines[2].sets[0].variation, lines[2].sets[0].scaling_note], ["3×9 · 27 reps", "banded", "green band"]);
});

const cardio = (id: string, log_id: string, p: Partial<CardioBlock> = {}): CardioBlock => ({
  id, log_id, performed_date: null, cardio_modality: "row", avg_power_watts: null, avg_w_per_kg: null, joules: null, work_seconds: null, time_domain: null, ...p,
});

Deno.test("cardio: by machine, best watts first, the newest eight, on the block's own date", () => {
  const logs = [...Array(10)].map((_, i) => log(`l${i}`, `2026-12-${String(i + 1).padStart(2, "0")}`)).concat(log("dead", "2026-12-15", "abandoned"));
  const a = cardioAnswer({
    logs,
    blocks: [
      ...[...Array(10)].map((_, i) => cardio(`r${i}`, `l${i}`, { avg_power_watts: 200 + i, avg_w_per_kg: "2.5", joules: 240000, work_seconds: 1205, time_domain: "long" })),
      cardio("b1", "l0", { cardio_modality: "bike_erg", avg_power_watts: "250.6", performed_date: "2026-12-14", joules: 900 }),
      cardio("u1", "l1", { cardio_modality: null }),
      cardio("x", "dead", { avg_power_watts: 900 }),
    ],
  });
  assertEquals(a.cards.map((c) => [c.modality, c.best_watts, c.sessions, c.rows.length, c.more]), [["bike_erg", 251, 1, 1, 0], ["row", 209, 10, 8, 2], ["unknown", null, 1, 1, 0]]);
  assertEquals(a.cards[1].rows[0], { date: "2026-12-10", power: "209 W · 2.50 W/kg", duration: "20:05", time_domain: "long", work: "240 kJ" });
  assertEquals(a.cards[0].rows[0], { date: "2026-12-14", power: "251 W", duration: null, time_domain: null, work: "900 J" });
  assertEquals(a.cards[2].rows[0].power, "—");
});

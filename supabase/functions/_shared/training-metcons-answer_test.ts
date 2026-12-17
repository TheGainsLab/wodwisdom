/**
 * The Training Log's Metcons tab, worked out on the server (stage 4d-1).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/training-metcons-answer_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { type MetconBlock, type MetconLine, type MetconLog, metconsAnswer } from "./training-metcons-answer.ts";

const log = (id: string, date: string, status = "completed"): MetconLog => ({ id, workout_date: date, status });
const block = (id: string, log_id: string, p: Partial<MetconBlock> = {}): MetconBlock => ({
  id, log_id, block_label: "Metcon", block_text: "21-15-9", score: "5:00", rx: false, rpe: null, capped: false, time_domain: "short",
  avg_power_watts: null, avg_w_per_kg: null, joules: null, work_seconds: null, notes: null, performed_date: null, sort_order: 1, ...p,
});
let n = 0;
const line = (block_id: string, movement: string, p: Partial<MetconLine> = {}): MetconLine => ({ id: `e${String(++n).padStart(3, "0")}`, block_id, movement, faults_observed: null, sort_order: n, ...p });

Deno.test("a metcon counts when something was done in it; scaled and capped stay in, with the Rx count", () => {
  const a = metconsAnswer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-02"), log("l3", "2026-12-03", "planned")],
    blocks: [
      block("b1", "l1", { rx: true }),
      block("b2", "l1", { score: null, rx: false, rpe: 7, sort_order: 2 }), // an effort number alone
      block("b3", "l2", { score: " ", rx: false }), // saved with nothing done
      block("b4", "l2", { score: "8:00", capped: true }),
      block("b5", "l3"), // not a trained session
    ],
    lines: [],
  });
  assertEquals([a.completed, a.rx], [3, 1]);
  // Newest first; the same date: the later block first.
  assertEquals(a.history.map((h) => h.id), ["b4", "b2", "b1"]);
  assertEquals(a.history[0].capped, true);
});

Deno.test("a metcon is dated by its block; watts per kilo is the stored figure and its average", () => {
  const a = metconsAnswer({
    logs: [log("l1", "2026-12-01")],
    blocks: [
      block("b1", "l1", { performed_date: "2026-12-04", avg_power_watts: 200, avg_w_per_kg: "2.5", joules: 60000 }),
      block("b2", "l1", { avg_power_watts: 300, avg_w_per_kg: 3.5, joules: 90000, work_seconds: 240, time_domain: "medium" }),
      block("b3", "l1", { time_domain: "medium" }),
    ],
    lines: [],
  });
  assertEquals(a.history[0].date, "2026-12-04");
  assertEquals([a.with_power, a.avg_wkg], [2, 3]);
  // Duration: the stored work time; without one, joules over watts. Shortest first.
  assertEquals(a.bars, [
    { id: "b2", duration_seconds: 240, wkg: 3.5, bucket: "medium" },
    { id: "b1", duration_seconds: 300, wkg: 2.5, bucket: "short" },
  ]);
  assertEquals(a.buckets, [
    { bucket: "short", n: 1, nWithPower: 1, avgWkg: 2.5 },
    { bucket: "medium", n: 2, nWithPower: 1, avgWkg: 3.5 },
    { bucket: "long", n: 0, nWithPower: 0, avgWkg: null },
  ]);
});

Deno.test("the history holds every score and its faults; no percentile, grid or heat map is in the answer (owner, 2026-12-17)", () => {
  const a = metconsAnswer({
    logs: [log("l1", "2026-12-01"), log("l2", "2026-12-05")],
    blocks: [
      // A percentile stored by an older version is in the row; it is not read.
      { ...block("b1", "l1", { block_label: "A", score: "6:40" }), percentile: 30 } as MetconBlock,
      block("b2", "l2", { time_domain: "long", score: "5+7" }),
    ],
    lines: [
      line("b1", "Power Clean"), line("b1", "Double Unders", { faults_observed: ["tripping"] }),
      line("b2", "Row"),
    ],
  });
  assertEquals(a.history.map((h) => [h.id, h.score]), [["b2", "5+7"], ["b1", "6:40"]]);
  assertEquals(a.history.find((h) => h.id === "b1")?.faults, [{ movement: "Double Unders", faults: ["tripping"] }]);
  for (const gone of ["scored", "grid", "skills", "heat"]) assertEquals(gone in a, false, gone);
  assertEquals(a.history.some((h) => "percentile" in h), false);
});

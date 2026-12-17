/**
 * Which stored benchmarks are corrected, and where each stands (stage 4d-4).
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/kilo-benchmark-recompute_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { beforeAfterLine, isControl, recomputeState, scoredOnKilosAsPounds } from "./kilo-benchmark-recompute.ts";

const bench = (score: string) => ({ compute_status: "computed", median_score: score });
const row = (p: { units?: string | null; movements?: Array<{ weight?: number | null; weight_unit?: string | null }>; block?: Record<string, unknown> }) => ({
  units: p.units === undefined ? "kg" : p.units,
  movements: p.movements ?? [{ weight: 25, weight_unit: "kg" }],
  block: { id: "b1", expected_benchmark: bench("6:00"), ...(p.block ?? {}) },
});

Deno.test("a benchmark is listed when it was computed on a weight in kilos", () => {
  assertEquals(scoredOnKilosAsPounds(row({})), true);
  // Written with no unit, for a kilo member.
  assertEquals(scoredOnKilosAsPounds(row({ movements: [{ weight: 25, weight_unit: null }] })), true);
  assertEquals(scoredOnKilosAsPounds(row({ units: "lbs", movements: [{ weight: 25, weight_unit: null }] })), false);
  assertEquals(scoredOnKilosAsPounds(row({ movements: [{ weight: 55, weight_unit: "lbs" }] })), false);
  // No weight at all, or no computed benchmark: nothing to correct.
  assertEquals(scoredOnKilosAsPounds(row({ movements: [{ weight: null, weight_unit: "kg" }] })), false);
  assertEquals(scoredOnKilosAsPounds(row({ block: { expected_benchmark: null } })), false);
  // Once replaced it is still on the list, by the benchmark that was kept.
  assertEquals(scoredOnKilosAsPounds(row({ block: { expected_benchmark_before: bench("6:00"), expected_benchmark: bench("8:30") } })), true);
});

Deno.test("where a block stands: to preview, previewed, failed, applied", () => {
  assertEquals(recomputeState(row({})), "to_preview");
  assertEquals(recomputeState(row({ block: { expected_benchmark_proposed: { bench: bench("8:30"), applied_at: null } } })), "previewed");
  assertEquals(recomputeState(row({ block: { expected_benchmark_proposed: { bench: null, reason: "work_calc_failed", applied_at: null } } })), "preview_failed");
  assertEquals(recomputeState(row({ block: { expected_benchmark_proposed: { bench: bench("8:30"), applied_at: "2026-12-17T17:00:00Z" } } })), "applied");
  assertEquals(beforeAfterLine(row({ block: { expected_benchmark_proposed: { bench: bench("8:30"), applied_at: null } } })),
    { block_id: "b1", state: "previewed", before: "6:00", after: "8:30", reason: null });
  assertEquals(beforeAfterLine(row({ block: { expected_benchmark_proposed: { bench: null, reason: "work_calc_failed" } } })),
    { block_id: "b1", state: "preview_failed", before: "6:00", after: null, reason: "work_calc_failed" });
  // After applying, "before" is still the one that was replaced.
  assertEquals(beforeAfterLine(row({ block: { expected_benchmark: bench("8:30"), expected_benchmark_before: bench("6:00"), expected_benchmark_proposed: { bench: bench("8:30"), applied_at: "x" } } })).before, "6:00");
});

Deno.test("a control is a pound member's untouched, weighted metcon in a live program", () => {
  const lb = { ...row({ units: "lbs", movements: [{ weight: 95, weight_unit: "lbs" }] }), gender: "male", archived: false };
  assertEquals(isControl(lb), true);
  assertEquals(isControl({ ...lb, archived: true }), false);
  assertEquals(isControl({ ...lb, gender: null }), false);
  assertEquals(isControl({ ...lb, units: "kg" }), false);
  assertEquals(isControl({ ...lb, movements: [{ weight: null }] }), false);
  assertEquals(isControl({ ...lb, block: { ...lb.block, expected_benchmark_proposed: {} } }), false);
});

Deno.test("the preview never writes the benchmark in use; only apply and undo do", () => {
  const src = Deno.readTextFileSync(new URL("../recompute-kilo-benchmarks/index.ts", import.meta.url));
  const preview = src.slice(src.indexOf('if (mode === "preview")'), src.indexOf('if (mode === "apply")'));
  const control = src.slice(src.indexOf('if (mode === "control")'), src.indexOf('if (mode === "status")'));
  assertEquals(/expected_benchmark:/.test(preview), false);
  assertEquals(/\.update\(/.test(control), false);
  assertEquals(/expected_benchmark_before: r\.block\.expected_benchmark,/.test(src), true);
});

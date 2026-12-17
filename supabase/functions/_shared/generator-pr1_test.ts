// Generator changes of 2026-11-26 (first of five): see more, rewrite less.
//  - a metcon with no estimate keeps the reason, and the save logs it;
//  - the metcon duration check logs only and never sends a block for a rewrite;
//  - a metcon being rewritten is shown its composed piece and keeps its purpose;
//  - the fit judge is told the movement list is for replacements only.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { missingBenchmarkLines } from "./compute-block-benchmark.ts";
// deno-lint-ignore no-explicit-any
type Any = any;
const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

Deno.test("every metcon with no estimate is listed with its format and the reason", () => {
  const weeks = [{ week_num: 1, days: [
    { day_num: 1, blocks: [
      { block_type: "strength" },
      { block_type: "metcon", scheme_format: { format: "intervals" }, expected_benchmark: null, expected_benchmark_reason: "work_calc_404:movement_not_found" },
    ] },
    { day_num: 2, blocks: [{ block_type: "metcon", scheme_format: { format: "amrap" }, expected_benchmark: { median_score: "5+3" }, expected_benchmark_reason: null }] },
    { day_num: 3, blocks: [{ block_type: "metcon", expected_benchmark: null }] },
  ] }];
  assertEquals(missingBenchmarkLines(weeks), [
    "W1D1 block[1] (intervals): work_calc_404:movement_not_found",
    "W1D3 block[0] (no format): not computed",
  ]);
  assertEquals(missingBenchmarkLines([]), []);
});

Deno.test("the reason is kept when the estimate is computed, and logged at save under its own stage", () => {
  const src = read("./compute-block-benchmark.ts");
  assert(src.includes("const { bench: benchmark, reason } = await computeBlockBenchmarkExplained(block, gender, member);"));
  assert(src.includes('block.expected_benchmark_reason = benchmark ? null : (reason ?? "unknown");'));
  const gen = read("../generate-program-v3/index.ts");
  const saving = gen.slice(gen.indexOf("async function stageSaving("), gen.indexOf("async function runStage("));
  assert(saving.includes("missingBenchmarkLines(output.weeks ?? [])"));
  assert(saving.includes('stage: "benchmark_missing"'));
  // It is not a stored column: the save does not write it.
  assert(!read("./save-program-v3.ts").includes("expected_benchmark_reason"));
});

const SKELETON: Any = { weeks: [{ week_num: 1, days: [{ day_num: 1, metcon_focus: "short · build, high output · anaerobic_capacity" }] }] };
const LONG_METCON = (): Any => ({ month_plan: {}, weeks: [{ week_num: 1, days: [{ day_num: 1, blocks: [
  { block_type: "metcon", block_scheme: "For time", scheme_format: { format: "for_time" }, movements: [{ movement: "Row", distance: 5000, distance_unit: "m" }], expected_benchmark: { median_seconds: 1200 } },
] }] }] });

// Stage 4d-3. Kept here, not with the benchmark's own tests: this one reads
// source files, and that file also runs in a job with no read permission.
Deno.test("the member paths say who the benchmark is for; the gym path does not", () => {
  assert(read("../generate-program-v3/index.ts").includes("recomputeBenchmarks(output, gender, [], PACK, undefined, { units: payload.basics.units })"), "a written week names its member");
  assert(/computeBlockBenchmark\(proposal, normalizeGender\(gender\), \{ units:/.test(read("./block-edit.ts")), "a Coach edit names its member");
  assert(read("./engine/pipeline.ts").includes("await recomputeBenchmarks(output, resolveGender(payload), [], pack);"), "the gym path is as it was");
});

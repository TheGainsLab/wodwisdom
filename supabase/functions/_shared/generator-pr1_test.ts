// Generator changes of 2026-11-26 (first of five): see more, rewrite less.
//  - a metcon with no estimate keeps the reason, and the save logs it;
//  - the metcon duration check logs only and never sends a block for a rewrite;
//  - a metcon being rewritten is shown its composed piece and keeps its purpose;
//  - the fit judge is told the movement list is for replacements only.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ALL_AUDITS, AUDIT_KIND, SOFT_AUDITS } from "./audits.ts";
import { classifyFailuresByKind, runAudits, runSoftAudits } from "./audit-runner.ts";
import { missingBenchmarkLines } from "./compute-block-benchmark.ts";
import { buildSurgicalUserMessage, SURGICAL_SYSTEM_PROMPT } from "./surgical-block-fix.ts";
import { applySurgicalFixes } from "./engine/pipeline.ts";
import { withoutComposedMetconLines } from "./place-metcons.ts";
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
  assert(src.includes("const { bench: benchmark, reason } = await computeBlockBenchmarkExplained(block, gender);"));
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

Deno.test("a metcon outside its time domain is logged and never sent for a rewrite", () => {
  const ctx = { output: LONG_METCON(), daysPerWeek: 1, lifts: {}, vocabulary: [], skeleton: SKELETON, expectedWeeks: 1 };
  // Not a hard audit: no failure, so no rewrite and no residual.
  const hard = runAudits(ctx);
  assertEquals(hard.all.some((r) => r.rule === "metcon_duration_matches_focus"), false);
  assertEquals(classifyFailuresByKind(hard.failures)["block-local"].some((f) => f.rule === "metcon_duration_matches_focus"), false);
  assertEquals((AUDIT_KIND as Record<string, string>).metcon_duration_matches_focus, undefined);
  // It is a log-only audit, and it still finds the mismatch.
  const soft = runSoftAudits(ctx);
  const found = soft.failures.find((f) => f.rule === "metcon_duration_matches_focus");
  assert(found && found.violations[0].includes("short bucket") && found.violations[0].includes("~20:00"));
  assertEquals(ALL_AUDITS.length + SOFT_AUDITS.length >= 2, true);
  // The save passes the plan to the log-only audits, or the check would see nothing.
  const gen = read("../generate-program-v3/index.ts");
  assert(/runSoftAudits\(\{[\s\S]{0,400}skeleton,\n\s*\}\)/.test(gen));
});

const COMPOSED: Any = {
  week_num: 1, day_num: 1, format: "amrap", scheme_format: { format: "amrap", minutes: 12 }, time_cap_seconds: 720, stated_duration_minutes: 12, monostructural: false,
  stimulus_note: "Sustained: unbroken wall balls through round three.",
  movements: [{ movement: "Wall Ball", rep_scheme: [15], weight: 20, weight_unit: "lbs", on_barbell: false, counts_toward: "none" }, { movement: "Row", calories: 12, machine: "row", counts_toward: "none" }],
};
const BLOCK: Any = { block_type: "metcon", block_scheme: "AMRAP 12", movements: [{ movement: "Wall Ball", reps: 15 }, { movement: "Row" }] };
const PAYLOAD: Any = { basics: { units: "lbs" }, lifts: {}, vocabulary: ["Wall Ball", "Row"], training_context: {} };

Deno.test("the rewriter is never shown a composed piece: a member's metcon is not its to rewrite", () => {
  const msg = buildSurgicalUserMessage(PAYLOAD, null, 1, 1, 0, BLOCK, ["required_fields: Row has no volume"]);
  assert(!msg.includes("COMPOSED PIECE"));
  assert(SURGICAL_SYSTEM_PROMPT.includes("A member's metcon is never sent to you"));
  for (const gone of ["It is NOT yours to redesign.", "COMPOSED PIECE"]) assert(!SURGICAL_SYSTEM_PROMPT.includes(gone), gone);
  // The rewriter takes the time domain from the planner's field, and is not told a duration check rewrites.
  assert(SURGICAL_SYSTEM_PROMPT.includes("metcon_time_domain"));
  assert(!SURGICAL_SYSTEM_PROMPT.includes("long aerobic chipper"));
  assert(!SURGICAL_SYSTEM_PROMPT.includes("The audit will reject rewrites whose computed duration"));
});

Deno.test("a composed metcon's failed lines are left to the composer; the rewriter gets every other block's", async () => {
  const seen: Any[] = [];
  const pack: Any = { recovery: {
    surgicallyRewriteBlock: (_p: Any, _s: Any, w: number, d: number, i: number, b: Any) => {
      seen.push([w, d, i, b.block_type]);
      return Promise.resolve({ block_type: b.block_type, block_notes: "rewriter's own words", scheme_format: { format: "straight_sets" }, movements: b.movements });
    },
    spliceBlock: (out: Any, w: number, d: number, i: number, nb: Any) => { out.weeks[0].days[0].blocks[i] = nb; return w === 1 && d === 1; },
  } };
  const output: Any = { month_plan: {}, weeks: [{ week_num: 1, days: [{ day_num: 1, blocks: [
    { block_type: "strength", movements: [{ movement: "Back Squat", sets: 5, reps: 5 }] },
    { ...BLOCK },
  ] }, { day_num: 2, blocks: [{ ...BLOCK }] }] }] };
  const failures: Any = [
    { rule: "required_fields", passed: false, violations: ["Week 1 Day 1 block[0] (strength): something", "Week 1 Day 1 block[1] (metcon): something"] },
    { rule: "metcon_no_drills", passed: false, violations: ["Week 1 Day 1 block[1] (metcon): a drill"] },
    { rule: "metcon_one_piece", passed: false, violations: ["Week 1 Day 2: has 2 metcon blocks"] },
  ];
  // Day 1's metcon was written by the composer; day 2 has no composed piece.
  const kept = withoutComposedMetconLines(failures, output, [COMPOSED]);
  assertEquals(kept.map((f: Any) => [f.rule, f.violations]), [
    ["required_fields", ["Week 1 Day 1 block[0] (strength): something"]],
    ["metcon_one_piece", ["Week 1 Day 2: has 2 metcon blocks"]],
  ]);
  // A piece stored in the old design form, or no pieces at all (a gym class), changes nothing.
  assertEquals(withoutComposedMetconLines(failures, output, [{ ...COMPOSED, scheme_format: undefined }]), failures);
  assertEquals(withoutComposedMetconLines(failures, output, []), failures);
  const r = await applySurgicalFixes(output, [kept[0]], PAYLOAD, { weeks: [] } as Any, pack);
  assertEquals(r.rewritten, 1);
  assertEquals(seen, [[1, 1, 0, "strength"]]);
  assertEquals(output.weeks[0].days[0].blocks[1], BLOCK); // the metcon is untouched
  const gen = read("../generate-program-v3/index.ts");
  assert(gen.includes('applySurgicalFixes(output, byKind["block-local"], payload, skeleton, PACK, await memberFileFor(supa, job.user_id))'));
  assert(gen.includes("const failures = withoutComposedMetconLines(run.failures, output, composedMetcons);"));
});

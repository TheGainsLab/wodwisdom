// D114 and D111 (owner, 2026-12-19): a sequencer day is stored complete, its
// rest worked out once, in seconds, when it is saved; defaults that no stored
// day needs are gone; every saved session keeps its targets part by part.
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { blockCountOf, burstEverySeconds, completeBlock, IncompleteEngineDay, REST_RULES, resolveSegments, restSeconds, type CatalogEngineDay } from "./engine-block-resolve.ts";
import { dayRows } from "./engine-day-rows.ts";
import { describeWorkout } from "./engine-structure.ts";
import { authoredFraction } from "./engine-targets.ts";
import { hasSavedTargets, savedTargetsText } from "./engine-saved-targets.ts";
import { formatEngineSession } from "./training-history.ts";

const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
// deno-lint-ignore no-explicit-any
type Any = any;
const day = (blocks: Any[], extra: Partial<CatalogEngineDay> = {}): CatalogEngineDay => ({
  day_number: 1, day_type: "interval", phase: 1, month: 1, block_count: blocks.length, set_rest_seconds: null,
  block_1_params: blocks[0] ?? null, block_2_params: blocks[1] ?? null, block_3_params: blocks[2] ?? null, block_4_params: blocks[3] ?? null, ...extra,
});
const quiet = <T>(f: () => T): T => { const was = console.error; console.error = () => {}; try { return f(); } finally { console.error = was; } };

Deno.test("a rest rule becomes seconds once, at save, and what was written is kept beside it", () => {
  const stored = completeBlock({ rounds: 6, workDuration: 75, restDuration: "one_point_five_to_three_times_work", paceRange: [0.9, 1] });
  assertEquals(stored.restDuration, 169);
  assertEquals(stored.restDurationWritten, "one_point_five_to_three_times_work");
  assertEquals(completeBlock({ rounds: 4, workDuration: 180, restDuration: 90 }), { rounds: 4, workDuration: 180, restDuration: 90 });
  assertEquals(completeBlock({ rounds: 1, workDuration: 1200 }), { rounds: 1, workDuration: 1200 });
  // The stored day plays exactly what the rule played.
  const before = quiet(() => resolveSegments(day([{ rounds: 3, workDuration: 60, restDuration: "five_times_work", paceRange: "max_effort" }])));
  const after = resolveSegments(day([completeBlock({ rounds: 3, workDuration: 60, restDuration: "five_times_work", paceRange: "max_effort" })]));
  assertEquals(after, before);
  assertEquals(after.filter((s) => s.type === "rest").map((s) => s.duration_seconds), [300, 300]);
});

Deno.test("a block that cannot be stored complete is refused, never filled in", () => {
  for (const block of [
    { rounds: "inherit_from_part_a", workDuration: "inherit_from_part_a", restDuration: "one_to_one_point_five_times_work" },
    { rounds: 4, restDuration: 60 },
    { rounds: 4, workDuration: 60, restDuration: "a_little" },
    { rounds: 1, workDuration: 1800, workProgression: "continuous_with_bursts", burstTiming: "sometimes", burstDuration: 10 },
    { rounds: 1, workDuration: 1800, workProgression: "progressive_flux_intensity", baseDuration: 300, fluxDuration: 60 },
    { rounds: 1, workDuration: 1800, workProgression: "alternating_paces", fluxDuration: 60 },
  ]) assertThrows(() => completeBlock(block as Any), IncompleteEngineDay);
  const save = read("./run-resequence.ts");
  assert(save.includes("const blocks = day.blocks.map((b) => completeBlock(b as Record<string, unknown>));"));
});

Deno.test("one table of rest rules on the server; the row writer and the structure line read it", () => {
  assertEquals(Object.keys(REST_RULES).length, 9);
  assertEquals(restSeconds(90, 60), 90);
  assertEquals(restSeconds(undefined, 60), 0);
  assertEquals(restSeconds("one_third_work", 75), 25);
  assertEquals(quiet(() => restSeconds("a_little", 60)), 0);
  for (const f of ["./engine-day-rows.ts", "./engine-structure.ts"]) {
    const src = read(f);
    assert(src.includes("restSeconds(bp.restDuration") && !src.includes("two_to_three_times_work"), f);
  }
  // The prepared statement uses the same multiples.
  const sql = read("../../migrations/20261219120000_sequencer_days_rest_in_seconds.sql");
  assert(sql.includes("NOT APPLIED BY THE BUILD"));
  for (const [rule, multiple] of Object.entries(REST_RULES)) {
    const line = sql.split("\n").find((l) => l.includes(`WHEN '${rule}' THEN`));
    assert(line, rule);
    const expr = line!.split("THEN")[1].trim().replace(/^round\((.*)\)$/, "$1");
    const got = expr === "work" ? 1 : expr.includes("/") ? 1 / Number(expr.split("/")[1]) : Number(expr.split("*")[1]);
    assert(Math.abs(got - multiple) < 1e-9, `${rule}: ${expr}`);
  }
});

Deno.test("no number stands in for a missing one when a stored day is read", () => {
  assertEquals(burstEverySeconds("every_7_minutes"), 420);
  assertEquals(burstEverySeconds("sometimes"), null);
  assertEquals(blockCountOf(day([{ rounds: 1, workDuration: 60 }])), 1);
  assertEquals(quiet(() => blockCountOf({ ...day([{ rounds: 1, workDuration: 60 }, { rounds: 1, workDuration: 60 }]), block_count: null })), 2);
  // No rounds stored: the block plays nothing (it used to play one round).
  assertEquals(quiet(() => resolveSegments(day([{ workDuration: 60, restDuration: 30 }]))), []);
  assertEquals(quiet(() => dayRows(day([{ workDuration: 60, restDuration: 30 }]), null))[0].rows, []);
  assertEquals(describeWorkout(day([{ workDuration: 60, restDuration: 30 }])).blocks, []);
  // A rising flux with no start stored has no percentage and no target (it used to get 75%).
  const flux = { rounds: 1, workDuration: 720, workProgression: "progressive_flux_intensity", baseDuration: 300, fluxDuration: 60, basePace: [0.7, 0.7] };
  const parts = resolveSegments(day([flux]));
  assertEquals(parts.filter((s) => s.label === "Flux").map((s) => [s.pace_frac, s.intensity]), [[null, ""], [null, ""]]);
  assertEquals(authoredFraction(flux as Any, { label: "Flux", duration_seconds: 60, round_index: 1, rounds: 2 }), null);
  assertEquals(authoredFraction({ ...flux, fluxStartIntensity: 0.8, fluxIncrement: 0.05 } as Any, { label: "Flux", duration_seconds: 60, round_index: 1, rounds: 2 }), 0.8 + 0.05);
  for (const f of ["./engine-block-resolve.ts", "./engine-day-rows.ts", "./engine-structure.ts", "./engine-targets.ts"]) {
    const src = read(f);
    for (const gone of ["?? 0.75", "?? 0.05", ": 300;", "Duration, 300)", "Duration, 60)", "block_count ?? 1", "kEffort ?? 1"]) assert(!src.includes(gone), `${f}: ${gone}`);
  }
  assert(!read("./engine-review.ts").includes("total_intervals) ?? 1"));
});

Deno.test("every saved session keeps the targets it was shown, and a past session is read from them", () => {
  const save = read("../engine-session-save/index.ts");
  assert(save.includes("targets: machine.snapshot,") && !save.includes('machine.mode === "curve" ? machine.snapshot'));
  assert(read("./member-record.ts").includes("workout_data, targets, "));

  const shown = { version: 1, mode: "legacy", blocks: [[
    { label: "Work", target_pace: 250, duration_seconds: 180 }, { label: "Work", target_pace: 250, duration_seconds: 180 },
    { label: "Work", target_pace: 262.46, duration_seconds: 180 }, { label: "Max Effort", target_pace: null, duration_seconds: 30 },
  ]] };
  assert(hasSavedTargets(shown));
  assertEquals(savedTargetsText(shown), "Work 2 × 250, Work 1 × 262.5");
  // One target throughout is already the session's one target: nothing is repeated.
  assertEquals(savedTargetsText({ blocks: [[{ label: "Work", target_pace: 250 }, { label: "Work", target_pace: 250 }]] }), "");
  // Saved before targets were kept: nothing is rebuilt.
  assert(!hasSavedTargets(null));
  assertEquals(savedTargetsText(null), "");

  const session = { id: "s", date: "2026-12-10", day_type: "interval", modality: "c2_row_erg", units: "cal", target_pace: "254.2", actual_pace: "260", total_output: "130", performance_ratio: "1.02", average_heart_rate: null, peak_heart_rate: null, perceived_exertion: null, workout_data: null };
  assert(formatEngineSession({ ...session, targets: shown } as Any).includes("target 254.2, 102% of target, targets as shown, cal/min: Work 2 × 250, Work 1 × 262.5"));
  assert(!formatEngineSession(session as Any).includes("targets as shown"));
  assert(read("./engine-section.ts").includes("only the one average target is on file, not the targets of the separate parts."));
});

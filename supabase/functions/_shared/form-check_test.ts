// deno test supabase/functions/_shared/form-check_test.ts --no-check --allow-read --allow-env
//
// ONE CHECKING PROCESS (2026-12-02). One form-only check for everything an AI
// writes into a program, and one response to a miss: back, once, to the AI
// that wrote it. Before: four paths with four sets of checks, a block
// rewriter that redid a failing block up to 6 passes, and checks that matched
// movement names against lists of words.
import { assert, assertEquals } from "jsr:@std/assert";
import { blockFormProblems, formSendBack, weekFormProblems } from "./form-check.ts";
import { metconFormProblems } from "./compose-metcons.ts";
import { liftKeyOf } from "./lift-key.ts";
import { clampLoadSanity } from "./programmatic-fixes.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const exists = (rel: string) => { try { Deno.statSync(new URL(rel, import.meta.url)); return true; } catch { return false; } };

const strength = (movements: Any[], extra: Any = {}): Any => ({ block_type: "strength", scheme_format: { format: "work_sets", rest_seconds: 120 }, movements, ...extra });
const metcon = (extra: Any = {}): Any => ({ block_type: "metcon", scheme_format: { format: "amrap", minutes: 12 }, time_cap_seconds: 720, movements: [{ movement: "Burpee", rep_scheme: [10] }], ...extra });

Deno.test("a block that can be saved and read has no problems, whatever it holds", () => {
  assertEquals(blockFormProblems(strength([{ movement: "Back Squat", sets: 5, rep_scheme: [5, 5, 5, 5, 5], weight: 225 }])), []);
  assertEquals(blockFormProblems(metcon()), []);
  // Any movement name is fine: nothing is matched against a list.
  for (const name of ["Plank", "Hollow Rock", "Echo Bike", "Kettlebell Row", "something nobody has heard of"]) {
    assertEquals(blockFormProblems(metcon({ movements: [{ movement: name, rep_scheme: [10] }] })), [], name);
  }
  // Two machines, two barbell weights, a "work up to" header: coaching, not form.
  assertEquals(blockFormProblems(metcon({ movements: [
    { movement: "Row", calories: 12 }, { movement: "Air Bike", calories: 12 },
    { movement: "Deadlift", rep_scheme: [10], weight: 225 }, { movement: "Push Press", rep_scheme: [10], weight: 95 },
  ] })), []);
});

Deno.test("what stops a block being saved: no movements, no name, no numbers, a bad type, a format missing what it needs", () => {
  assert(blockFormProblems(strength([])).some((p) => p.includes("no movements")));
  assert(blockFormProblems(strength([{ movement: "  ", sets: 3, reps: 5 }])).some((p) => p.includes("no name")));
  assert(blockFormProblems(strength([{ movement: "Strict Press" }])).some((p) => p.includes('"Strict Press": no numbers')));
  assert(blockFormProblems({ ...metcon(), block_type: "finisher" } as Any).some((p) => p.includes('block_type "finisher" is not one of')));
  assert(blockFormProblems({ ...metcon(), scheme_format: undefined } as Any).some((p) => p.includes("scheme_format is missing")));
  assert(blockFormProblems(metcon({ scheme_format: { format: "amrap" } })).some((p) => p.includes("minutes is required")));
  assert(blockFormProblems(metcon({ scheme_format: { format: "intervals", rounds: 4 } })).some((p) => p.includes("work_seconds is required")));
  // An EMOM whose minutes do not divide by its stations, and a ladder that disagrees with its rows.
  assert(blockFormProblems(metcon({ scheme_format: { format: "emom", minutes: 14, stations: [[0], [1], [2]] }, movements: [1, 2, 3].map((n) => ({ movement: `M${n}`, rep_scheme: [5] })) })).some((p) => p.includes("not a multiple of 3 stations")));
  assert(blockFormProblems(metcon({ scheme_format: { format: "for_time", rounds_pattern: [21, 15, 9] }, movements: [{ movement: "Thruster", rep_scheme: [21, 15, 10] }] })).some((p) => p.includes("does not match")));
  assert(blockFormProblems(metcon({ movements: [{ movement: "Run", distance: 400 }] })).some((p) => p.includes("no distance_unit")));
  // rep_scheme alone, calories alone, and max_effort are each a movement's numbers.
  assertEquals(blockFormProblems(metcon({ movements: [{ movement: "Wall Ball", rep_scheme: [21, 15, 9] }], scheme_format: { format: "for_time", rounds_pattern: [21, 15, 9] } })), []);
});

Deno.test("a warm-up or cool-down movement may be a name alone, for every writer", () => {
  // The change flow's old checker demanded numbers on every movement of every
  // block, so a coach-made change to a warm-up was sent back for something a
  // normal week was allowed to write.
  for (const type of ["warm-up", "cool-down", "mobility", "active-recovery"]) {
    assertEquals(blockFormProblems({ block_type: type, block_label: "Prep", movements: [{ movement: "Cat-cow, slow" }] } as Any), [], type);
  }
  for (const type of ["strength", "accessory", "skills", "metcon"]) {
    assert(blockFormProblems({ block_type: type, scheme_format: { format: "straight_sets" }, movements: [{ movement: "Something" }] } as Any).some((p) => p.includes("no numbers")), type);
  }
});

Deno.test("a max-effort row sits where a clock caps it", () => {
  const ok = metcon({ scheme_format: { format: "intervals", rounds: 4, work_seconds: 240, rest_seconds: 60, amrap_each_interval: true }, time_cap_seconds: 1200,
    movements: [{ movement: "Row", calories: 12 }, { movement: "Burpee", max_effort: true }] });
  assertEquals(blockFormProblems(ok), []);
  assert(blockFormProblems(metcon({ movements: [{ movement: "Burpee", max_effort: true }] })).some((p) => p.includes("inside an AMRAP")));
  assert(blockFormProblems({ ...ok, movements: [{ movement: "Burpee", max_effort: true }, { movement: "Row", calories: 12 }] }).some((p) => p.includes("not the last")));
  assert(blockFormProblems({ ...ok, movements: [{ movement: "Row", calories: 12 }, { movement: "Burpee", max_effort: true, rep_scheme: [20] }] }).some((p) => p.includes("together with a number")));
  assert(blockFormProblems(strength([{ movement: "Back Squat", max_effort: true }])).some((p) => p.includes("only valid in a metcon")));
});

Deno.test("a week: its days, each day's planned blocks, one metcon a day, and every block; a composed metcon is left to the composer", () => {
  const day = (n: number, blocks: Any[]) => ({ day_num: n, blocks });
  const plan = [1, 2].map((n) => ({ day_num: n, block_types: ["warm-up", "strength", "metcon"] }));
  const warm = { block_type: "warm-up", block_label: "Prep", movements: [{ movement: "Row" }] };
  const good: Any = { week_num: 3, days: [day(1, [warm, strength([{ movement: "Back Squat", sets: 5, reps: 5 }]), metcon()]), day(2, [warm, strength([{ movement: "Deadlift", sets: 3, reps: 5 }]), metcon()])] };
  assertEquals(weekFormProblems(good, { daysPerWeek: 2, planDays: plan }), []);
  assert(weekFormProblems(good, { daysPerWeek: 3, planDays: plan })[0].includes("has 2 day(s); it must have exactly 3"));
  const bad: Any = { week_num: 3, days: [day(1, [warm, metcon(), metcon()]), day(2, [warm, strength([{ movement: "Deadlift" }]), metcon({ movements: [{ movement: "Burpee" }] })])] };
  const lines = weekFormProblems(bad, { daysPerWeek: 2, planDays: plan });
  assert(lines.some((l) => l === "Week 3 Day 1: more than one metcon block. A day has one."));
  assert(lines.some((l) => l === "Week 3 Day 1: the plan gave this day strength and the day has none."));
  assert(lines.some((l) => l.startsWith('Week 3 Day 2 (strength) "Deadlift": no numbers')));
  assert(lines.some((l) => l.startsWith('Week 3 Day 2 (metcon) "Burpee": no numbers')));
  // Day 2's metcon was written by the composer: the week writer is not sent its lines.
  const leftOut = weekFormProblems(bad, { daysPerWeek: 2, planDays: plan, leaveOut: (d, b) => d === 2 && b.block_type === "metcon" });
  assertEquals(leftOut.some((l) => l.includes("(metcon)")), false);
  assert(leftOut.some((l) => l.includes('"Deadlift": no numbers')));
  // The send-back shows the week writer its own week and each place that is wrong.
  const back = formSendBack(lines, bad);
  assert(back.startsWith("WHAT YOU WROTE CANNOT BE SAVED AS IT IS.") && back.includes("everything else exactly as it is below"));
  assert(back.includes(`THE WEEK AS YOU WROTE IT:\n${JSON.stringify(bad)}`) && lines.every((l) => back.includes(`  - ${l}`)));
});

Deno.test("the same check is used by every writer, and a miss goes back once to the AI that wrote it", () => {
  // Composer: its pieces, as the blocks they will be saved as.
  const piece: Any = { week_num: 1, day_num: 2, format: "amrap", scheme_format: { format: "amrap", minutes: 12 }, time_cap_seconds: 720, stated_duration_minutes: 12, stimulus_note: "Steady.", monostructural: false, movements: [{ movement: "Plank", rep_scheme: [10], counts_toward: "none" }] };
  assertEquals(metconFormProblems([piece]), []); // a movement's name is nobody's business here
  assertEquals(metconFormProblems([{ ...piece, movements: [{ movement: "Burpee", counts_toward: "none" }] }])[0].startsWith('W1D2 (metcon) "Burpee": no numbers'), true);
  const compose = read("./compose-metcons.ts");
  assert(compose.includes('import { blockFormProblems } from "./form-check.ts";'));
  for (const gone of ["auditMetconDrills", "auditMetconMonostructural", "auditMetconBarbellLoads", "./audits.ts"]) assert(!compose.includes(gone), gone);
  // Change writer: the day's blocks; a block still broken after the send-back is not saved.
  const chat = read("../chat/index.ts");
  assert(chat.includes("blockFormProblems(c.block).map((p) => `Day ${dayOfBlock(c.block_id)} ${c.block.block_type}: ${p}`)"));
  assert(chat.includes("const stillMalformed = blockFormProblems(c.block);"));
  assert(!chat.includes("validateBlockProposal") && !read("./block-edit.ts").includes("validateBlockProposal"));
  // Week writer: the week goes back to the week writer once, as its own run of the stage; what remains is recorded.
  const gen = read("../generate-program-v3/index.ts");
  const fill = gen.slice(gen.indexOf("async function stageFillWeek("), gen.indexOf("async function logLoadClamp("));
  assert(fill.includes("const problems = [...weekFormProblems(wk, {") && fill.includes("}), ...loads.problems];"));
  assert(fill.includes('leaveOut: (dayNum, block) => block.block_type === "metcon" && composedDays.has(dayNum),'));
  assert(/if \(problems\.length > 0 && !secondTry\) \{[\s\S]{0,400}next: `fill_week_\$\{weekNum\}` as Stage,/.test(fill));
  // It is shown the week as IT wrote it (the composer's metcons are not its own).
  assert(fill.includes("resumeState: { ...rs, weekSendBack: { week: weekNum, problems, asWritten: withoutComposedMetcons(wk, composedDays) } },"));
  assert(fill.includes("formSendBack(rs.weekSendBack.problems, rs.weekSendBack.asWritten)"));
  assert(fill.includes("const formResidual = [...(rs.formResidual ?? []), ...problems];"));
  assert(gen.includes('stage: "fill_residual",\n      violations: residuals,'));
});

Deno.test("the block rewriter, the three-route sorting and the word-matching checks are gone", () => {
  for (const file of ["./audits.ts", "./audit-runner.ts", "./plan-fidelity.ts", "./surgical-block-fix.ts", "./stage3-machine-rows.ts", "../generate-program-v2/index.ts"]) {
    assertEquals(exists(file), false, `${file} is still there`);
  }
  const files = ["../generate-program-v3/index.ts", "../gym-generate/index.ts", "../metcon-dry-run/index.ts", "./engine/pipeline.ts", "./engine/run-engine.ts", "./v3-dispatcher.ts", "./gym-dispatcher.ts", "./domain-packs/crossfit/index.ts", "./domain-packs/types.ts", "./form-check.ts"];
  for (const f of files) {
    const src = read(f);
    for (const gone of ["applySurgicalFixes", "surgicallyRewriteBlock", "stageSurgical", "classifyFailuresByKind", "AUDIT_KIND", "runSoftAudits", "MAX_SURGICAL_PASSES", "STALL_HALT_PASSES", "auditOutput(", "_KEYWORDS", 'case "surgical"']) {
      assert(!src.includes(gone), `${f} still has ${gone}`);
    }
  }
  // The form check reads typed fields only: it holds no list of movement names.
  const form = read("./form-check.ts");
  assert(!/\.toLowerCase\(\)\.includes\(|KEYWORDS|isMonostructural|isBarbellLoadedMovement|isMetconBannedDrill/.test(form));
  // The coaching rules those checks stood for are in the writers' instructions.
  assert(read("./metcon-composer-prompt.ts").includes("ONE MACHINE MAX per round-based piece"));
  assert(read("./metcon-composer-prompt.ts").includes("Barbell movements within one piece share ONE load"));
  assert(read("./v3-skeleton-prompt.ts").includes("Do not give two consecutive training days the same main lift."));
  assert(read("./v2-system-prompt.ts").includes("WORK-UP"));
  assert(read("./v2-system-prompt.ts").includes("WHAT IS CHECKED AFTER YOU"));
  assert(!read("./v2-system-prompt.ts").includes("AUDIT RULES"));
});

Deno.test("the one thing code changes: a weight above the member's own max, found by the AI's tag and never by the name", () => {
  const out: Any = { weeks: [{ week_num: 1, days: [{ day_num: 1, blocks: [
    { block_type: "strength", block_scheme: "5x5", movements: [
      { movement: "Barbell Back Squat", weight: 500, weight_unit: "lbs", on_barbell: true, counts_toward: "back_squat" },
      // No tag: the name is not read, so this is judged only against the highest max on file.
      { movement: "Back Squat", weight: 390, weight_unit: "lbs" },
      { movement: "Dumbbell Bench Press", weight: 70, weight_unit: "lbs", on_barbell: false, counts_toward: "bench_press" },
    ] },
    { block_type: "strength", block_scheme: "Work up to a heavy single", block_notes: "1RM attempt", movements: [
      { movement: "Deadlift", weight: 520, weight_unit: "lbs", on_barbell: true, counts_toward: "deadlift" },
    ] },
  ] }] }] };
  const r = clampLoadSanity(out, { back_squat: 300, deadlift: 400, bench_press: 200 });
  const [tagged, untagged, dumbbell] = out.weeks[0].days[0].blocks[0].movements;
  assertEquals(tagged.weight, 300);    // lowered to the tagged lift's max
  assertEquals(untagged.weight, 390);  // not matched to "Back Squat" by its name; under the highest max (400)
  assertEquals(dumbbell.weight, 70);   // not on a barbell: never judged against a barbell max
  assertEquals(out.weeks[0].days[0].blocks[1].movements[0].weight, 520); // a max attempt is left alone
  assertEquals(r.patched, 1);
  assertEquals(liftKeyOf({ movement: "Back Squat" }), undefined);
  // It runs in the build without any check deciding whether to: stageBenchmarkAudit calls it directly.
  const gen = read("../generate-program-v3/index.ts");
  assert(gen.includes("const guard = clampLoadSanity(output, payload.lifts);"));
});

// What the AI Coach is told about today's Engine targets: the athlete's
// screen, line by line, and that the screen is the authority.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { SCREEN_TARGETS_RULES, screenTargetsBlock, screenTargetsKey } from "./engine-screen-targets.ts";
import { ENGINE_SECTION_RULES } from "./engine-chat-context.ts";
import { calculatePace, energySystemPaces, heartRate, machineUnit, workSeconds } from "./engine-analytics.ts";
// deno-lint-ignore no-explicit-any
type Any = any;

const LINES = ["R1 2min: ~36 cal (18 cal/min)", "REST 1min", "R2 2min: ~40 cal (20 cal/min)", "R3 30s: Max Effort"];

Deno.test("the coach is given the screen's lines exactly, and told the screen is the authority", () => {
  const block = screenTargetsBlock(LINES);
  for (const l of LINES) assert(block.includes(`  ${l}`), l);
  assert(block.includes("EXACTLY AS SHOWN ON THE ATHLETE'S SCREEN"));
  // The lines are facts; what the coach does with them is in its instructions.
  assert(!block.includes("THE SCREEN IS THE AUTHORITY") && !block.includes("never"));
  assert(SCREEN_TARGETS_RULES.includes("THE SCREEN IS THE AUTHORITY"));
  assert(SCREEN_TARGETS_RULES.includes("Never blend them into one pace"));
  assert(SCREEN_TARGETS_RULES.includes("their screen is right"));
  assertEquals(screenTargetsBlock([]), "");
});

Deno.test("the old instruction is gone: no single number is called authoritative or 'on the screen'", async () => {
  const chat = await Deno.readTextFile(new URL("../chat/index.ts", import.meta.url));
  assert(!chat.includes("This is the number on the athlete's screen"));
  assert(!chat.includes("AUTHORITATIVE): "));
  assert(!chat.includes("rather than proposing a different number"));
  const blocks = await Deno.readTextFile(new URL("./engine-chat-context.ts", import.meta.url));
  assert(!blocks.includes("This is the number on the athlete's screen"));
  assert(!blocks.includes("AUTHORITATIVE): "));
  assert(!blocks.includes("rather than proposing a different number"));
  // A cached quick answer is keyed by the rows it was written for.
  assert(chat.includes("screenTargetsKey(engineDayLines)"));
});

// Founder, 2026-12-16: every figure about a member is worked out once, on the
// server. The day's targets are the server's rows; the browser sends none.
Deno.test("the chat works the day's targets out itself and reads none from the browser", async () => {
  const chat = await Deno.readTextFile(new URL("../chat/index.ts", import.meta.url));
  for (const gone of ["engine_target_pace", "engine_screen_targets", "cleanScreenTargets"]) assert(!chat.includes(gone), `the chat still names ${gone}`);
  assert(chat.includes("machineTargets(supa, day, pickedModality, pickedUnits)"));
  const page = await Deno.readTextFile(new URL("../../../src/pages/EngineTrainingDayReviewPage.tsx", import.meta.url));
  for (const gone of ["engine_target_pace", "engine_screen_targets"]) assert(!page.includes(gone), `the Coach page still sends ${gone}`);
});

Deno.test("no instruction lets the Coach work a target out, give an average or assume a machine", () => {
  const all = SCREEN_TARGETS_RULES + ENGINE_SECTION_RULES;
  for (const gone of ["best read", "AVERAGE TARGET", "scaled DOWN", "say which machine you're assuming", "use the machine they chose last"]) assert(!all.includes(gone), `"${gone}" is still an instruction`);
  assert(SCREEN_TARGETS_RULES.includes("Never work a target out yourself"));
  assert(SCREEN_TARGETS_RULES.includes("NO MACHINE IS PICKED"));
  assert(SCREEN_TARGETS_RULES.includes("COULD NOT BE READ"));
  assert(ENGINE_SECTION_RULES.includes("never work one out, estimate one or give a range"));
  assert(ENGINE_SECTION_RULES.includes("ask which machine; never pick one for them"));
});

Deno.test("a cached answer belongs to one screen: different lines, different key", () => {
  assertEquals(screenTargetsKey(LINES), screenTargetsKey([...LINES]));
  assert(screenTargetsKey(LINES) !== screenTargetsKey([...LINES.slice(0, 3), "R3 30s: ~9 cal"]));
});

const session = (o: Any) => ({ date: "2026-11-01", day_type: "interval", modality: "echo_bike", units: "cal", actual_pace: 18, total_output: 180, performance_ratio: 1, ...o });

Deno.test("work time is read from the field the day page saves", () => {
  assertEquals(workSeconds(session({ workout_data: { total_work_time: 600 } })), 600);
  assertEquals(workSeconds(session({ workout_data: { total_work_seconds: 300 } })), 300);
  assertEquals(workSeconds(session({ workout_data: {} })), null);
  // A session saved with no pace has none: it is not worked out from output and time.
  assertEquals(calculatePace(session({ actual_pace: null, total_output: 200, workout_data: { total_work_time: 600 } })), null);
});

Deno.test("heart-rate Load: a session with no time trial on its machine and unit, or no work time, has none", () => {
  const s = session({ average_heart_rate: 150, workout_data: { total_work_time: 600 } });
  // No trial: before, its intensity was taken as 1.
  assertEquals(heartRate([s], [], "echo_bike")[0].training_load, null);
  assertEquals(heartRate([s], [{ modality: "echo_bike", units: "watts", date: "2026-10-01", calculated_rpm: 18 }], "echo_bike")[0].training_load, null);
  // No work time: before, its length was taken as one minute.
  const trials = [{ modality: "echo_bike", units: "cal", date: "2026-10-01", calculated_rpm: 18 }];
  assertEquals(heartRate([session({ average_heart_rate: 150, workout_data: {} })], trials, "echo_bike")[0].training_load, null);
  // Efficiency needs neither and is still given.
  assert(heartRate([s], [], "echo_bike")[0].efficiency != null);
});

Deno.test("heart-rate Load grows with the session's length (it ignored duration)", () => {
  const trials = [{ modality: "echo_bike", units: "cal", date: "2026-10-01", calculated_rpm: 18 }];
  const load = (seconds: number) => heartRate([session({ average_heart_rate: 150, workout_data: { total_work_time: seconds } })], trials, "echo_bike")[0].training_load!;
  assertEquals(Math.round(load(600)), Math.round(150 * Math.sqrt(10)));
  assertEquals(Math.round(load(2400)), Math.round(150 * Math.sqrt(40)));
  assert(load(2400) > load(600));
});

Deno.test("a pace is only ever compared with a time trial in the same unit", () => {
  const trials = [
    { modality: "echo_bike", units: "cal", date: "2026-08-06", calculated_rpm: 20 },
    { modality: "echo_bike", units: "watts", date: "2026-10-25", calculated_rpm: 300 }, // the latest, in another unit
  ];
  const sessions = [
    session({ day_type: "anaerobic", actual_pace: 30 }),
    session({ day_type: "max_aerobic_power", actual_pace: 22 }),
    session({ day_type: "anaerobic", units: "watts", actual_pace: 450 }),
  ];
  assertEquals(machineUnit(sessions, trials, "echo_bike"), "cal");
  const p = energySystemPaces(sessions, trials, "echo_bike");
  assertEquals(p.units, "cal");
  assertEquals(p.glycolytic, 30 / 20); // not 30 ÷ 300, and the 450-watt session is left out
  assertEquals(p.aerobic, 22 / 20);
  assertEquals(p.peak, 30);
  // Load: each session against the trial in its own unit.
  const hr = heartRate([session({ average_heart_rate: 150, actual_pace: 20, workout_data: { total_work_time: 60 } })], trials, "echo_bike")[0];
  assertEquals(Math.round(hr.training_load!), 150); // (20 ÷ 20)³ × 150 × √1
});

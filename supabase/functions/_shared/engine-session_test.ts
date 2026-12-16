import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { dayRows } from "./engine-day-rows.ts";
import { readSessionInput, scoreSession, sessionShape, workMinutes, workSeconds } from "./engine-session.ts";

const day = (day_type: string, block: Record<string, unknown>, more: Partial<CatalogEngineDay> = {}): CatalogEngineDay =>
  ({ day_number: 1, day_type, phase: 1, month: 1, block_count: 1, set_rest_seconds: null, block_1_params: block, block_2_params: null, block_3_params: null, block_4_params: null, ...more });

const INTERVAL = day("interval", { rounds: 10, workDuration: 120, restDuration: 60, paceRange: [0.9, 1.0], workProgression: "consistent" });
const TRIAL = day("time_trial", { rounds: 1, workDuration: 600, restDuration: 0, paceRange: "max_effort", workProgression: "single" });
const ANAEROBIC = day("anaerobic", { rounds: 6, workDuration: 30, restDuration: 150, paceRange: "max_effort", workProgression: "consistent" });

Deno.test("work time: rests left out, lengthening rounds summed, continuous days whole", () => {
  assertEquals(workSeconds(INTERVAL), 1200);
  assertEquals(workSeconds(day("devour", { rounds: 5, workDuration: 60, restDuration: 60, workProgression: "increasing", workDurationIncrement: 60 })), 60 + 120 + 180 + 240 + 300);
  assertEquals(workSeconds(day("polarized", { rounds: 1, workDuration: 1440, workProgression: "continuous_with_bursts" })), 1440);
  assertEquals(workMinutes(day("x", { rounds: 1, workDuration: 750 })), 13);
});

Deno.test("pace is output per work minute; watts are already a pace", () => {
  assertEquals(scoreSession(INTERVAL, "echo_bike", "cal", 300, null, null, 0).pace, 15);
  assertEquals(scoreSession(INTERVAL, "echo_bike", "watts", 250, null, null, 0).pace, 250);
  assertEquals(scoreSession(INTERVAL, "c2_row_erg", "meters", 5100, null, null, 0).pace_text, "255.0 meters/min · 1:58/500m");
});

Deno.test("the score is pace ÷ the day's target; a day with no target has no score", () => {
  const scored = scoreSession(INTERVAL, "echo_bike", "cal", 300, 14.5, 17.3, 0);
  assertEquals(scored.target_pace, 14.5);
  assertEquals(scored.performance_ratio, 15 / 14.5);
  assertEquals(scored.target_output, 290);
  assertEquals(scored.question, null);
  const none = scoreSession(ANAEROBIC, "echo_bike", "cal", 90, null, 17.3, 0);
  assertEquals([none.target_pace, none.performance_ratio, none.target_output], [null, null, null]);
  // a time trial is never scored against a target, whatever is passed
  assertEquals(scoreSession(TRIAL, "echo_bike", "cal", 173, 12, 17.3, 0).performance_ratio, null);
});

Deno.test("a number far from the target is questioned; a normal one is not", () => {
  assertEquals(scoreSession(INTERVAL, "c2_row_erg", "meters", 4732, 242.3, 255, 0).question, null);
  assertEquals(scoreSession(INTERVAL, "c2_row_erg", "meters", 2423, 242.3, 255, 0).question, null); // exactly half
  assertMatch(scoreSession(INTERVAL, "c2_row_erg", "meters", 122, 242.3, 255, 0).question ?? "", /^That is 3% of your target\. Check the number/);
  assertMatch(scoreSession(INTERVAL, "c2_row_erg", "meters", 48460, 242.3, 255, 0).question ?? "", /^That is 1000% of your target/);
});

Deno.test("a day with no target is held against the time-trial pace, with room for short bursts", () => {
  assertEquals(scoreSession(ANAEROBIC, "c2_row_erg", "meters", 2100, null, 255, 0).question, null); // 700 m/min, under three times
  assertMatch(scoreSession(ANAEROBIC, "c2_row_erg", "meters", 9600, null, 255, 0).question ?? "", /^That is 1255% of your time-trial pace/);
  assertMatch(scoreSession(ANAEROBIC, "c2_row_erg", "meters", 25, null, 255, 0).question ?? "", /^That is 3% of your time-trial pace/);
  assertEquals(scoreSession(ANAEROBIC, "c2_row_erg", "meters", 25, null, null, 0).question, null); // no time trial on this machine
});

Deno.test("a time trial is spelled out before it becomes the baseline", () => {
  assertEquals(
    scoreSession(TRIAL, "c2_row_erg", "meters", 2550, null, null, 0).question,
    "2550 meters in 10:00: 255.0 meters/min · 1:58/500m. Every later target is set from this. Save it as your baseline?",
  );
});

Deno.test("the saved shape of the day comes from its rows", () => {
  assertEquals(sessionShape(dayRows(INTERVAL, null), null), { intervals_completed: 10, total_intervals: 10, total_work_time: 1200, total_rest_time: 540, avg_work_rest_ratio: 1200 / 540 });
});

Deno.test("what the member typed: output required, heart rate in range, effort only when chosen", () => {
  assertEquals(readSessionInput({ total_output: 0 }, "meters"), { problem: "Enter your meters for this session.", field: "output" });
  assertEquals(readSessionInput({ total_output: 300, average_heart_rate: 20 }, "cal"), { problem: "Heart rate must be between 30 and 230.", field: "average_heart_rate" });
  assertEquals(readSessionInput({ total_output: 300, peak_heart_rate: 231 }, "cal"), { problem: "Heart rate must be between 30 and 230.", field: "peak_heart_rate" });
  const untouched = readSessionInput({ total_output: 300 }, "cal");
  assert("input" in untouched && untouched.input.perceived_exertion === null && untouched.input.interval_scores === null);
  const chosen = readSessionInput({ total_output: 300, perceived_exertion: 7, interval_scores: [30, null, 31] }, "cal");
  assert("input" in chosen && chosen.input.perceived_exertion === 7);
  assert("input" in chosen && JSON.stringify(chosen.input.interval_scores) === "[30,null,31]");
  assert("problem" in readSessionInput({ total_output: 300, perceived_exertion: 11 }, "cal"));
});

Deno.test("the save function scores from the day's own targets and marks the session as server-scored", async () => {
  const fn = await Deno.readTextFile(new URL("../engine-session-save/index.ts", import.meta.url));
  assert(fn.includes("machine.averageTarget"));
  assert(fn.includes("scored_from: SCORED_FROM_ROWS"));
  assert(fn.includes("perceived_exertion: input.perceived_exertion"));
  // the browser's figures are not taken: no target, pace or score is read from the request
  for (const taken of ["body.target_pace", "body.actual_pace", "body.performance_ratio", "body.calculated_rpm"]) assert(!fn.includes(taken), taken);
});

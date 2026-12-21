/**
 * Miles and kilometres are written to three decimals, and a runner is given
 * the pace per mile or per km, worked out once on the server (owner,
 * 2026-12-21). The case is a real one: a 0.13 miles/min time trial and a
 * 3:00 part at 0.136 miles/min were shown as "0.1 miles/min" and "~0 miles".
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/engine-miles_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { baselineLine, fineNumber, goalDisplay, paceDisplay, partGoals, runPace, unitNumber } from "./engine-day-rows.ts";
import { partsSummary } from "./engine-session.ts";
import { savedTargetsText } from "./engine-saved-targets.ts";

Deno.test("a part's target in miles is never a whole number: three decimals, and the pace per mile first", () => {
  // 0.136179 miles/min for 3:00 = 0.409 miles (the row keeps three decimals).
  assertEquals(goalDisplay(0.409, 180, "miles", "assault_runner_run"), {
    text: "7:20 per mile · ~0.409 miles (0.136 miles/min)",
    main: "7:20 per mile",
    sub: "~0.409 miles · 0.136 miles/min",
  });
  // Given the target per minute as worked out, the pace is read from it, not from the rounded amount.
  assertEquals(goalDisplay(0.409, 180, "miles", "assault_runner_run", 0.136179).text, "7:21 per mile · ~0.409 miles (0.136 miles/min)");
  // Not a running machine: no pace per mile, the distance leads.
  assertEquals(goalDisplay(0.75, 180, "miles", "echo_bike"), { text: "~0.75 miles (0.25 miles/min)", main: "~0.75 miles", sub: "0.25 miles/min" });
  assertEquals(goalDisplay(0.6, 180, "kilometers", "motorized_treadmill").main, "5:00 per km");
  // The other units are as they were.
  assertEquals(goalDisplay(48, 180, "cal", "assault_bike").text, "~48 cal (16 cal/min)");
});

Deno.test("the pace a runner reads is worked out once from the per-minute figure", () => {
  assertEquals(runPace(0.13, "miles", "assault_runner_run"), "7:42 per mile");
  assertEquals(runPace(0.136179, "miles", "road_run"), "7:21 per mile");
  assertEquals(runPace(0.2, "kilometers", "outdoor_run"), "5:00 per km");
  assertEquals(runPace(0.13, "miles", "echo_bike"), null);
  assertEquals(runPace(250, "meters", "road_run"), null);
  assertEquals(runPace(0, "miles", "road_run"), null);
});

Deno.test("the time trial and a held pace in miles: three decimals with the pace per mile", () => {
  assertEquals(baselineLine({ total_output: 1.3, calculated_rpm: 0.13, units: "miles" }, "assault_runner_run"), {
    total: "1.3 miles", pace: "0.13 miles/min", extra: "7:42 per mile", figures: "1.3 miles · 0.13 miles/min · 7:42 per mile",
  });
  assertEquals(paceDisplay(0.136667, "miles", "assault_runner_run"), "0.137 miles/min · 7:19 per mile");
  assertEquals(paceDisplay(16.316, "cal", "assault_runner_run"), "16.3 cal/min");
});

Deno.test("the timer's goal, a typed total and the Coach's figures keep three decimals in miles", () => {
  const rows = [{ blockIdx: 0, pace: "", rows: [{ key: "w", kind: "work", label: "WORK", durationSeconds: 180, goal: 0.409, text: "", goal_text: null, goal_main: null, goal_sub: null }] }] as never;
  assertEquals(partGoals([{ type: "work", block_index: 0, duration_seconds: 180 }], rows, "miles"), ["Goal: ~0.409 miles"]);
  assertEquals(partsSummary([0.41, 0.405, 0.42], "miles").total, 1.235);
  assertEquals(partsSummary([48.26, 50], "cal").total, 98.3);
  assertEquals([unitNumber(0.13, "miles"), unitNumber(0.0939, "kilometers"), unitNumber(16.316, "cal"), fineNumber(1.3)], ["0.13", "0.094", "16.3", "1.3"]);
  assertEquals(savedTargetsText({ blocks: [[{ label: "Work", target_pace: 0.136 }, { label: "Work", target_pace: 0.142 }]] }, "miles"), "Work 1 × 0.136, Work 1 × 0.142");
});

/**
 * Miles and kilometres are written to three decimals, and a runner is given
 * the pace per mile or per km, worked out once on the server (owner,
 * 2026-12-21). The case is a real one: a 0.13 miles/min time trial and a
 * 3:00 part at 0.136 miles/min were shown as "0.1 miles/min" and "~0 miles".
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/engine-miles_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { baselineLine, calPerHour, fineNumber, goalDisplay, paceDisplay, partGoals, runPace, runSpeed, unitNumber } from "./engine-day-rows.ts";
import { partsSummary } from "./engine-session.ts";
import { savedTargetsText } from "./engine-saved-targets.ts";

Deno.test("a part's target in miles is never a whole number: three decimals, and the pace per mile first", () => {
  // 0.136179 miles/min for 3:00 = 0.409 miles (the row keeps three decimals).
  // A treadmill also shows the speed the belt reads (2026-12-23).
  assertEquals(goalDisplay(0.409, 180, "miles", "assault_runner_run"), {
    text: "7:20 per mile · 8.2 mph · ~0.409 miles (0.136 miles/min)",
    main: "7:20 per mile",
    sub: "8.2 mph · ~0.409 miles",
  });
  // A run outdoors has no belt: the pace only, as before.
  assertEquals(goalDisplay(0.409, 180, "miles", "road_run"), {
    text: "7:20 per mile · ~0.409 miles (0.136 miles/min)",
    main: "7:20 per mile",
    sub: "~0.409 miles · 0.136 miles/min",
  });
  // Given the target per minute as worked out, the pace is read from it, not from the rounded amount.
  assertEquals(goalDisplay(0.409, 180, "miles", "road_run", 0.136179).text, "7:21 per mile · ~0.409 miles (0.136 miles/min)");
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
  // A run logged in metres reads per km (2026-12-23); a rower in metres has its split, not this.
  assertEquals(runPace(250, "meters", "road_run"), "4:00 per km");
  assertEquals(runPace(250, "meters", "c2_row_erg"), null);
  assertEquals(runPace(250, "cal", "road_run"), null);
  assertEquals(runPace(0, "miles", "road_run"), null);
});

Deno.test("a treadmill's speed is given in the unit its belt shows, and only on a treadmill", () => {
  assertEquals(runSpeed(0.136179, "miles", "motorized_treadmill"), "8.2 mph");
  assertEquals(runSpeed(0.2, "kilometers", "motorized_treadmill"), "12.0 km/h");
  assertEquals(runSpeed(250, "meters", "assault_runner"), "15.0 km/h");
  assertEquals(runSpeed(0.136179, "miles", "road_run"), null);
  assertEquals(runSpeed(20, "cal", "motorized_treadmill"), null);
  assertEquals(runSpeed(0, "miles", "motorized_treadmill"), null);
  // On the row: the pace leads, the speed follows it.
  assertEquals(goalDisplay(0.6, 180, "kilometers", "motorized_treadmill"), {
    text: "5:00 per km · 12.0 km/h · ~0.6 kilometers (0.2 kilometers/min)", main: "5:00 per km", sub: "12.0 km/h · ~0.6 kilometers",
  });
  assertEquals(goalDisplay(750, 180, "meters", "motorized_treadmill"), {
    text: "4:00 per km · 15.0 km/h · ~750 meters (250 meters/min)", main: "4:00 per km", sub: "15.0 km/h · ~750 m",
  });
});

Deno.test("a Concept2 machine in calories is given the calories per hour its monitor shows", () => {
  assertEquals(calPerHour(20, "c2_bike_erg"), "1200 cal/hr");
  assertEquals(calPerHour(16.316, "c2_row_erg"), "979 cal/hr");
  assertEquals(calPerHour(20, "assault_bike"), null);
  assertEquals(calPerHour(0, "c2_ski_erg"), null);
  assertEquals(goalDisplay(40, 120, "cal", "c2_bike_erg"), { text: "~40 cal (20 cal/min · 1200 cal/hr)", main: "~40 cal", sub: "20 cal/min · 1200 cal/hr" });
  assertEquals(paceDisplay(16.316, "cal", "c2_row_erg"), "16.3 cal/min · 979 cal/hr");
  assertEquals(baselineLine({ total_output: 200, calculated_rpm: 20, units: "cal" }, "c2_ski_erg")?.extra, "1200 cal/hr");
  // The Echo Bike keeps its RPM.
  assertEquals(goalDisplay(40, 120, "cal", "echo_bike").sub, "20 cal/min · ≈72 RPM");
});

Deno.test("the time trial and a held pace in miles: three decimals with the pace per mile", () => {
  assertEquals(baselineLine({ total_output: 1.3, calculated_rpm: 0.13, units: "miles" }, "assault_runner_run"), {
    total: "1.3 miles", pace: "0.13 miles/min", extra: "7:42 per mile · 7.8 mph", figures: "1.3 miles · 0.13 miles/min · 7:42 per mile · 7.8 mph",
  });
  assertEquals(paceDisplay(0.136667, "miles", "assault_runner_run"), "0.137 miles/min · 7:19 per mile · 8.2 mph");
  assertEquals(paceDisplay(0.136667, "miles", "trail_run"), "0.137 miles/min · 7:19 per mile");
  // A time trial run in metres: the pace per km beside it.
  assertEquals(baselineLine({ total_output: 2500, calculated_rpm: 250, units: "meters" }, "track_run")?.figures, "2500 meters · 250.0 meters/min · 4:00 per km");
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

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { formatEngineSession } from "./training-history.ts";

Deno.test("a logged Engine line gives the target pace to one decimal, like the actual pace", () => {
  const line = formatEngineSession({
    id: "s1",
    date: "2026-11-21",
    day_type: "endurance",
    modality: "c2_bike_erg",
    units: "meters",
    target_pace: "505.904761904762",
    actual_pace: "516.285714285714",
    total_output: "10842",
    performance_ratio: "1.0205",
    average_heart_rate: 119,
    peak_heart_rate: 129,
    perceived_exertion: 7,
    workout_data: null,
  });
  assertEquals(line.includes("@516.3 meters/min, target 505.9, 102% of target"), true, line);
});

// deno test supabase/functions/_shared/engine-analytics_test.ts --no-check
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  calculatePace, comparisons, energySystemPaces, formatWorkRestRatio,
  heartRate, overview, personalRecords, workRest, type AnalyticsSession, type AnalyticsTrial,
} from "./engine-analytics.ts";

const S = (p: Partial<AnalyticsSession>): AnalyticsSession => ({
  date: "2026-10-01", day_type: "endurance", modality: "echo_bike", units: "cal", actual_pace: null, total_output: null,
  performance_ratio: null, perceived_exertion: null, average_heart_rate: null, peak_heart_rate: null, workout_data: null, ...p,
});
const trials: AnalyticsTrial[] = [
  { modality: "echo_bike", units: "cal", date: "2026-09-01", calculated_rpm: 14 },
  { modality: "echo_bike", units: "cal", date: "2026-10-01", calculated_rpm: 15 },
];
const sessions: AnalyticsSession[] = [
  S({ date: "2026-10-02", day_type: "anaerobic", actual_pace: 21, total_output: 63, performance_ratio: 1.4 }),
  S({ date: "2026-10-04", day_type: "max_aerobic_power", actual_pace: 14.2, total_output: 227, performance_ratio: 0.99, perceived_exertion: 8, average_heart_rate: 170, peak_heart_rate: 182, workout_data: { total_work_seconds: 960, avg_work_rest_ratio: 1.0 } }),
  S({ date: "2026-10-06", day_type: "max_aerobic_power", actual_pace: 14.8, total_output: 237, performance_ratio: 1.03, perceived_exertion: 7, average_heart_rate: 168, peak_heart_rate: 180, workout_data: { total_work_seconds: 960, avg_work_rest_ratio: 1.0 } }),
  S({ date: "2026-10-08", day_type: "endurance", actual_pace: 10.8, total_output: 324, performance_ratio: 1.03, workout_data: { total_work_seconds: 1800 } }),
  S({ date: "2026-10-01", day_type: "time_trial", actual_pace: 15, total_output: 150 }),
];

Deno.test("helpers: a session's pace is the pace saved with it, never worked out afterwards; work:rest buckets", () => {
  assertEquals(calculatePace(S({ actual_pace: null, total_output: 120, workout_data: { total_work_seconds: 600 } })), null);
  assertEquals(calculatePace(S({ actual_pace: 12 })), 12);
  assertEquals(formatWorkRestRatio(1.0), "1:1");
  assertEquals(formatWorkRestRatio(0.33), "1:3");
  assertEquals(formatWorkRestRatio(3), "3:1");
});

Deno.test("overview: time trials excluded from workouts; averages over sessions that have the field", () => {
  const o = overview(sessions, trials);
  assertEquals(o.workouts, 4);
  assertEquals(o.sessions, 5);
  assertEquals(o.time_trials, 2);
  assertEquals(Number(o.avg_performance!.toFixed(4)), Number(((1.4 + 0.99 + 1.03 + 1.03) / 4).toFixed(4)));
  assertEquals(o.avg_rpe, 7.5);
  assertEquals(o.rpe_count, 2);
  assertEquals(o.by_day_type.map((x) => `${x.day_type}:${x.count}`), ["anaerobic:1", "endurance:1", "max_aerobic_power:2"]);
});

Deno.test("energy system paces: ratios against the LATEST trial and between systems (page formula)", () => {
  const e = energySystemPaces(sessions, trials, "echo_bike");
  assertEquals(e.glycolytic, 21 / 15);
  assertEquals(e.aerobic, 14.5 / 15);
  assertEquals(e.systems, 21 / 14.5);
  assertEquals(e.peak, 21);
  assertEquals(e.units, "cal");
});

Deno.test("personal records: best PACE per day type in the machine's unit, sorted by pace", () => {
  const r = personalRecords(sessions, "echo_bike");
  assertEquals(r.map((x) => x.day_type), ["anaerobic", "max_aerobic_power", "endurance"]);
  assertEquals(r[1].pace, 14.8);
  assertEquals(r[1].output, 237);
  assertEquals(r[1].date, "2026-10-06");
  // A longer session with more output but a slower pace is not the record.
  const more = [...sessions, S({ date: "2026-10-09", day_type: "max_aerobic_power", actual_pace: 13, total_output: 400 })];
  assertEquals(personalRecords(more, "echo_bike")[1].pace, 14.8);
  // A faster pace in another unit is left out (cal is this machine's main unit).
  const other = [...sessions, S({ date: "2026-10-10", day_type: "max_aerobic_power", units: "watts", actual_pace: 250, total_output: 250 })];
  assertEquals(personalRecords(other, "echo_bike")[1].pace, 14.8);
});

Deno.test("work:rest and heart rate per modality", () => {
  const wr = workRest(sessions, "echo_bike");
  assertEquals(wr, [{ ratio: "1:1", count: 2, avg_pace: 14.5, units: "cal" }]);
  const hr = heartRate(sessions, trials, "echo_bike");
  assertEquals(hr.length, 1);
  assertEquals(hr[0].avg_hr, 169);
  assertEquals(hr[0].max_peak_hr, 182);
});

Deno.test("one unit per machine: comparisons, work:rest and HR leave out another unit's sessions", () => {
  const watts = S({ date: "2026-10-11", day_type: "max_aerobic_power", units: "watts", actual_pace: 250, total_output: 250, average_heart_rate: 150, workout_data: { total_work_seconds: 960, avg_work_rest_ratio: 1.0 } });
  const mixed = [...sessions, watts];
  const mapComp = comparisons(mixed, "echo_bike").find((c) => c.day_type === "max_aerobic_power")!;
  assertEquals(mapComp.count, 2);
  assertEquals(mapComp.avg_pace, 14.5);
  assertEquals(workRest(mixed, "echo_bike"), [{ ratio: "1:1", count: 2, avg_pace: 14.5, units: "cal" }]);
  assertEquals(heartRate(mixed, trials, "echo_bike")[0].avg_hr, 169);
});

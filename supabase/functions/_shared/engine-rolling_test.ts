import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { rollingCutoff, rollingRatio, SCORED_FROM_ROWS } from "./engine-rolling.ts";

const s = (day_type: string, target: number | null, actual: number, at: string, extra: Record<string, unknown> = {}) =>
  ({ day_type, modality: "echo_bike", completed: true, target_pace: target, actual_pace: actual, created_at: at, ...extra });

Deno.test("the rolling average is the mean of pace ÷ target over the last five scored sessions", () => {
  const rows = [1, 2, 3, 4, 5, 6].map((d) => s("interval", 10, 10 + d, `2026-11-0${d}T10:00:00Z`));
  // the oldest (11 ÷ 10) is outside the window of five
  assertEquals(rollingRatio(rows, "interval", "echo_bike", null), (1.2 + 1.3 + 1.4 + 1.5 + 1.6) / 5);
  assertEquals(rollingRatio(rows, "interval", "c2_row_erg", null), null);
  assertEquals(rollingRatio(rows, "endurance", "echo_bike", null), null);
});

Deno.test("a session with no target has no score and is not counted", () => {
  // The fault this replaces: a no-target day recorded pace ÷ time-trial pace (about 0.7), which then cut the next target.
  const rows = [s("endurance", null, 12, "2026-11-01T10:00:00Z"), s("endurance", 0, 12, "2026-11-02T10:00:00Z"), s("endurance", 12, 12.6, "2026-11-03T10:00:00Z")];
  assertEquals(rollingRatio(rows, "endurance", "echo_bike", null), 12.6 / 12);
  assertEquals(rollingRatio(rows.slice(0, 2), "endurance", "echo_bike", null), null);
});

Deno.test("Polarized does not adjust: it moves only with the time trial", () => {
  const rows = [s("polarized", 12.1, 13, "2026-12-01T10:00:00Z", { workout_data: { scored_from: SCORED_FROM_ROWS } })];
  assertEquals(rollingRatio(rows, "polarized", "echo_bike", null), null);
});

Deno.test("Flux counts only sessions the server scored", () => {
  // The browser scored Flux against the fast minutes only, so its old scores read 12-15% low.
  const old = s("flux", 14.7, 12.5, "2026-11-01T10:00:00Z", { workout_data: { total_intervals: 8 } });
  const scored = s("flux", 12.5, 12.5, "2026-12-20T10:00:00Z", { workout_data: { scored_from: SCORED_FROM_ROWS } });
  assertEquals(rollingRatio([old], "flux", "echo_bike", null), null);
  assertEquals(rollingRatio([old, scored], "flux", "echo_bike", null), 1);
});

Deno.test("sessions from before a restart or a reset are not counted", () => {
  const rows = [s("interval", 10, 12, "2026-11-01T10:00:00Z"), s("interval", 10, 10.5, "2026-11-20T10:00:00Z")];
  assertEquals(rollingCutoff(null), null);
  assertEquals(rollingCutoff({ engine_restarts: { main_5day: "2026-11-10T00:00:00Z", main_3day: "2026-10-01T00:00:00Z" }, engine_reset_at: null }), "2026-11-10T00:00:00Z");
  assertEquals(rollingCutoff({ engine_restarts: { main_5day: "2026-11-10T00:00:00Z" }, engine_reset_at: "2026-11-21T00:00:00Z" }), "2026-11-21T00:00:00Z");
  assertEquals(rollingRatio(rows, "interval", "echo_bike", "2026-11-10T00:00:00Z"), 1.05);
  assertEquals(rollingRatio(rows, "interval", "echo_bike", "2026-11-21T00:00:00Z"), null);
});

Deno.test("the day's targets and the Coach both take the rolling average from here, and nothing reads the stored copy", async () => {
  const load = await Deno.readTextFile(new URL("./engine-day-load.ts", import.meta.url));
  const section = await Deno.readTextFile(new URL("./engine-section.ts", import.meta.url));
  for (const src of [load, section]) {
    assert(src.includes("rollingRatio("));
    assert(!src.includes("rolling_avg_ratio"));
    assert(!src.includes("engine_user_performance_metrics"));
  }
});

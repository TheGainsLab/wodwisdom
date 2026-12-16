// deno test supabase/functions/_shared/engine-day-load_test.ts --no-check --allow-read --allow-env
//
// An Engine day and its targets are read once, for the day page
// (engine-day-targets) and for the Coach (chat). Founder, 2026-12-16.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert";
import { machineTargets, openEngineDay } from "./engine-day-load.ts";
// deno-lint-ignore no-explicit-any
type Any = any;

/** A stand-in database: rows per table, filtered by the equality the reader asks for. */
function db(tables: Record<string, Any[]>, failing: string[] = []) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const q: Any = new Proxy({}, {
        get(_t, prop: string) {
          const done = (one: boolean) => failing.includes(table)
            ? Promise.resolve({ data: null, error: { message: "down" } })
            : Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
          if (prop === "then") return (ok: Any, bad: Any) => done(false).then(ok, bad);
          if (prop === "maybeSingle" || prop === "single") return () => done(true);
          if (prop === "eq") return (col: string, v: Any) => { rows = rows.filter((r) => (r[col] ?? "") === (v ?? "")); return q; };
          if (prop === "is") return (col: string, v: Any) => { rows = rows.filter((r) => (r[col] ?? null) === v); return q; };
          if (prop === "in") return (col: string, vs: Any[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q; };
          if (prop === "lt") return (col: string, v: Any) => { rows = rows.filter((r) => r[col] < v); return q; };
          if (prop === "not") return (col: string) => { rows = rows.filter((r) => r[col] != null); return q; };
          return () => q; // select, order, limit, gt, gte: not needed to tell these rows apart
        },
      });
      return q;
    },
  } as Any;
}

const DAY = { id: "w1", program_type: "main_5day", day_number: 4, day_type: "interval", phase: 1, month: 1, block_count: 1, set_rest_seconds: null, block_1_params: { rounds: 2, workDuration: 120, restDuration: 60, paceRange: [0.85, 0.95] }, block_2_params: null, block_3_params: null, block_4_params: null };
const TABLES = {
  athlete_profiles: [{ user_id: "u", engine_program_version: "main_3day", engine_current_day: 7, engine_targets_v2: false }],
  engine_program_mapping: [{ engine_program_id: "main_3day", program_sequence_order: 7, engine_workout_day_number: 4 }],
  engine_workouts: [DAY],
  engine_time_trials: [
    { id: "t1", user_id: "u", modality: "assault_bike", units: "cal", calculated_rpm: 20, is_current: true, date: "2026-12-01" },
    { id: "t2", user_id: "u", modality: "c2_row_erg", units: "meters", calculated_rpm: 250, is_current: true, date: "2026-11-20" },
  ],
  // One scored Interval session on the bike, 10% over its target: the rolling average there is 1.1.
  engine_workout_sessions: [{ user_id: "u", completed: true, day_type: "interval", modality: "assault_bike", units: "cal", target_pace: 18, actual_pace: 19.8, created_at: "2026-12-05T10:00:00Z", workout_data: null }],
};

Deno.test("the day the member is on is opened from their own position, with their time trials", async () => {
  const day = await openEngineDay(db(TABLES), "u", {});
  assert(!("error" in day));
  assertEquals([day.workout.id, day.position, day.version, day.flag], ["w1", 7, "main_3day", false]);
  assertEquals(day.trials.map((t) => t.id), ["t1", "t2"]);
});

Deno.test("a machine's answer carries the rows the page draws and the same rows as text for the Coach", async () => {
  const day = await openEngineDay(db(TABLES), "u", { position: 7 });
  assert(!("error" in day));
  const bike = await machineTargets(db(TABLES), day, "assault_bike", "cal");
  // 20 cal/min x 0.90 x the 1.1 adjustment x 2 minutes
  assertEquals(bike.rows[0].rows.map((r) => r.goal), [39.6, null, 39.6]);
  assertEquals(bike.lines, ["R1 2min: ~40 cal (20 cal/min)", "REST 1min", "R2 2min: ~40 cal (20 cal/min)"]);
  assertEquals([bike.mode, bike.trial?.pace], ["legacy", 20]);
  assertEquals(bike.averageTarget, 20 * 0.9 * 1.1);
  // Another machine: its own trial, no scored session there, its own wording.
  const row = await machineTargets(db(TABLES), day, "c2_row_erg", "meters");
  assertEquals(row.lines[0], "R1 2min: 2:13/500m · ~450 meters (225 meters/min)");
});

Deno.test("a machine with no time trial has rows and no target", async () => {
  const day = await openEngineDay(db(TABLES), "u", { position: 7 });
  assert(!("error" in day));
  const ski = await machineTargets(db(TABLES), day, "c2_ski_erg", "meters");
  assertEquals(ski.trial, null);
  assertEquals(ski.rows[0].rows.map((r) => [r.goal, r.text]), [[null, "85–95%"], [null, null], [null, "85–95%"]]);
});

Deno.test("no day at that position is said, not guessed; a failed read is an error", async () => {
  const none = await openEngineDay(db(TABLES), "u", { position: 99 });
  assertEquals(none, { error: "no workout for that day", position: 99 });
  await assertRejects(() => openEngineDay(db(TABLES, ["athlete_profiles"]), "u", {}));
  await assertRejects(() => openEngineDay(db(TABLES, ["engine_time_trials"]), "u", {}), Error, "time trials could not be read");
});

// The two consumers call the one loader, and the function sends every machine in one answer.
Deno.test("the day page's function and the chat both read the day through this loader", () => {
  const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
  const fn = read("../engine-day-targets/index.ts");
  assert(fn.includes("openEngineDay(supa, userId, body)") && fn.includes("machineTargets(supa, day, m.modality, m.units)"));
  assert(fn.includes("for (const t of day.trials)"), "the function no longer answers for every machine with a time trial");
  assert(!/\.from\(/.test(fn.replace('.from("profiles")', "")), "the function has a read of its own");
  const chat = read("../chat/index.ts");
  assert(chat.includes("openEngineDay(supa, user.id, { position: engineSeq })"));
});

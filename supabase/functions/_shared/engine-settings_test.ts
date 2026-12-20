// The member's Engine settings are saved by the server (stage 7a).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ENGINE_SETTINGS_WORDS as W, furthestCompleted, programOptions, saveEngineSetting } from "./engine-settings.ts";

type Row = Record<string, unknown>;
/** A database stand-in: records every write in order, answers reads from `tables`, fails a write on request. */
function db(tables: Record<string, Row[]>, failOn?: string) {
  const writes: string[] = [];
  const from = (table: string) => {
    let kind = "select"; let payload: unknown = null; let one = false; const filters: Array<[string, unknown]> = [];
    const q: Record<string, unknown> = {};
    const chain = () => q;
    Object.assign(q, {
      select: () => chain(), order: chain, limit: chain, maybeSingle: () => { one = true; return q; },
      eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
      in: chain, not: chain, gt: chain,
      upsert: (p: unknown) => { kind = "upsert"; payload = p; return q; },
      update: (p: unknown) => { kind = "update"; payload = p; return q; },
      delete: () => { kind = "delete"; return q; },
      then: (resolve: (v: unknown) => unknown) => {
        if (kind === "select") {
          const rows = (tables[table] ?? []).filter((r) => filters.every(([c, v]) => !(c in r) || r[c] === v));
          return Promise.resolve({ data: one ? rows[0] ?? null : rows, error: null }).then(resolve);
        }
        const label = `${kind} ${table}${payload ? " " + JSON.stringify(payload) : ""}`;
        if (failOn && label.startsWith(failOn)) return Promise.resolve({ data: null, error: { message: "boom" } }).then(resolve);
        writes.push(label);
        const hit = (tables[table] ?? []).filter((r) => filters.every(([c, v]) => !(c in r) || r[c] === v));
        return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(resolve);
      },
    });
    return q;
  };
  // deno-lint-ignore no-explicit-any
  return { supa: { from } as any, writes };
}
const profile = (over: Row = {}) => ({ athlete_profiles: [{ user_id: "u", engine_program_version: null, engine_current_day: null, engine_restarts: {}, ...over }] });
const PROGRAMS = [{ id: "main_3day", is_active: true }, { id: "main_4day", is_active: true }];
const mapping = (id: string, perWeek: number) => Array.from({ length: perWeek * 8 }, (_, i) => ({
  engine_program_id: id, program_sequence_order: i + 1, engine_workout_day_number: i + 1,
  week_number: Math.floor(i / perWeek) + 1, month: Math.floor(i / (perWeek * 4)) + 1,
}));
const NOW = () => "2026-12-18T12:00:00.000Z";

Deno.test("setup: the program, day 1 and the sequencer choice are one write", async () => {
  const d = db({ ...profile(), engine_programs: PROGRAMS });
  const r = await saveEngineSetting(d.supa, "u", { action: "choose_program", program_id: "main_4day", sequencing: true }, NOW);
  // No goal was sent with it: none saved, none failed.
  assertEquals(r.body, { ok: true, engine_program_version: "main_4day", engine_current_day: 1, goal_saved: null, goal_error: null });
  assertEquals(d.writes, ['upsert athlete_profiles {"user_id":"u","engine_program_version":"main_4day","engine_current_day":1,"engine_ai_sequencing":true}']);
});

const LISTED = [
  { id: "main_5day", name: "Year of the Engine", description: null, days_per_week: 5, total_days: 720, total_months: 36, sort_order: 1 },
  { id: "main_3day", name: "Year of the Engine (3-Day)", description: null, days_per_week: 3, total_days: 432, total_months: 36, sort_order: 2 },
  { id: "main_4day", name: "Year of the Engine (4-Day)", description: null, days_per_week: 4, total_days: 576, total_months: 36, sort_order: 3 },
  { id: "hyrox_3day", name: "Hyrox Race Prep (3-Day)", description: null, days_per_week: 3, total_days: 144, total_months: null, sort_order: 4 },
  // deno-lint-ignore no-explicit-any
] as any[];

Deno.test("the program list: which is the member's, which is recommended and sessions a month are the server's", () => {
  const fresh = programOptions(LISTED, null);
  assertEquals(fresh.programs.map((p) => [p.id, p.sessions_per_month, p.current, p.recommended]), [
    ["main_5day", 20, false, true], ["main_3day", 12, false, false], ["main_4day", 16, false, false],
    // No length in months stored: no figure, not one divided by a stand-in 36.
    ["hyrox_3day", null, false, false],
  ]);
  assertEquals(fresh.cadences, [{ days: 3, program_id: "main_3day", sessions_per_month: 12 }, { days: 4, program_id: "main_4day", sessions_per_month: 16 }, { days: 5, program_id: "main_5day", sessions_per_month: 20 }]);
  // A member on a program: theirs is marked, nothing is recommended.
  const on = programOptions(LISTED, "main_4day");
  assertEquals(on.programs.filter((p) => p.current).map((p) => p.id), ["main_4day"]);
  assertEquals(on.programs.some((p) => p.recommended), false);
  // A days-a-week choice whose program is not offered is not listed.
  assertEquals(programOptions(LISTED.filter((p) => p.id !== "main_4day"), null).cadences.map((c) => c.days), [3, 5]);
});

Deno.test("setup by days a week: the server picks the program", async () => {
  const d = db({ ...profile(), engine_programs: PROGRAMS });
  const r = await saveEngineSetting(d.supa, "u", { action: "choose_program", days_per_week: 4, sequencing: true }, NOW);
  assertEquals([r.body.ok, r.body.engine_program_version, r.body.engine_current_day], [true, "main_4day", 1]);
  assertEquals(d.writes, ['upsert athlete_profiles {"user_id":"u","engine_program_version":"main_4day","engine_current_day":1,"engine_ai_sequencing":true}']);
  // A number of days with no program behind it starts nothing.
  const none = db({ ...profile(), engine_programs: PROGRAMS });
  const bad = await saveEngineSetting(none.supa, "u", { action: "choose_program", days_per_week: 6, sequencing: true }, NOW);
  assertEquals([bad.body.ok, bad.body.error, none.writes], [false, W.noProgram, []]);
});

Deno.test("the setup screens decide nothing about programs", () => {
  const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
  const setup = read("../../../src/components/engine/EngineSetup.tsx");
  for (const gone of ["MAIN_BY_CADENCE", "main_3day", "|| 36", "Math.round", "saveEngineGoal", "loadPrograms"]) assert(!setup.includes(gone), gone);
  assert(setup.includes("startEngineByDays(chosen.days, goal)"));
  const list = read("../../../src/components/engine/ProgramSelection.tsx");
  for (const gone of ["prog.id === currentProgram", "sort_order === 1", "loadPrograms"]) assert(!list.includes(gone), gone);
  // The first day after setup is the one the server started the member on.
  assert(!read("../../../src/pages/EngineDashboardPage.tsx").includes("navigate('/engine/training/1')"));
});

Deno.test("setup is refused when a program is already on file: a member's place is never reset from there", async () => {
  const d = db({ ...profile({ engine_program_version: "main_3day", engine_current_day: 17 }), engine_programs: PROGRAMS });
  const r = await saveEngineSetting(d.supa, "u", { action: "choose_program", program_id: "main_4day" }, NOW);
  assertEquals([r.status, r.body.error, d.writes], [409, W.alreadyChosen, []]);
});

Deno.test("a program that is not offered is refused", async () => {
  const d = db({ ...profile(), engine_programs: PROGRAMS });
  const r = await saveEngineSetting(d.supa, "u", { action: "choose_program", program_id: "made_up" }, NOW);
  assertEquals([r.body.error, d.writes], [W.noProgram, []]);
});

Deno.test("switch: the landing day is worked out here, at the next week boundary, and stale sequencer days go first", async () => {
  // Month 2, week 2 of the 3-day program done (position 18 = week 6). Lands on the first day of week 7 of the 4-day program: position 25.
  const d = db({
    ...profile({ engine_program_version: "main_3day", engine_current_day: 19 }),
    engine_programs: PROGRAMS,
    engine_program_mapping: [...mapping("main_3day", 3), ...mapping("main_4day", 4)],
    engine_workout_sessions: [{ user_id: "u", completed: true, program_version: "main_3day", sequence_position: 18, created_at: "2026-12-01T00:00:00Z" }],
  });
  const r = await saveEngineSetting(d.supa, "u", { action: "switch_program", program_id: "main_4day" }, NOW);
  assertEquals(r.body, { ok: true, engine_program_version: "main_4day", engine_current_day: 25 });
  assertEquals(d.writes, [
    "delete engine_user_day_overrides",
    'update athlete_profiles {"engine_program_version":"main_4day","engine_current_day":25}',
  ]);
});

Deno.test("restart: calibration and sequencer days are cleared first, the stamp is the server's clock and comes last", async () => {
  const d = db(profile({ engine_program_version: "main_3day", engine_current_day: 9, engine_restarts: { other: "2026-01-01T00:00:00.000Z" } }));
  const r = await saveEngineSetting(d.supa, "u", { action: "restart_program", program_id: "main_3day" }, NOW);
  assertEquals(r.body, { ok: true, engine_program_version: "main_3day", engine_current_day: 1 });
  assertEquals(d.writes, [
    "delete engine_user_performance_metrics",
    'update engine_time_trials {"is_current":false}',
    "delete engine_user_day_overrides",
    'update athlete_profiles {"engine_restarts":{"other":"2026-01-01T00:00:00.000Z","main_3day":"2026-12-18T12:00:00.000Z"},"engine_current_day":1}',
  ]);
});

Deno.test("restart: a failure part way is an error, and the restart is not stamped", async () => {
  const d = db(profile({ engine_program_version: "main_3day" }), "update engine_time_trials");
  let threw = false;
  try { await saveEngineSetting(d.supa, "u", { action: "restart_program", program_id: "main_3day" }, NOW); } catch { threw = true; }
  assertEquals([threw, d.writes], [true, ["delete engine_user_performance_metrics"]]);
});

Deno.test("restart of a program the member is not on is refused", async () => {
  const d = db(profile({ engine_program_version: "main_3day" }));
  const r = await saveEngineSetting(d.supa, "u", { action: "restart_program", program_id: "main_4day" }, NOW);
  assertEquals([r.body.error, d.writes], [W.notCurrent, []]);
});

Deno.test("sequencer, machine units and effort: saved as sent, checked first", async () => {
  const d = db({ engine_workout_sessions: [{ id: "s1", user_id: "u" }, { id: "s2", user_id: "someone-else" }] });
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "sequencing", on: false })).body, { ok: true, engine_ai_sequencing: false });
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "sequencing", on: "yes" })).body.ok, false);
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "machine_units", modality: "c2_row_erg", primary_unit: "meters", secondary_unit: null })).body, { ok: true });
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "machine_units", modality: "", primary_unit: "meters" })).body.error, W.machine);
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "session_effort", session_id: "s1", perceived_exertion: 8 })).body, { ok: true, perceived_exertion: 8 });
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "session_effort", session_id: "s1", perceived_exertion: 11 })).body.error, W.effort);
  assertEquals((await saveEngineSetting(d.supa, "u", { action: "session_effort", session_id: "s2", perceived_exertion: 5 })).body.error, W.noSession);
  assertEquals(d.writes, [
    'upsert athlete_profiles {"user_id":"u","engine_ai_sequencing":false}',
    'upsert engine_user_modality_preferences {"user_id":"u","modality":"c2_row_erg","primary_unit":"meters","secondary_unit":null}',
    'update engine_workout_sessions {"perceived_exertion":8}',
    'update engine_workout_sessions {"perceived_exertion":5}',
  ]);
});

Deno.test("furthest completed: only this program, only after its last restart", () => {
  const sessions = [
    { program_version: "a", sequence_position: 9, created_at: "2026-01-01T00:00:00Z" },
    { program_version: "a", sequence_position: 3, created_at: "2026-06-01T00:00:00Z" },
    { program_version: "b", sequence_position: 40, created_at: "2026-06-01T00:00:00Z" },
  ];
  assertEquals([furthestCompleted(sessions, "a", null), furthestCompleted(sessions, "a", "2026-03-01T00:00:00Z"), furthestCompleted(sessions, "c", null)], [9, 3, 0]);
});

// Outside training is saved by the server (stage 7c).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ACTIVITY_WORDS as W, readActivity, readBenchmark, saveActivity } from "./activity-save.ts";

type Row = Record<string, unknown>;
function db(tables: Record<string, Row[]>, failOn?: string) {
  const writes: string[] = [];
  let n = 0;
  const from = (table: string) => {
    let kind = "select"; let payload: Row | null = null; const filters: Array<[string, unknown]> = [];
    const q: Record<string, unknown> = {};
    Object.assign(q, {
      select: () => q, single: () => q, order: () => q, limit: () => q,
      eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
      in: (c: string, v: unknown[]) => { filters.push([c, v]); return q; },
      insert: (p: Row) => { kind = "insert"; payload = p; return q; },
      update: (p: Row) => { kind = "update"; payload = p; return q; },
      delete: () => { kind = "delete"; return q; },
      then: (resolve: (v: unknown) => unknown) => {
        const rows = tables[table] ?? (tables[table] = []);
        const match = (r: Row) => filters.every(([c, v]) => Array.isArray(v) ? v.includes(r[c]) : r[c] === v);
        const label = `${kind} ${table}`;
        if (failOn === label) return Promise.resolve({ data: null, error: { message: "boom" } }).then(resolve);
        let data: unknown = null;
        if (kind === "select") data = rows.filter(match);
        if (kind === "insert") { const row = { id: `${table}-${++n}`, ...payload }; rows.push(row); data = row; writes.push(label); }
        if (kind === "update") { const hit = rows.filter(match); hit.forEach((r) => Object.assign(r, payload)); data = hit; writes.push(`${label} x${hit.length}`); }
        if (kind === "delete") { const hit = rows.filter(match); tables[table] = rows.filter((r) => !match(r)); data = hit; writes.push(`${label} x${hit.length}`); }
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    });
    return q;
  };
  // deno-lint-ignore no-explicit-any
  return { supa: { from } as any, writes, tables };
}
const card = (over: Row = {}) => ({ workout_type: "conditioning", activity_type: "run", duration_minutes: 30, rpe: 6, summary: "Easy run", is_benchmark: false, benchmark: null, ...over });
const save = (activity: Row, over: Row = {}) => ({ action: "save", date: "2026-12-18", raw_text: "ran", activity, ...over });

Deno.test("an activity is checked before anything is saved, in the member's words", () => {
  const problem = (activity: Row, over: Row = {}) => { const r = readActivity("u", save(activity, over)); return "problem" in r ? r.problem : null; };
  assertEquals(problem(card()), null);
  assertEquals(problem(card(), { date: "2026-02-30" }), W.date);
  assertEquals(problem(card({ workout_type: "yoga" })), W.type);
  assertEquals(problem(card({ duration_minutes: 30.5 })), W.duration);
  assertEquals(problem(card({ rpe: 11 })), W.rpe);
  assertEquals(problem(card({ avg_hr: 20 })), W.hr);
  assertEquals(problem(card({ weight_unit: "stone" })), W.weightUnit);
  assertEquals(problem(card({ duration_minutes: null, rpe: "" })), null);
});

Deno.test("only a screenshot in the member's own folder is kept", () => {
  const path = (p: unknown) => (readActivity("u", save(card(), { image_path: p })) as { row: Row }).row.image_path;
  assertEquals([path("u/a.jpg"), path("someone/a.jpg"), path("u/../someone/a.jpg"), path(null)], ["u/a.jpg", null, null, null]);
});

Deno.test("a benchmark needs a name and a result above 0", () => {
  assertEquals(readBenchmark(save(card({ is_benchmark: true, benchmark: { name: "5k run", value: 1500, unit: "sec" } }))), { name: "5k run", value: 1500, unit: "sec" });
  assertEquals(readBenchmark(save(card({ is_benchmark: true, benchmark: { name: "5k run", value: 0, unit: "sec" } }))), null);
  assertEquals(readBenchmark(save(card({ is_benchmark: false, benchmark: { name: "5k run", value: 1500, unit: "sec" } }))), null);
});

Deno.test("a new benchmark becomes current and the earlier one of the same name and unit stops being current", async () => {
  const d = db({ athlete_benchmarks: [
    { id: "old", user_id: "u", name: "5K Run", unit: "sec", is_current: true },
    { id: "other-unit", user_id: "u", name: "5k run", unit: "min", is_current: true },
    { id: "like", user_id: "u", name: "5k runs", unit: "sec", is_current: true },
  ] });
  const r = await saveActivity(d.supa, "u", save(card({ is_benchmark: true, benchmark: { name: "5k run", value: 1500, unit: "sec" } })));
  assertEquals(r.body.ok, true);
  assertEquals(d.writes, ["insert athlete_activities", "insert athlete_benchmarks", "update athlete_benchmarks x1"]);
  assertEquals(d.tables.athlete_benchmarks.filter((b) => b.is_current).map((b) => b.id).sort(), ["athlete_benchmarks-2", "like", "other-unit"]);
});

Deno.test("if the benchmark cannot be saved, the activity is taken back out and the member is told", async () => {
  const d = db({ athlete_benchmarks: [] }, "insert athlete_benchmarks");
  const r = await saveActivity(d.supa, "u", save(card({ is_benchmark: true, benchmark: { name: "5k run", value: 1500, unit: "sec" } })));
  assertEquals([r.status, r.body.error, d.tables.athlete_activities.length], [500, W.unsaved, 0]);
});

Deno.test("if the earlier result cannot be changed, the new benchmark and the activity are both taken back out", async () => {
  const d = db({ athlete_benchmarks: [{ id: "old", user_id: "u", name: "5k run", unit: "sec", is_current: true }] }, "update athlete_benchmarks");
  const r = await saveActivity(d.supa, "u", save(card({ is_benchmark: true, benchmark: { name: "5k run", value: 1500, unit: "sec" } })));
  assertEquals([r.body.error, d.tables.athlete_activities.length, d.tables.athlete_benchmarks.map((b) => [b.id, b.is_current])], [W.unsaved, 0, [["old", true]]]);
});

Deno.test("a problem saves nothing; a member can remove only their own activity", async () => {
  const d = db({ athlete_activities: [{ id: "mine", user_id: "u" }, { id: "theirs", user_id: "x" }] });
  assertEquals((await saveActivity(d.supa, "u", save(card({ rpe: 99 })))).body, { ok: false, error: W.rpe });
  assertEquals((await saveActivity(d.supa, "u", { action: "delete", id: "theirs" })).body.error, W.notFound);
  assertEquals((await saveActivity(d.supa, "u", { action: "delete", id: "mine" })).body, { ok: true });
  assertEquals(d.tables.athlete_activities.map((a) => a.id), ["theirs"]);
});

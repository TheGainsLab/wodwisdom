// A member's hand edits and calendar are saved by the server (stage 7b).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { nextOrder, PROGRAM_EDIT_WORDS as W, readBlockPatch, readMovementPatch, saveProgramEdit, UNNAMED_PROGRAM } from "./program-edit.ts";
import { refusalFor, saveSchedule, SCHEDULE_WORDS as S } from "./schedule-save.ts";

type Row = Record<string, unknown>;
type Fail = { code?: string; message: string };
function db(tables: Record<string, Row[]>, failOn: Record<string, Fail> = {}) {
  const writes: string[] = [];
  let n = 0;
  const from = (table: string) => {
    let kind = "select"; let payload: Row | null = null; let one = false;
    const filters: Array<(r: Row) => boolean> = [];
    const q: Record<string, unknown> = {};
    const pass = () => q;
    Object.assign(q, {
      select: pass, order: pass, limit: pass, or: pass,
      single: () => { one = true; return q; }, maybeSingle: () => { one = true; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
      insert: (p: Row) => { kind = "insert"; payload = p; return q; },
      update: (p: Row) => { kind = "update"; payload = p; return q; },
      delete: () => { kind = "delete"; return q; },
      then: (resolve: (v: unknown) => unknown) => {
        const rows = tables[table] ?? (tables[table] = []);
        const match = (r: Row) => filters.every((f) => f(r));
        const label = `${kind} ${table}`;
        if (failOn[label]) return Promise.resolve({ data: null, error: failOn[label] }).then(resolve);
        let data: unknown = null;
        if (kind === "select") { const hit = rows.filter(match); data = one ? (hit[0] ?? null) : hit; }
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

const ID = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const [PROGRAM, DAY, BLOCK, MOVE, OTHER_PROGRAM, OTHER_DAY, OTHER_BLOCK, OTHER_MOVE, WARM, LOG, ROW, ENGINE_DAY] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(ID);
/** One member "u" with a program, a day, a strength block and a movement;
 *  and someone else's program with the same. */
const world = (over: Record<string, Row[]> = {}) => ({
  profiles: [{ id: "u", role: "member" }, { id: "admin", role: "admin" }],
  programs: [
    { id: PROGRAM, user_id: "u", name: "Mine", archived_at: null },
    { id: OTHER_PROGRAM, user_id: "them", name: "Theirs", archived_at: null },
  ],
  program_workouts: [{ id: DAY, program_id: PROGRAM }, { id: OTHER_DAY, program_id: OTHER_PROGRAM }],
  program_blocks_v2: [
    { id: BLOCK, program_workout_id: DAY, block_type: "strength", block_scheme: "5x5" },
    { id: WARM, program_workout_id: DAY, block_type: "warm-up", block_scheme: null },
    { id: OTHER_BLOCK, program_workout_id: OTHER_DAY, block_type: "strength", block_scheme: null },
  ],
  program_movements_v2: [
    { id: MOVE, block_id: BLOCK, movement: "Back Squat", sets: 5, sort_order: 0, counts_toward: "back_squat" },
    { id: OTHER_MOVE, block_id: OTHER_BLOCK, movement: "Deadlift", sets: 3, sort_order: 0 },
  ],
  workout_logs: [] as Row[],
  workout_log_blocks: [] as Row[],
  workout_log_entries: [] as Row[],
  training_schedule: [] as Row[],
  ...over,
});
/** A log on the day in which one set was logged: the day is trained. */
const trained = { workout_logs: [{ id: LOG, user_id: "u", source_type: "program", source_id: DAY, status: "in_progress" }], workout_log_blocks: [{ log_id: LOG, block_type: "strength", score: null, workout_log_entries: [{ count: 1 }] }] };
/** A log on the day with a saved block and nothing done in it: not trained. */
const savedEmpty = { workout_logs: trained.workout_logs, workout_log_blocks: [{ log_id: LOG, block_type: "strength", score: null, workout_log_entries: [{ count: 0 }] }] };

Deno.test("only the fields a member edits by hand are accepted, and a new name clears the tag", () => {
  const read = (p: unknown) => { const r = readMovementPatch(p); return "fields" in r ? r.fields : r.problem; };
  assertEquals(read({ movement: "  Push Up " }), { movement: "Push Up", counts_toward: null });
  assertEquals(read({ sets: 4 }), { sets: 4 });
  // A typed scheme: the total is summed here, whatever the browser sent with it.
  assertEquals(read({ reps: null, rep_scheme: [21, 15, 9] }), { reps: 45, rep_scheme: [21, 15, 9] });
  assertEquals(read({ rep_scheme: [21, 15, 9] }), { reps: 45, rep_scheme: [21, 15, 9] });
  assertEquals(read({ reps: 10, rep_scheme: null }), { reps: 10, rep_scheme: null });
  // A typed weight or unit is no longer a percentage of a max: the percentage is cleared here.
  assertEquals(read({ weight: 100 }), { weight: 100, target_pct_1rm: null });
  assertEquals(read({ weight_unit: "kg" }), { weight_unit: "kg", target_pct_1rm: null });
  assertEquals(read({ weight: 100, target_pct_1rm: null }), { weight: 100, target_pct_1rm: null });
  assertEquals(read({ movement: "  " }), W.name);
  assertEquals(read({ sets: 2.5 }), W.field);
  assertEquals(read({ weight: -1 }), W.field);
  assertEquals(read({ weight_unit: "stone" }), W.field);
  assertEquals(read({ target_pct_1rm: 0.9 }), W.field);
  assertEquals(read({ counts_toward: "deadlift" }), W.field);
  assertEquals(read({ block_id: OTHER_BLOCK }), W.field);
  assertEquals(read({ sort_order: 3 }), W.field);
  assertEquals(read({}), W.field);
});

Deno.test("a block edit is its scheme line and nothing else", () => {
  const read = (p: unknown) => { const r = readBlockPatch(p); return "fields" in r ? r.fields : r.problem; };
  assertEquals(read({ block_scheme: " EMOM 10 " }), { block_scheme: "EMOM 10" });
  assertEquals(read({ block_scheme: "" }), { block_scheme: null });
  assertEquals(read({ block_type: "metcon" }), W.field);
  assertEquals(read({ block_scheme: "x", block_notes: "y" }), W.field);
});

Deno.test("an added movement goes after the last one", () => {
  assertEquals([nextOrder([]), nextOrder([0, 1, 4])], [0, 5]);
});

Deno.test("a member changes a movement on a day of their own that is not trained", async () => {
  const d = db(world(savedEmpty));
  const r = await saveProgramEdit(d.supa, "u", { action: "movement_update", movement_id: MOVE, patch: { movement: "Front Squat" } });
  assertEquals(r.body, { ok: true, saved: { movement: "Front Squat", counts_toward: null } });
  assertEquals(d.tables.program_movements_v2[0].movement, "Front Squat");
  assertEquals(d.tables.program_movements_v2[0].counts_toward, null);
});

Deno.test("a trained day cannot be changed: every kind of edit is refused and nothing is written", async () => {
  for (const body of [
    { action: "movement_update", movement_id: MOVE, patch: { sets: 3 } },
    { action: "movement_remove", movement_id: MOVE },
    { action: "movement_add", block_id: BLOCK },
    { action: "block_update", block_id: BLOCK, patch: { block_scheme: "3x3" } },
  ]) {
    const d = db(world(trained));
    const r = await saveProgramEdit(d.supa, "u", body);
    assertEquals([body.action, r.status, r.body.error, d.writes], [body.action, 409, W.logged, []]);
  }
});

Deno.test("a read that fails refuses the change, it never reads as not trained", async () => {
  const d = db(world(trained), { "select workout_logs": { message: "boom" } });
  let threw = false;
  try { await saveProgramEdit(d.supa, "u", { action: "movement_update", movement_id: MOVE, patch: { sets: 3 } }); } catch { threw = true; }
  assertEquals([threw, d.writes], [true, []]);
});

Deno.test("someone else's program, an archived program and a warm-up are refused", async () => {
  const theirs = db(world());
  for (const body of [
    { action: "movement_update", movement_id: OTHER_MOVE, patch: { sets: 1 } },
    { action: "movement_remove", movement_id: OTHER_MOVE },
    { action: "movement_add", block_id: OTHER_BLOCK },
    { action: "block_update", block_id: OTHER_BLOCK, patch: { block_scheme: "x" } },
    { action: "rename", program_id: OTHER_PROGRAM, name: "Mine now" },
  ]) {
    const r = await saveProgramEdit(theirs.supa, "u", body);
    assertEquals([body.action, r.status, r.body.error], [body.action, 404, W.notFound]);
  }
  assertEquals(theirs.writes, []);

  const archived = db(world({ programs: [{ id: PROGRAM, user_id: "u", name: "Mine", archived_at: "2026-12-01T00:00:00Z" }] }));
  assertEquals((await saveProgramEdit(archived.supa, "u", { action: "movement_update", movement_id: MOVE, patch: { sets: 1 } })).body.error, W.archived);
  assertEquals((await saveProgramEdit(archived.supa, "u", { action: "rename", program_id: PROGRAM, name: "New" })).body.error, W.archived);
  assertEquals(archived.writes, []);

  const warm = db(world());
  assertEquals((await saveProgramEdit(warm.supa, "u", { action: "movement_add", block_id: WARM })).body.error, W.fixedBlock);
});

Deno.test("adding and removing a movement", async () => {
  const d = db(world());
  const added = await saveProgramEdit(d.supa, "u", { action: "movement_add", block_id: BLOCK });
  const row = added.body.movement as Row;
  assertEquals([row.block_id, row.movement, row.sort_order], [BLOCK, "New movement", 1]);
  const removed = await saveProgramEdit(d.supa, "u", { action: "movement_remove", movement_id: MOVE });
  assertEquals([removed.body.ok, d.tables.program_movements_v2.some((m) => m.id === MOVE)], [true, false]);
});

Deno.test("a program is renamed by its owner; a blank name gets the standard one", async () => {
  const d = db(world());
  assertEquals((await saveProgramEdit(d.supa, "u", { action: "rename", program_id: PROGRAM, name: "  Winter  " })).body, { ok: true, name: "Winter" });
  assertEquals((await saveProgramEdit(d.supa, "u", { action: "rename", program_id: PROGRAM, name: "  " })).body, { ok: true, name: UNNAMED_PROGRAM });
});

Deno.test("only an admin deletes a program, and only their own", async () => {
  const d = db(world({ programs: [{ id: PROGRAM, user_id: "u", name: "Mine", archived_at: null }, { id: OTHER_PROGRAM, user_id: "admin", name: "Admin's", archived_at: null }] }));
  const member = await saveProgramEdit(d.supa, "u", { action: "delete", program_id: PROGRAM });
  assertEquals([member.status, member.body.error, d.writes], [403, W.admin, []]);
  assertEquals((await saveProgramEdit(d.supa, "admin", { action: "delete", program_id: PROGRAM })).status, 404);
  assertEquals((await saveProgramEdit(d.supa, "admin", { action: "delete", program_id: OTHER_PROGRAM })).body, { ok: true });
  assertEquals(d.tables.programs.map((p) => p.id), [PROGRAM]);
});

Deno.test("calendar: a day of their own goes on a date, moves and comes off", async () => {
  const d = db(world());
  const added = await saveSchedule(d.supa, "u", { action: "add_program_day", workout_id: DAY, date: "2026-12-20" });
  assertEquals([added.body.ok, added.body.scheduled_date], [true, "2026-12-20"]);
  const id = added.body.id as string;
  assertEquals(d.tables.training_schedule[0], { id, user_id: "u", program_workout_id: DAY, scheduled_date: "2026-12-20" });
  // The stand-in's ids are not uuids; a real row's id is.
  d.tables.training_schedule[0].id = ROW;
  assertEquals((await saveSchedule(d.supa, "u", { action: "move", id: ROW, date: "2026-12-21", source: "program" })).body, { ok: true, id: ROW, scheduled_date: "2026-12-21" });
  assertEquals((await saveSchedule(d.supa, "them", { action: "move", id: ROW, date: "2026-12-22" })).status, 404);
  assertEquals((await saveSchedule(d.supa, "them", { action: "remove", id: ROW })).status, 404);
  assertEquals((await saveSchedule(d.supa, "u", { action: "remove", id: ROW })).body, { ok: true });
  assertEquals(d.tables.training_schedule, []);
});

Deno.test("calendar: someone else's day and a date that is not one are refused", async () => {
  const d = db(world());
  assertEquals((await saveSchedule(d.supa, "u", { action: "add_program_day", workout_id: OTHER_DAY, date: "2026-12-20" })).body.error, S.notFound);
  assertEquals((await saveSchedule(d.supa, "u", { action: "add_program_day", workout_id: DAY, date: "2026-02-30" })).body.error, S.date);
  assertEquals((await saveSchedule(d.supa, "u", { action: "add_engine_day", engine_workout_id: ENGINE_DAY, date: "tomorrow" })).body.error, S.date);
  assertEquals(d.writes, []);
});

Deno.test("calendar: the database's refusals come back in one wording each", async () => {
  const taken = { code: "23505", message: 'duplicate key value violates unique constraint "uniq_schedule_program_per_day"' };
  const d = db(world(), { "insert training_schedule": taken });
  assertEquals((await saveSchedule(d.supa, "u", { action: "add_program_day", workout_id: DAY, date: "2026-12-20" })).body.error, S.programDateTaken);
  assertEquals((await saveSchedule(d.supa, "u", { action: "add_engine_day", engine_workout_id: ENGINE_DAY, date: "2026-12-20" })).body.error, S.engineDateTaken);
  assertEquals(refusalFor({ code: "23505", message: 'violates unique constraint "uniq_schedule_engine_once"' }, true).body.error, S.engineOnce);
  assertEquals(refusalFor({ code: "23503", message: "fk" }, true).status, 404);
  assertEquals(refusalFor({ code: "XX000", message: "boom" }, false).body.error, S.unsaved);
});

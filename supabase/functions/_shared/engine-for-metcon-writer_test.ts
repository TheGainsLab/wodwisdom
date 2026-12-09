// deno test supabase/functions/_shared/engine-for-metcon-writer_test.ts --no-check --allow-all
//
// THE METCON WRITER AND THE ENGINE (founder, 2026-12-09: "the Metcon writer
// should read what the engine user actually does on the engine side, not some
// code-based interpretation of it").
//
// Four checks, on a made-up member who trains the Engine:
//   1. the metcon writer's message holds their logged Engine sessions, and
//      THEIR ENGINE, the same section the coach reads (2026-12-09);
//   2. it holds no minutes worked out per zone, and no Engine block of its own;
//   3. the metcon writer's Engine instruction names nothing it is not sent;
//   4. the rule "no machine-only metcons for an Engine member" is switched on
//      for the same members as before.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { writerPayloadFromRecord } from "./build-writer-payload.ts";
import { buildComposerInputs } from "./compose-metcons.ts";
import { loadMemberRecord } from "./member-record.ts";
import { memberTextFromRecord } from "./member-record-text.ts";
import { buildComposerUserMessage } from "./metcon-composer.ts";
import { METCON_COMPOSER_ENGINE_ADDENDUM } from "./metcon-composer-prompt.ts";
import { plannerInputFor } from "./planner-inputs.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** A database that answers each table with the rows given. */
function db(tables: Record<string, unknown[]>) {
  const supa: Any = {
    from(table: string) {
      const answer = (one: boolean) => {
        const rows = tables[table] ?? [];
        return Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
      };
      let none = false;
      const q: Any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (ok: Any, bad: Any) => (none ? Promise.resolve({ data: [], error: null }) : answer(false)).then(ok, bad);
          if (prop === "maybeSingle" || prop === "single") return () => answer(true);
          if (prop === "not") return () => { none = true; return q; };
          return () => q;
        },
      });
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  return supa;
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** One completed Engine session. 3487 meters is a marker: it appears nowhere else. */
const session = (ago: number, output = 3487) => ({
  id: `s${ago}`, date: daysAgo(ago), created_at: `${daysAgo(ago)}T10:00:00Z`, completed: true,
  program_version: "main_5day", sequence_position: 30 - ago, program_day_number: 30 - ago, program_day: 30 - ago,
  day_type: "threshold", modality: "c2_row_erg", units: "meters",
  target_pace: "245.0", actual_pace: "249.1", total_output: String(output), performance_ratio: "1.02",
  average_heart_rate: null, peak_heart_rate: null, perceived_exertion: 7,
  workout_data: { total_intervals: 1, total_rest_time: 0, total_work_time: 840, avg_work_rest_ratio: null, intervals_completed: 1 },
});

const PROFILE = {
  age: 41, gender: "male", units: "lbs", bodyweight: 190, days_per_week: 5, session_length_minutes: 60,
  lifts: { back_squat: 300 }, skills: {}, conditioning: {}, equipment: {},
  engine_program_version: "main_5day", engine_current_day: 31, engine_ai_sequencing: false, engine_goal: null,
};

function tables(opts: { sessions: unknown[]; program?: string | null; entitled?: boolean }): Record<string, unknown[]> {
  return {
    athlete_profiles: [{ ...PROFILE, engine_program_version: opts.program === undefined ? "main_5day" : opts.program }],
    profiles: [{ timezone: "UTC" }],
    user_entitlements: opts.entitled === false ? [] : [{ id: "e1", feature: "engine", expires_at: null }],
    engine_workout_sessions: opts.sessions,
    movements: [{ display_name: "Back Squat" }],
  };
}

async function build(t: Record<string, unknown[]>) {
  const record = await loadMemberRecord(db(t), "u", { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["engine_detail"]);
  const memberText = memberTextFromRecord(record).text;
  const { payload } = writerPayloadFromRecord(record, { monthNumber: 1, includeEngineTraining: true });
  const inputs = { ...buildComposerInputs(payload as Any, plannerInputFor(payload as Any), { examples: "", articles: "", memberFile: memberText }), slots: [] };
  return { payload: payload as Any, inputs: inputs as Any, message: buildComposerUserMessage(inputs as Any) };
}

const ENGINE_MEMBER = tables({ sessions: [session(1), session(3, 3391), session(6, 3402)] });

Deno.test("1. the metcon writer is sent the member's logged Engine sessions", async () => {
  const { message } = await build(ENGINE_MEMBER);
  assert(/Engine Threshold: C2 Row Erg[^\n]*3487 meters/.test(message), "the logged Engine session is not in the metcon writer's message");
  // Their Engine is the one section every reader is given, in place of a one-line note.
  assert(message.includes("=== THEIR ENGINE ===\nProgram: "), "THEIR ENGINE is not in the metcon writer's message");
  assert(!message.includes("They also train the Engine"), "the one-line Engine note is still in the metcon writer's message");
});

Deno.test("2. the metcon writer is sent no zone minutes and no Engine block of its own", async () => {
  const { message } = await build(ENGINE_MEMBER);
  for (const banned of ["ENGINE WEEK CONTEXT", "minutes in zone", "aerobic power", "upcoming day types"]) {
    assert(!message.includes(banned), `the metcon writer's message still holds "${banned}"`);
  }
});

Deno.test("3. the metcon writer's Engine instruction names nothing it is not sent", () => {
  for (const banned of [/ENGINE WEEK CONTEXT/, /context block/i, /\bzones?\b/i, /minutes/i, /upcoming/i, /catalog is FIXED/i]) {
    assert(!banned.test(METCON_COMPOSER_ENGINE_ADDENDUM), `the Engine instruction still says ${banned}`);
  }
  assert(/what they logged/i.test(METCON_COMPOSER_ENGINE_ADDENDUM), "the Engine instruction does not say where their Engine sessions are");
});

Deno.test("4. the no-machine-only-metcons rule is on for the same members as before", async () => {
  const on = async (t: Record<string, unknown[]>) => (await build(t)).inputs.engine_active === true;
  // On: an Engine program chosen, Engine access, two or more sessions in 28 days, the latest within 21.
  assertEquals(await on(ENGINE_MEMBER), true);
  assertEquals(await on(tables({ sessions: [session(2), session(20)] })), true);
  // Off: every other case.
  assertEquals(await on(tables({ sessions: [session(1)] })), false, "one session");
  assertEquals(await on(tables({ sessions: [session(23), session(25)] })), false, "latest session over 21 days ago");
  assertEquals(await on(tables({ sessions: [] })), false, "no sessions");
  assertEquals(await on(tables({ sessions: [session(1), session(3)], entitled: false })), false, "no Engine access");
  assertEquals(await on(tables({ sessions: [session(1), session(3)], program: null })), false, "no Engine program chosen");
});

// deno test supabase/functions/_shared/coach-reads_test.ts --no-check --allow-read --allow-env
//
// What the coach (the chat, the workout briefing, the test rig) is told about
// a member is read by the member record and by nothing else (2026-12-06).
// These are the reads that were still made by the functions themselves.
import { assert, assertEquals } from "jsr:@std/assert";
import { type AccountRows, featuresInForce, programmingCadenceOf, pullAccount, pullProgramDay } from "./member-record.ts";

type Any = any;
const src = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
const account = (over: Partial<AccountRows> = {}): AccountRows => ({ person: { role: "user", timezone: "UTC" }, entitlements: [], paidPeriods: [], questionsToday: 0, questionsTotal: 0, standaloneReviewsTotal: 0, ...over });

Deno.test("a feature is in force with no end date or a later one, and not after it ends", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const f = featuresInForce(account({ entitlements: [
    { feature: "ai_chat", expires_at: null },
    { feature: "engine", expires_at: "2026-12-07T00:00:00Z" },
    { feature: "programming", expires_at: "2026-12-06T11:59:59Z" },
    { feature: "nutrition", expires_at: "2020-01-01T00:00:00Z" },
  ] }), now);
  assertEquals([...f].sort(), ["ai_chat", "engine"]);
  // The same feature held twice, once expired: still in force.
  assert(featuresInForce(account({ entitlements: [{ feature: "engine", expires_at: "2020-01-01" }, { feature: "engine", expires_at: null }] }), now).has("engine"));
});

Deno.test("how a Programming member pays is their latest payment that counts and was not refunded", () => {
  const p = (period_start: string, cadence: string, over: Record<string, unknown> = {}) => ({ period_start, cadence, includes_programming: true, counts: true, refunded_at: null, ...over });
  assertEquals(programmingCadenceOf(account({ paidPeriods: [p("2026-10-01", "monthly"), p("2026-11-01", "quarterly")] })), "quarterly");
  assertEquals(programmingCadenceOf(account({ paidPeriods: [p("2026-11-01", "quarterly", { refunded_at: "2026-11-02" }), p("2026-10-01", "monthly")] })), "monthly");
  assertEquals(programmingCadenceOf(account({ paidPeriods: [p("2026-11-01", "quarterly", { counts: false }), p("2026-11-01", "monthly", { includes_programming: false })] })), null);
  assertEquals(programmingCadenceOf(account()), null);
});

/** A stand-in database: each table answers with what it is given. */
function fake(tables: Record<string, Any>) {
  const from = (table: string) => {
    const q: Any = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(tables[table] ?? { data: null, error: null });
        if (prop === "then") return (res: Any, rej: Any) => Promise.resolve(tables[table] ?? { data: [], error: null }).then(res, rej);
        return () => q;
      },
    });
    return q;
  };
  return { from, rpc: () => Promise.resolve(tables.rpc ?? { data: 0, error: null }) } as Any;
}

Deno.test("a program day is given only to the member who owns its program", async () => {
  const day = { id: "d1", week_num: 2, day_num: 3, workout_text: null, program_id: "p1" };
  const mine = await pullProgramDay(fake({ program_workouts: { data: day, error: null }, programs: { data: { id: "p1", archived_at: null }, error: null } }), "u1", "d1");
  assertEquals(mine, { ...day, archived_at: null });
  // The program is not theirs (the owner query finds nothing): no day.
  assertEquals(await pullProgramDay(fake({ program_workouts: { data: day, error: null }, programs: { data: null, error: null } }), "u2", "d1"), null);
  // No such day.
  assertEquals(await pullProgramDay(fake({ program_workouts: { data: null, error: null } }), "u1", "nope"), null);
  // An archived program's date is carried: the reader decides.
  const old = await pullProgramDay(fake({ program_workouts: { data: day, error: null }, programs: { data: { id: "p1", archived_at: "2026-11-01" }, error: null } }), "u1", "d1");
  assertEquals(old?.archived_at, "2026-11-01");
});

Deno.test("an account that could not be read is marked failed, never 'pays for nothing'", async () => {
  // The read throws; the member record marks the account section failed.
  let threw = false;
  try { await pullAccount(fake({ user_entitlements: { data: null, error: { message: "connection reset" } } }), "u1"); } catch { threw = true; }
  assert(threw);
  const ok = await pullAccount(fake({ profiles: { data: { role: "user" }, error: null }, user_entitlements: { data: [{ feature: "engine", expires_at: null }], error: null } }), "u1");
  assert(featuresInForce(ok).has("engine"));
});

Deno.test("the chat stops on a failed account read, before it decides the member's tier", () => {
  const s = src("../chat/index.ts");
  const read = s.indexOf('await loadMemberRecord(supa, user.id, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS, month: "member" }, ["account", "engine_detail", "coach_changes", "schedule"])');
  const failed = s.indexOf('accountRead.status === "failed"');
  assert(read > 0 && failed > read);
  const after = s.slice(failed, failed + 520);
  assert(after.includes('tag: "account_read_failed"') && after.includes("status: 503") && after.includes('code: "ACCOUNT_UNAVAILABLE"'));
  assert(s.indexOf("const isFreeTier =") > failed);
  // It no longer reads these for itself.
  for (const t of ["profiles", "user_entitlements", "paid_periods", "program_workouts", "programs"]) {
    assert(!new RegExp(`\\.from\\(\\s*["']${t}["']\\s*\\)\\s*\\.?\\s*select`).test(s.replace(/\n\s*/g, "")), `the chat still reads ${t} for itself`);
  }
  assert(!s.includes('supa.rpc("get_daily_usage"'));
  assert(s.includes("await pullProgramDay(supa, user.id, workout_id)"));
});

Deno.test("the briefing and the test rig read the day's blocks and the program's days from the member record", () => {
  const b = src("../workout-review/index.ts").replace(/\n\s*/g, "");
  assert(!/\.from\(["']program_blocks_v2["']\)/.test(b) && !/\.from\(["']program_movements_v2["']\)/.test(b));
  assert(b.includes("await pullDayBlocks(supa, [sourceId],"));
  const r = src("../metcon-dry-run/index.ts");
  assert(!/\.from\(\s*["']program_workouts["']\s*\)/.test(r));
});

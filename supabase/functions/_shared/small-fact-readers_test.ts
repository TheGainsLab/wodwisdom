// deno test supabase/functions/_shared/small-fact-readers_test.ts --no-check --allow-read --allow-env
//
// The readers of one or two profile facts (gender, bodyweight, units) take
// them from the member record (2026-12-06). What each does when that read
// FAILS was decided by the founder:
//   - logging a workout always saves. It is saved without its power numbers
//     and the miss is logged (it used to be silent).
//   - a benchmark is not worked out. A missing gender defaults to men's
//     standards, so a failed read used to give a woman men's.
import { assert, assertEquals } from "jsr:@std/assert";
import { refreshChangedMetconsInBackground } from "./block-edit-after.ts";

type Any = any;
const src = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));

Deno.test("the two training logging functions save on a failed profile read, and log it", () => {
  for (const f of ["../log-workout/index.ts", "../save-workout-block/index.ts"]) {
    const s = src(f);
    assert(!/\.from\(\s*["']athlete_profiles["']\s*\)/.test(s), `${f} still reads the profile table for itself`);
    const at = s.indexOf("await loadMemberProfile(supa, user.id)");
    assert(at > 0, `${f} does not read the member record`);
    const after = s.slice(at, at + 520);
    assert(after.includes('profileRead.status === "failed"') && after.includes('tag: "profile_read_failed"') && after.includes("saved without power numbers"), `${f} does not log a failed read`);
    // Logged, never returned or thrown: the save goes on.
    assert(!/status === "failed"\) \{[^}]*\b(return|throw)\b/.test(after), `${f} stops on a failed read`);
  }
});

Deno.test("a logged competition result is not saved on a failed profile read: its field cannot be checked", () => {
  const s = src("../log-throwback/index.ts");
  assert(!/\.from\(\s*["']athlete_profiles["']\s*\)/.test(s), "log-throwback reads the profile table for itself");
  const at = s.indexOf("loadMemberProfile(supa, user.id)");
  assert(at > 0, "log-throwback does not read the member record");
  const after = s.slice(at, at + 520);
  assert(after.includes('tag: "profile_read_failed"') && after.includes('return refuse("PROFILE_UNREADABLE")'), "log-throwback goes on after a failed read");
});

Deno.test("the benchmark function works nothing out on a failed profile read", () => {
  const s = src("../compute-benchmarks/index.ts");
  assert(!/\.from\(\s*["']athlete_profiles["']\s*\)/.test(s));
  const at = s.indexOf('profileRead.status === "failed"');
  assert(at > 0);
  const after = s.slice(at, at + 420);
  assert(after.includes('return json({ data: null, reason: "profile_unavailable" }, 200);'));
  assert(s.indexOf("await computeBenchmarks(input)") > at, "the failed read is checked before anything is computed");
});

/** A stand-in database that records the benchmark writes. */
function fake(profile: Record<string, unknown> | null | "fails") {
  const reads: string[] = [];
  const updates: Any[] = [];
  const from = (table: string) => {
    const q: Any = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "update") return (payload: Any) => { updates.push({ table, payload }); return q; };
        if (prop === "select") return () => { reads.push(table); return q; };
        if (prop === "maybeSingle" || prop === "single") {
          return () => Promise.resolve(table === "athlete_profiles"
            ? (profile === "fails" ? { data: null, error: { message: "connection reset" } } : { data: profile, error: null })
            : { data: null, error: null });
        }
        if (prop === "then") return (res: Any, rej: Any) => Promise.resolve({ data: [], error: null }).then(res, rej);
        return () => q;
      },
    });
    return q;
  };
  return { supa: { from, rpc: () => Promise.resolve({ data: null, error: null }) } as Any, reads, updates };
}

/** Runs the background work to its end and returns what was logged as an error. */
async function run(f: ReturnType<typeof fake>, profile?: Any): Promise<string[]> {
  const errors: string[] = [];
  const origError = console.error, origWarn = console.warn, origLog = console.log;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(" ")); };
  console.warn = () => {}; console.log = () => {};
  let work: Promise<unknown> = Promise.resolve();
  (globalThis as Any).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => { work = p; } };
  try {
    // A block that is not a metcon with movements: nothing is fetched from outside.
    refreshChangedMetconsInBackground(f.supa, "u", [{ block_id: "b1", block: { block_type: "metcon", movements: [] } as Any }], "test", profile);
    await work;
  } finally {
    console.error = origError; console.warn = origWarn; console.log = origLog;
    delete (globalThis as Any).EdgeRuntime;
  }
  return errors;
}

Deno.test("after a change: the profile the caller already read is used, and not read again", async () => {
  const f = fake({ gender: "female" });
  const errors = await run(f, { status: "loaded", data: { gender: "female" } });
  assertEquals(f.reads.filter((t) => t === "athlete_profiles").length, 0);
  assertEquals(errors.filter((e) => e.includes("profile_read_failed")).length, 0);
});

Deno.test("after a change: the profile is not read at all, and no expected score is written (owner, 2026-12-17)", async () => {
  for (const handed of [undefined, { status: "failed", data: null, error: "connection reset" }]) {
    const f = fake("fails");
    const errors = await run(f, handed);
    assertEquals(f.reads.filter((t) => t === "athlete_profiles").length, 0);
    assertEquals(errors.filter((e) => e.includes("profile_read_failed")).length, 0);
    assertEquals(f.updates.filter((u) => u.table === "program_blocks_v2").length, 0);
  }
});

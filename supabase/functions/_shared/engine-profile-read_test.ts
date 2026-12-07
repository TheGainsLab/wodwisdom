// deno test supabase/functions/_shared/engine-profile-read_test.ts --no-check --allow-read --allow-env
//
// The Engine's readers take the member's profile from the member record
// (2026-12-06). Each used to read the profile table for itself and treat a
// read that FAILED as a member with no Engine program: a resequence was
// reported "skipped", an assessment came back empty, and the day's targets
// fell through to the 5-day program at day 1. A failed read is now an error.
// A member who really has no profile, or no program, is treated as before.
import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert";
import { basisOf, buildEngineAssessmentInputs } from "./engine-assessment.ts";
import { engineMemberOf, loadMemberRecord } from "./member-record.ts";
import { curveIsFresh } from "./engine-continuum-io.ts";
import { loadEffectFacts } from "./profile-effect.ts";
import { runResequence } from "./run-resequence.ts";

type Any = any;

/** A stand-in database. `profile` is what the profile read answers:
 *  a row, null (no row), or "fails". Every other table answers empty. */
function fake(profile: Record<string, unknown> | null | "fails") {
  const asked: string[] = [];
  const answer = (table: string) => {
    if (table !== "athlete_profiles") return { data: null, error: null, count: 0 };
    return profile === "fails" ? { data: null, error: { message: "connection reset" } } : { data: profile, error: null };
  };
  const from = (table: string) => {
    asked.push(table);
    const q: Any = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") {
          const list = table === "athlete_profiles" ? answer(table) : { data: [], error: null, count: 0 };
          return (res: Any, rej: Any) => Promise.resolve(list).then(res, rej);
        }
        if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(answer(table));
        return () => q;
      },
    });
    return q;
  };
  return { supa: { from, rpc: () => Promise.resolve({ data: null, error: null }) } as Any, asked };
}

Deno.test("a failed profile read is an error for every Engine reader, not 'no program'", async () => {
  // The assessment and the sequencer read the member record: one that could
  // not be read stops them.
  const unread = await loadMemberRecord(fake("fails").supa, "u", { blockColumns: "id", movementColumns: "block_id" }, ["engine_detail"]);
  assertThrows(() => engineMemberOf(unread), Error, "could not be read: profile");
  await assertRejects(() => curveIsFresh(fake("fails").supa, "u"), Error, "athlete_profiles");
  await assertRejects(() => loadEffectFacts(fake("fails").supa, "u"), Error, "athlete_profiles");
  await assertRejects(() => runResequence(fake("fails").supa, "u", { dryRun: true }), Error, "could not be read: profile");
});

Deno.test("a member with no profile, or no Engine program, is treated as before", async () => {
  for (const profile of [null, { engine_program_version: null }]) {
    const member = engineMemberOf(await loadMemberRecord(fake(profile).supa, "u", { blockColumns: "id", movementColumns: "block_id" }, ["engine_detail"]));
    assertEquals(basisOf(member), null);
    assertEquals(await buildEngineAssessmentInputs(fake(profile).supa, member), "");
    assertEquals(await curveIsFresh(fake(profile).supa, "u"), false);
  }
  // The resequencer also reads a blank program as none chosen.
  for (const profile of [null, { engine_program_version: null }, { engine_program_version: "  " }]) {
    const r = await runResequence(fake(profile).supa, "u", { dryRun: true });
    assertEquals(r.status, "skipped");
    assertEquals((r as Any).reason, "no Engine program chosen");
  }
});

Deno.test("the Engine readers name no profile columns of their own", () => {
  const files: Array<[string, string]> = [
    // The assessment, the conditioning text and the sequencer are handed the member's facts from the record.
    ["./engine-assessment.ts", "member: EngineMember"], ["./conditioning-state.ts", "member: EngineMember"], ["./run-resequence.ts", "loadMemberRecord("],
    ["./engine-continuum-io.ts", "pullProfileRow("], ["./profile-effect.ts", "pullProfileRow("], ["../engine-day-targets/index.ts", "pullProfileRow("],
  ];
  for (const [f, how] of files) {
    const src = Deno.readTextFileSync(new URL(f, import.meta.url));
    assert(src.includes(how), `${f} does not read the member record`);
    const selects = [...src.matchAll(/\.from\(\s*["']athlete_profiles["']\s*\)\s*\.\s*select\(/g)];
    assertEquals(selects.length, 0, `${f} still reads the profile table for itself`);
  }
  // The scheduled job reads each member through the member record. Its one
  // remaining use of the table finds which members opted in: ids only.
  const cron = Deno.readTextFileSync(new URL("../engine-resequence-cron/index.ts", import.meta.url));
  const own = [...cron.matchAll(/\.from\(\s*["']athlete_profiles["']\s*\)\s*\.\s*select\(\s*["']([^"']*)["']/g)].map((m) => m[1]);
  assertEquals(own, ["user_id"]);
});

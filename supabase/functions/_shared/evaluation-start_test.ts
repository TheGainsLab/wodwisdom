// deno test supabase/functions/_shared/evaluation-start_test.ts --no-check --allow-read --allow-env
//
// Starting an evaluation (profile-analysis) takes the member's profile from
// the member record (2026-12-06). A read that FAILED is not an empty profile:
// the request stops, before the free credit is taken, rather than tell a
// member with a finished profile to finish it.
import { assert, assertEquals } from "jsr:@std/assert";
import { MEMBER_PROFILE_COLUMNS } from "./member-record.ts";
import { profileSnapshotOf } from "./evaluation-snapshot.ts";
import { getTierStatus } from "./tier-status.ts";

const s = Deno.readTextFileSync(new URL("../profile-analysis/index.ts", import.meta.url));

Deno.test("an evaluation stops on a failed profile read, before the gate and before any credit is taken", () => {
  const read = s.indexOf("await loadMemberProfile(supa, userId)");
  assert(read > 0, "the profile is not read from the member record");
  const failed = s.indexOf('profileRead.status === "failed"');
  assert(failed > read);
  const after = s.slice(failed, failed + 620);
  assert(after.includes('tag: "profile_read_failed"'), "a failed read is not logged");
  assert(after.includes('error: "PROFILE_UNAVAILABLE"') && after.includes("status: 503"), "a failed read does not stop the request");
  assert(after.includes("We couldn't load your profile. Please try again."));
  assert(s.indexOf("getTierStatus(athleteProfile)") > failed, "the gate runs before the failed read is checked");
  assert(s.indexOf('"consume_eval_credit"') > failed, "a credit can be taken before the failed read is checked");
  assert(s.indexOf('.insert(evalRow)') > failed, "a row can be saved before the failed read is checked");
});

Deno.test("the month in review is answered before the profile is read", () => {
  assert(s.indexOf("body?.month_review === true") < s.indexOf("await loadMemberProfile(supa, userId)"));
});

Deno.test("the only read of the profile table left is the credit refund", () => {
  const reads = s.match(/\.from\(\s*["']athlete_profiles["']\s*\)\s*\.select\(([^)]*)\)/g) ?? [];
  assertEquals(reads.length, 1);
  assert(reads[0].includes('"eval_credits_remaining"'));
});

Deno.test("the unused comparison code is gone", () => {
  for (const gone of ["buildComparisonContext", "ClaudeContentBlock", "ClaudeResponse", "buildConditioningState", "interface ProfileData"]) {
    assert(!s.includes(gone), `${gone} is back`);
  }
});

Deno.test("the member record carries what the profile-finished check passes on", () => {
  assert((MEMBER_PROFILE_COLUMNS as readonly string[]).includes("athletic_reviewed_at"));
  // A finished profile read through the record's columns passes the gate.
  const row: Record<string, unknown> = {
    age: 30, height: 70, bodyweight: 180, gender: "male", units: "lbs",
    lifts: {}, skills: {}, conditioning: {}, athletic_reviewed_at: "2026-10-05T00:00:00.000Z",
  };
  const viaRecord = Object.fromEntries(Object.entries(row).filter(([k]) => (MEMBER_PROFILE_COLUMNS as readonly string[]).includes(k)));
  assertEquals(getTierStatus(viaRecord).canRunEval, true);
  // No profile at all still fails it: that member is told to finish it.
  assertEquals(getTierStatus(null).canRunEval, false);
});

Deno.test("the saved profile copy has the same fifteen fields as before", () => {
  const full = {
    lifts: { squat: 300 }, skills: { muscle_ups: "advanced" }, conditioning: { row_2k: "7:10" }, equipment: { rower: true },
    bodyweight: 180, units: "kg", age: 30, height: 70, gender: "female", goal: "compete", self_perception_level: "intermediate",
    days_per_week: 5, session_length_minutes: 60, injuries_constraints: "left knee", competition_athlete_id: "abc",
    // Carried by the record, never copied:
    engine_curve: { a: 1 }, eval_credits_remaining: 1, athletic_reviewed_at: "2026-10-05", coaching_intake: "x",
  };
  const { engine_curve: _a, eval_credits_remaining: _b, athletic_reviewed_at: _c, coaching_intake: _d, ...expected } = full;
  assertEquals(profileSnapshotOf(full), expected);
  assertEquals(profileSnapshotOf(null), {
    lifts: {}, skills: {}, conditioning: {}, equipment: {}, bodyweight: null, units: "lbs", age: null, height: null, gender: null,
    goal: null, self_perception_level: null, days_per_week: null, session_length_minutes: null, injuries_constraints: null,
    competition_athlete_id: null,
  });
});

// The "fill in your profile" line under a free member's chat answer
// (chat-nudge-classify) reads the same record. A failed read shows no nudge
// and makes no AI call.
Deno.test("the chat nudge shows nothing on a failed profile read, and asks no AI", () => {
  const n = Deno.readTextFileSync(new URL("../chat-nudge-classify/index.ts", import.meta.url));
  assert(!/\.from\(\s*["']athlete_profiles["']\s*\)/.test(n), "it still reads the profile table for itself");
  const read = n.indexOf("await loadMemberProfile(supa, user.id)");
  const failed = n.indexOf('profileRead.status === "failed"');
  assert(read > 0 && failed > read);
  const after = n.slice(failed, failed + 330);
  assert(after.includes('tag: "profile_read_failed"') && after.includes("return SKIP_NUDGE(cors);"));
  assert(n.indexOf("getTierStatus(athleteProfile)") > failed);
  assert(n.indexOf("await callHaikuClassifier(candidates") > failed, "the AI can be asked before the failed read is checked");
});

Deno.test("an unfinished profile read through the record still gets its nudge candidates", () => {
  // No basics: tier 1 is open.
  assertEquals(getTierStatus({ athletic_reviewed_at: "2026-10-05" }).tier1.complete, false);
  // Basics in, athletic data never saved: tier 2 is open and names what is missing.
  const t = getTierStatus({ age: 30, height: 70, bodyweight: 180, gender: "male", units: "lbs" });
  assertEquals(t.tier1.complete, true);
  assertEquals(t.tier2.complete, false);
  assert(t.tier2.missing.length > 0);
});

// The signature refit's competition-history step reads which athlete the
// member is linked to from the same record. A failed read is not "not linked".
Deno.test("the signature refit does not call a failed profile read 'not linked'", () => {
  const n = Deno.readTextFileSync(new URL("../signature-profile-refit/index.ts", import.meta.url));
  const fn = n.slice(n.indexOf("async function ingestOpenHistory("), n.indexOf("Deno.serve("));
  assert(!/\.from\(\s*["']athlete_profiles["']\s*\)/.test(n), "it still reads the profile table for itself");
  // The typed-in profile is not fed into the signature (removed 2026-12-06).
  assert(!n.includes("async function ingestIntake") && !n.includes("intake_declaration"));
  const read = fn.indexOf("await loadMemberProfile(supa, userId)");
  const failed = fn.indexOf('profileRead.status === "failed"');
  const notLinked = fn.indexOf('return { error: "NOT_LINKED" }');
  assert(read > 0 && failed > read && notLinked > failed);
  const after = fn.slice(failed, notLinked);
  assert(after.includes('tag: "profile_read_failed"') && after.includes('return { error: "PROFILE_UNAVAILABLE" };'));
  assert(fn.indexOf("await fetchTier4Bundle(") > notLinked);
});

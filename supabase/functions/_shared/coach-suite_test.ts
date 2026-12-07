import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildCompareMessage, buildJudgeMessage, buildMemberMessage, JUDGE_MODELS, JUDGE_SYSTEM, jsonIn,
  MEMBER_MODEL, MEMBER_SYSTEM, THE_STANDARD,
} from "./coach-suite.ts";
import { MODELS } from "./model-profiles.ts";

Deno.test("jsonIn reads the object out of prose or a code fence, and gives null for none", () => {
  assertEquals(jsonIn('Here you go:\n```json\n{"message":"hi","done":false}\n```'), { message: "hi", done: false });
  assertEquals(jsonIn("no json here"), null);
  assertEquals(jsonIn("{broken"), null);
  assertEquals(jsonIn("[1,2]"), null);
});

Deno.test("the simulated member is shown its situation, position, program and the conversation", () => {
  const first = buildMemberMessage({ situation: "S1", profile: "MEMBER PROFILE\n- Days per week: 3", savedRequests: "R1", trained: "Week 1 Day 1", program: "P1", position: "W1", transcript: [] });
  for (const part of ["THE SITUATION:\nS1", "WHERE YOU ARE:\nW1", "YOUR PROGRAM:\nP1", "write your first message", "YOUR PROFILE:\nMEMBER PROFILE\n- Days per week: 3", "YOUR SAVED REQUESTS:\nR1", "ALREADY TRAINED THIS MONTH:\nWeek 1 Day 1"]) assert(first.includes(part), part);
  const later = buildMemberMessage({ situation: "S1", program: "P1", position: "W1", transcript: [{ role: "member", text: "m1" }, { role: "coach", text: "c1" }] });
  assert(later.includes("YOU: m1") && later.includes("COACH: c1"));
});

Deno.test("the judge is shown the intent, the program before, the conversation and what would have been saved", () => {
  const msg = buildJudgeMessage({
    situation: "S1", notes: "N1", intent: { asking_for: "x" }, member: "MEMBER PROFILE\n- Units: lbs", program: "P1", position: "W1",
    transcript: [{ role: "member", text: "m1" }, { role: "coach", text: "c1" }], changes: [{ scope: "today" }], cards: [],
  });
  for (const part of ["CASE NOTES:\nN1", '"asking_for": "x"', "THE PROGRAM BEFORE:\nP1", "MEMBER: m1", "COACH: c1", '"scope": "today"', "CARDS:\n(none)"]) assert(msg.includes(part), part);
  const nothing = buildJudgeMessage({ situation: "S1", intent: null, member: "", program: "", position: "", transcript: [], changes: [], cards: [] });
  assert(nothing.includes("no block would have changed"));
  assert(nothing.includes("THE MEMBER:\n(no profile saved)"));
  assert(!nothing.includes("CASE NOTES"));
});

Deno.test("the judge's instructions carry every line of the standard", () => {
  assert(THE_STANDARD.length >= 10);
  for (const line of THE_STANDARD) assert(JUDGE_SYSTEM.includes(line));
});

Deno.test("the judge is not a model that wrote what it is judging", () => {
  // The coach runs on MODELS.sonnet and the week writer on MODELS.sonnet5.
  assertEquals(JUDGE_MODELS[0], MODELS.opus);
  assert(!JUDGE_MODELS.includes(MODELS.sonnet) && !JUDGE_MODELS.includes(MODELS.sonnet5));
  assert(MEMBER_MODEL !== MODELS.sonnet, "the simulated member is not the coach's model");
});

Deno.test("the simulated member never tells the coach it is a rehearsal, and its intent is asked for once", () => {
  assert(MEMBER_SYSTEM.includes("never say or hint that it is a test"));
  assert(MEMBER_SYSTEM.includes('"intent" is required on your FIRST message only'));
});

Deno.test("two versions are shown to the comparer with the member's facts", () => {
  const msg = buildCompareMessage({ member: "MEMBER PROFILE\n- Units: kg", a: "week a", b: "week b" });
  assert(msg.includes("VERSION A:\nweek a") && msg.includes("VERSION B:\nweek b") && msg.includes("THE MEMBER:\nMEMBER PROFILE\n- Units: kg"));
});

Deno.test("the judge is shown the saved requests and the trained days, and fails only on a severe fault", () => {
  const msg = buildJudgeMessage({
    situation: "S", intent: null, member: "", program: "P", position: "W", savedRequests: "R1", trained: "Week 1 Day 1",
    transcript: [], changes: [], cards: [],
  });
  assert(msg.includes("THEIR SAVED REQUESTS:\nR1") && msg.includes("DAYS ALREADY TRAINED THIS MONTH:\nWeek 1 Day 1"));
  assert(JUDGE_SYSTEM.includes('"fail" only when there is at least one severe fault'));
  assert(JUDGE_SYSTEM.includes('"block_notes" is the writer\'s own working note'));
});

Deno.test("the simulated member can say a case does not apply to it", () => {
  assert(MEMBER_SYSTEM.includes('{"not_applicable": true'));
});

Deno.test("the rehearsal's member and judge are shown the profile text the coach is shown, never a database row", () => {
  const rig = Deno.readTextFileSync(new URL("../metcon-dry-run/index.ts", import.meta.url));
  assert(!/\.from\(\s*["']athlete_profiles["']\s*\)/.test(rig), "the dry run still reads the profile table for itself");
  const read = rig.indexOf("const record = await loadRecordForText(supa, userId);\n      const profileRead = record.sections.profile;");
  const failed = rig.indexOf('profileRead.status === "failed"');
  const text = rig.indexOf('const profile = buildMemberProfileBlock(profileRead.data as MemberProfileRow | null).trim();');
  assert(read > 0 && failed > read && text > failed);
  assert(rig.slice(failed, text).includes("503"), "a failed read does not stop the step");
  assert(rig.indexOf("await askJson(") > text || rig.lastIndexOf("await askJson(") > text);
  // The builders print what they are handed; none turns a row into text.
  const suite = Deno.readTextFileSync(new URL("./coach-suite.ts", import.meta.url));
  assert(!/JSON\.stringify\(input\.(profile|member)/.test(suite));
  // With the real text: the member's own words reach the rehearsal whole.
  const block = "MEMBER PROFILE (what this member has saved in their profile, in the order the intake asks it):\n- Injury note (whole, their words): \"left knee\"";
  assert(buildMemberMessage({ situation: "S", profile: block, program: "P", position: "W", transcript: [] }).includes(block));
  assert(buildJudgeMessage({ situation: "S", intent: null, member: block, program: "P", position: "W", transcript: [], changes: [], cards: [] }).includes(block));
});

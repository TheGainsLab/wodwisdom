// deno test supabase/functions/_shared/profile-on-file_test.ts --no-check --allow-env --allow-read
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { MEMBER_PROFILE_BLOCK_COLUMNS, MEMBER_PROFILE_RULES, MEMBER_PROFILE_RULES_BRIEFING, memberProfileText, PROFILE_ON_FILE_COLUMNS } from "./profile-on-file.ts";
import { memberTextFromRecord } from "./member-record-text.ts";

const FULL = {
  days_per_week: 4,
  session_length_minutes: 45,
  units: "kg",
  height: 180,
  bodyweight: 82,
  goal: "Get strong. " + "And fitter. ".repeat(60) + "Nov 2026 update: strict HSPU first.",
  engine_goal: "Row a 2k under 7:00",
  engine_program_version: "main_5day",
  injuries_constraints: "Left knee: no running. " + "Careful with depth. ".repeat(15) + "ALSO right shoulder: no overhead pressing.",
  injuries_structured: { summary: "knee, shoulder", do_not_program: ["Running", "Strict Press"], suggested_subs: [] },
  injuries_constraints_hash: "h1",
  injuries_avoidance_confirmed: null,
  equipment: { rower: false, rope: false, barbell: true },
  coaching_intake_raw: { anything_else: "I love long chippers.\nHate burpees.", history: "" },
  coaching_intake: {
    coaching_intake_version: "v1",
    preferences: { loved: ["long chippers"], disliked: ["burpees"], skill_goals: [], avoid: [] },
    self_assessment: { perceived_strengths: [], perceived_weaknesses: [], weak_time_domain: null, weak_bucket: null },
    history: { training_age: "6 years", background: null, typical_week: null, past_worked: null, past_failed: null },
    goals: { success_3_6mo: null, competes: false, events: [] },
    constraints: { injuries: [], schedule_equipment_notes: null },
    response: { volume_tolerance: null, recovery_notes: null },
    freeform_notes: null,
  },
};
import { MEMBER_PROFILE_COLUMNS } from "./member-record.ts";

Deno.test("signup answers: the member's own words are given; the notes an AI once wrote from them are not (D59)", () => {
  const b = memberProfileText(FULL);
  assert(b.includes("Free-text answers (their words):"));
  assert(!b.includes("Noted from those answers"));
  assert(!b.includes("training age"));
});

Deno.test("every skill has a rating: one with nothing stored reads as none, as the profile page shows it", () => {
  const empty = memberProfileText({ units: "lbs", skills: {} });
  assert(empty.includes("- Skills rated: 20"));
  assert(empty.includes('- Skills marked "none" (all 20):'));
  const some = memberProfileText({ units: "lbs", skills: { muscle_ups: "advanced" } });
  assert(some.includes("- Skills at advanced (1): muscle ups"));
  assert(some.includes('- Skills marked "none" (19):'));
  assert(!empty.includes("Skills: none saved") && !some.includes("not saved"));
});

Deno.test("an empty injury box reads none stated; anything the member wrote is given as written", () => {
  assert(memberProfileText({ units: "lbs", injuries_constraints: "  " }).includes("- Injury note (whole, their words): none stated"));
  assert(memberProfileText({ units: "lbs", injuries_constraints: "No" }).includes('- Injury note (whole, their words): "No"'));
});

Deno.test("every chat builds the block: chat selects its columns and puts it in the athlete context", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  // The chat's one profile read is the member record's profile section, and
  // that names every column the block reads.
  assert(chat.includes("const profileSection = R.profile;"));
  assert(!chat.includes('.from("athlete_profiles")'), "the chat reads the profile row itself");
  const selected: readonly string[] = MEMBER_PROFILE_COLUMNS;
  for (const col of PROFILE_ON_FILE_COLUMNS) assert(selected.includes(col), `the member record does not read ${col}`);
  assertEquals(new Set(selected).size, selected.length); // no column named twice
  for (const col of MEMBER_PROFILE_BLOCK_COLUMNS) assert(selected.includes(col), `the member record does not read ${col}`);
  // One string for general, program-day and Engine-day chat: the member's text, from the one function, is in it unconditionally.
  assert(chat.includes('const file = memberTextFromRecord(record, {\n      reader: "coach",'));
  assert(/const systemAthlete =\n\s*"\\n\\n" \+ sectionsText\(file, read\) \+/.test(chat));
  assert(!chat.includes("buildMemberProfileBlock"));
  for (const col of ["session_length_minutes", "height", "equipment", "coaching_intake_raw"]) {
    assert((PROFILE_ON_FILE_COLUMNS as readonly string[]).includes(col), col);
  }
});

// ── The single member-profile block (2026-12-04) ───────────────────────────

const MEMBER = {
  ...FULL, age: 35, gender: "male",
  lifts: { deadlift: 335, back_squat: 0 },
  skills: { toes_to_bar: "intermediate", muscle_ups: "none", l_sit: "none" },
  conditioning: { row_2k: "7:30", mile_run: "" },
};

Deno.test("the member profile block is laid out as the intake is: Tier 1, Tier 2, Tier 3, in that order", () => {
  const b = memberProfileText(MEMBER);
  assert(b.startsWith("TIER 1 — BASICS"));
  const t1 = b.indexOf("TIER 1 — BASICS"), t2 = b.indexOf("TIER 2 — YOUR NUMBERS"), t3 = b.indexOf("TIER 3 — GOALS & SCHEDULE");
  assert(t1 === 0 && t2 > t1 && t3 > t2);
  const tier1 = b.slice(t1, t2), tier2 = b.slice(t2, t3), tier3 = b.slice(t3);
  assert(tier1.includes("- Age: 35 · Gender: male"));
  assert(/- Height: \d+ (in|cm) · Bodyweight: \d+ (lbs|kg) · Units: (lbs|kg)/.test(tier1));
  assert(/- 1RM lifts: deadlift 335 (lbs|kg)\n/.test(tier2), "a lift of 0 is not a lift");
  assert(tier2.includes("- Skills rated: 20\n- Skills at intermediate (1): toes to bar\n"));
  assert(tier2.includes('- Skills marked "none" (19): muscle ups, l sit,'));
  assert(tier2.includes("- Conditioning benchmarks: row 2k: 7:30"));
  assert(!tier2.includes("mile run"));
  for (const label of ["Days per week (AI Programming):", "Session length:", "Goal (whole, their words):", "Injury note (whole, their words):", "Equipment checklist, every item on it", "Movements not to program", "Free-text answers (their words):"]) {
    assert(tier3.includes(label), label);
  }
});

Deno.test("the member profile block says each fact once", () => {
  const b = memberProfileText(MEMBER);
  for (const label of ["Bodyweight:", "Units:", "1RM lifts:", "Injury note", "Equipment checklist", "Goal (whole", "Barbell & Plates:", "Rower:"]) {
    assertEquals(b.split(label).length - 1, 1, label);
  }
});

Deno.test("the member profile block: an empty profile says what is not set, and no row is no block", () => {
  assertEquals(memberProfileText(null), "");
  const b = memberProfileText({ units: null, equipment: {}, skills: { muscle_ups: "none" } });
  assert(b.includes("- Age: not set · Gender: not set"));
  assert(b.includes("- 1RM lifts: none saved"));
  assert(b.includes('- Skills marked "none" (all 20):'));
  assert(b.includes("- Conditioning benchmarks: none saved"));
  assert(b.includes("Equipment: checklist not reviewed yet"));
  assert(b.includes("- Movements not to program (they need equipment the member doesn't have): none"));
  assert(b.includes("- Free-text answers: none saved"));
});

Deno.test("the chat carries one profile block: the two older ones and the JSON edit context are gone", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  for (const gone of ["buildAthleteContext", "buildProfileOnFileBlock", "ATHLETE EDIT CONTEXT", "promptContext"]) {
    assert(!chat.includes(gone), gone);
  }
  // Their outside training is in the member's text, once (2026-12-09): the chat adds no second copy.
  assert(!chat.includes("RECENT OUTSIDE TRAINING"));
  const edit = Deno.readTextFileSync(new URL("./block-edit.ts", import.meta.url));
  assert(!edit.includes("promptContext"));
});

Deno.test("the equipment checklist gives every item its own line and its own answer", () => {
  const b = memberProfileText(MEMBER);
  assert(b.includes("    Rower: NO\n"));
  assert(b.includes("    Climbing Rope: NO\n"));
  assert(b.includes("    Barbell & Plates: YES\n"));
  assert(b.includes("    Jump Rope: YES\n"), "an item the member never unticked is one they have");
  assertEquals(b.split(": YES").length - 1 + b.split(": NO").length - 1, 20);
});

Deno.test("one profile text for every AI: the coach's block and the writers' file section are the same lines", () => {
  const text = memberProfileText(MEMBER);
  assert(text.startsWith("TIER 1"));
  // One heading, in the one function; the chat and the briefing read it there.
  for (const f of ["./profile-on-file.ts", "../chat/index.ts", "../workout-review/index.ts"]) {
    const src = Deno.readTextFileSync(new URL(f, import.meta.url));
    assert(!src.includes("MEMBER PROFILE") && !src.includes("buildMemberProfileBlock"), f);
  }
  assertEquals(memberProfileText(null), "");
  const file = Deno.readTextFileSync(new URL("./member-record-text.ts", import.meta.url));
  assert(file.includes('title: "THEIR PROFILE (what they have saved, in the order the intake asks it)", text: profileUnread ?') && file.includes(': memberProfileText(profile as MemberProfileRow | null), read: true },'));
  for (const gone of ["numbersSection", "filledPairs", "THEIR NUMBERS"]) assert(!file.includes(gone), gone);
  assert(typeof memberTextFromRecord === "function");
});

Deno.test("the profile text is facts only: what to do with it is said in the instructions, not in the text", () => {
  const block = memberProfileText(MEMBER);
  for (const told of ["in this chat", "what do you have on file", "Personalize", "suggest appropriate"]) assert(!block.includes(told), told);
  assert(MEMBER_PROFILE_RULES.includes("what do you have on file") && MEMBER_PROFILE_RULES.includes("A weight for them comes from their program or from THEIR LOADS and from nowhere else") && !MEMBER_PROFILE_RULES.includes("suggest appropriate weights"));
  assert(MEMBER_PROFILE_RULES_BRIEFING.includes("Personalize advice") && !MEMBER_PROFILE_RULES_BRIEFING.includes("in this chat"));
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  assert(chat.includes('(has("profile") ? MEMBER_PROFILE_RULES : "") +'));
  const wr = Deno.readTextFileSync(new URL("../workout-review/index.ts", import.meta.url));
  assert(wr.includes("MEMBER_PROFILE_RULES_BRIEFING"));
});

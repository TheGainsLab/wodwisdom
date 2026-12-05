// deno test supabase/functions/_shared/profile-on-file_test.ts --no-check --allow-env --allow-read
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildMemberProfileBlock, buildProfileOnFileBlock, flattenIntake, MEMBER_PROFILE_BLOCK_COLUMNS, PROFILE_ON_FILE_COLUMNS } from "./profile-on-file.ts";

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

Deno.test("the block carries every setting the coach could not see: session length, height, equipment, avoid list, signup answers", () => {
  const b = buildProfileOnFileBlock(FULL);
  assert(b.startsWith("\n\nPROFILE ON FILE"));
  assert(b.includes("- Days per week (AI Programming): 4"));
  assert(b.includes("- Session length: 45 minutes"));
  assert(b.includes("- Units: kg"));
  assert(b.includes("- Height: 180 cm · Bodyweight: 82 kg"));
  assert(b.includes("- Equipment they have unticked (don't have): Rower, Climbing Rope"));
  assert(b.includes("- Equipment they have: Air Bike (Echo / Assault / other), Ski Erg"));
  assert(b.includes('Anything else we should know? "I love long chippers. Hate burpees."'));
  assert(b.includes("preferences, loved: long chippers; preferences, disliked: burpees; history, training age: 6 years; goals, competes: no"));
});

Deno.test("the goal and the injury note are whole: the end of each is there", () => {
  const b = buildProfileOnFileBlock(FULL);
  assert(FULL.goal.length > 500 && FULL.injuries_constraints.length > 200);
  assert(b.includes("Nov 2026 update: strict HSPU first."));
  assert(b.includes("ALSO right shoulder: no overhead pressing."));
});

Deno.test("the Engine goal is shown only when it differs from the goal", () => {
  assert(buildProfileOnFileBlock(FULL).includes('- Engine goal (differs from the goal above): "Row a 2k under 7:00"'));
  assert(!buildProfileOnFileBlock({ ...FULL, engine_goal: FULL.goal }).includes("Engine goal"));
  // Cleared on the Engine dashboard while the profile goal stays: said, for an Engine athlete.
  assert(buildProfileOnFileBlock({ ...FULL, engine_goal: null }).includes("- Engine goal (differs from the goal above): none saved"));
  assert(!buildProfileOnFileBlock({ ...FULL, engine_goal: null, engine_program_version: null }).includes("Engine goal"));
});

Deno.test("the avoid list is the equipment list only: nothing made from the injury note is shown", () => {
  const b = buildProfileOnFileBlock(FULL);
  assert(!b.includes("Avoid list, from their injury note"));
  const equipLine = b.split("\n").find((l) => l.startsWith("- Avoid list, from equipment they don't have:"))!;
  // No rower and no rope: the movements that need them are on the equipment line.
  assert(/row/i.test(equipLine) && /rope climb/i.test(equipLine), equipLine);
  // What an AI made from the injury note, and what the member confirmed, are not read.
  assert(!equipLine.includes("Strict Press") && !equipLine.includes("Running"), equipLine);
  // Their own words are still there.
  assert(b.includes("- Injury note (whole, their words):"));
});

Deno.test("an empty session length is said to be 60 (what the generator uses), and empties are stated, not dumped", () => {
  const b = buildProfileOnFileBlock({ units: null, equipment: {} });
  assert(b.includes("- Session length: 60 minutes (none saved; 60 is what the program is built to)"));
  assert(b.includes("- Days per week (AI Programming): not set"));
  assert(b.includes("- Units: lbs"));
  assert(b.includes("- Height: not set · Bodyweight: not set"));
  assert(b.includes("- Goal (whole, their words): none saved"));
  assert(b.includes("- Injury note (whole, their words): none saved"));
  assert(b.includes("- Equipment: checklist not reviewed yet"));
  assert(b.includes("- Signup answers: none saved"));
  assert(!b.includes("null") && !b.includes("{") && !b.includes("undefined"));
});

Deno.test("no profile row: no block", () => {
  assertEquals(buildProfileOnFileBlock(null), "");
});

Deno.test("signup facts: only fields that hold something, never nulls, empty lists or the version stamp", () => {
  assertEquals(flattenIntake(FULL.coaching_intake), [
    "preferences, loved: long chippers",
    "preferences, disliked: burpees",
    "history, training age: 6 years",
    "goals, competes: no",
  ]);
  assertEquals(flattenIntake(null), []);
  assertEquals(flattenIntake({ freeform_notes: " trains at 5am " }), ["freeform notes: trains at 5am"]);
});

Deno.test("compact: a full profile stays a short block with no raw JSON objects", () => {
  const b = buildProfileOnFileBlock(FULL);
  assert(b.split("\n").length <= 16, String(b.split("\n").length));
  assert(!b.includes("{") && !b.includes("null"));
});

Deno.test("every chat builds the block: chat selects its columns and puts it in the athlete context", () => {
  const chat = Deno.readTextFileSync(new URL("../chat/index.ts", import.meta.url));
  // The chat's one profile read is the member record's profile section, and
  // that names every column the block reads.
  assert(chat.includes("const profileSection = await loadMemberProfile(supa, user.id);"));
  assert(!chat.includes('.from("athlete_profiles")'), "the chat reads the profile row itself");
  const selected: readonly string[] = MEMBER_PROFILE_COLUMNS;
  for (const col of PROFILE_ON_FILE_COLUMNS) assert(selected.includes(col), `the member record does not read ${col}`);
  assertEquals(new Set(selected).size, selected.length); // no column named twice
  for (const col of MEMBER_PROFILE_BLOCK_COLUMNS) assert(selected.includes(col), `the member record does not read ${col}`);
  assert(chat.includes("memberProfileBlock = buildMemberProfileBlock(athleteProfile);"));
  // One string for general, program-day and Engine-day chat: the block is in it, unconditionally.
  assert(/const systemAthlete =\n\s*memberProfileBlock \+/.test(chat));
  for (const col of ["session_length_minutes", "height", "equipment", "injuries_structured", "injuries_avoidance_confirmed", "coaching_intake", "coaching_intake_raw"]) {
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
  const b = buildMemberProfileBlock(MEMBER);
  assert(b.startsWith("\n\nMEMBER PROFILE"));
  const t1 = b.indexOf("TIER 1 — BASICS"), t2 = b.indexOf("TIER 2 — YOUR NUMBERS"), t3 = b.indexOf("TIER 3 — GOALS & SCHEDULE");
  assert(t1 > 0 && t2 > t1 && t3 > t2);
  const tier1 = b.slice(t1, t2), tier2 = b.slice(t2, t3), tier3 = b.slice(t3);
  assert(tier1.includes("- Age: 35 · Gender: male"));
  assert(/- Height: \d+ (in|cm) · Bodyweight: \d+ (lbs|kg) · Units: (lbs|kg)/.test(tier1));
  assert(/- 1RM lifts: deadlift 335 (lbs|kg)\n/.test(tier2), "a lift of 0 is not a lift");
  assert(tier2.includes("- Skills they have: toes to bar: intermediate"));
  assert(tier2.includes('- Skills marked "none" (2): muscle ups, l sit'));
  assert(tier2.includes("- Conditioning benchmarks: row 2k: 7:30"));
  assert(!tier2.includes("mile run"));
  for (const label of ["Days per week (AI Programming):", "Session length:", "Goal (whole, their words):", "Injury note (whole, their words):", "Equipment checklist, every item on it", "Movements not to program", "Free-text answers (their words):", "Noted from those answers:"]) {
    assert(tier3.includes(label), label);
  }
});

Deno.test("the member profile block says each fact once", () => {
  const b = buildMemberProfileBlock(MEMBER);
  for (const label of ["Bodyweight:", "Units:", "1RM lifts:", "Injury note", "Equipment checklist", "Goal (whole", "Barbell & Plates:", "Rower:"]) {
    assertEquals(b.split(label).length - 1, 1, label);
  }
});

Deno.test("the member profile block: an empty profile says what is not set, and no row is no block", () => {
  assertEquals(buildMemberProfileBlock(null), "");
  const b = buildMemberProfileBlock({ units: null, equipment: {}, skills: { muscle_ups: "none" } });
  assert(b.includes("- Age: not set · Gender: not set"));
  assert(b.includes("- 1RM lifts: none saved"));
  assert(b.includes('- Skills marked "none" (all 1): muscle ups'));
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
  assert(chat.includes("RECENT OUTSIDE TRAINING: ${ctx.recentOutsideTraining}"));
  const edit = Deno.readTextFileSync(new URL("./block-edit.ts", import.meta.url));
  assert(!edit.includes("promptContext"));
});

Deno.test("the equipment checklist gives every item its own line and its own answer", () => {
  const b = buildMemberProfileBlock(MEMBER);
  assert(b.includes("    Rower: NO\n"));
  assert(b.includes("    Climbing Rope: NO\n"));
  assert(b.includes("    Barbell & Plates: YES\n"));
  assert(b.includes("    Jump Rope: YES\n"), "an item the member never unticked is one they have");
  assertEquals(b.split(": YES").length - 1 + b.split(": NO").length - 1, 20);
});

Deno.test("the briefing gets the same profile lines as the chat; only the heading's chat-only sentences are left out", () => {
  const row = { age: 35, gender: "male", units: "lbs", height: 72, bodyweight: 154, lifts: { deadlift: 335 }, skills: { double_unders: "none", pistols: "beginner" }, equipment: { jump_rope: true, rower: false }, injuries_constraints: "Achilles tendinitis" };
  // deno-lint-ignore no-explicit-any
  const chat = buildMemberProfileBlock(row as any);
  // deno-lint-ignore no-explicit-any
  const briefing = buildMemberProfileBlock(row as any, "briefing");
  const body = (t: string) => t.slice(t.indexOf("TIER 1"));
  assertEquals(body(briefing), body(chat));
  assert(chat.includes("in this chat"));
  assert(!briefing.includes("in this chat") && !briefing.includes("what do you have on file"));
  assert(briefing.includes("MEMBER PROFILE (what this member has saved in their profile, in the order the intake asks it):"));
});

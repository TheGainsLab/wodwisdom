import { assert, assertEquals } from "jsr:@std/assert";

Deno.env.set("ANTHROPIC_API_KEY", "test-key");
const ev = await import("./evaluation.ts");
const { memberProfileText } = await import("./profile-on-file.ts");

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

const FIVE = {
  headline_takeaway: "Your pressing is the clearest gap.",
  strengths: ["Your squat is strong for your bodyweight."],
  weaknesses_and_priorities: ["Your bench press is light for your bodyweight.", "Your 5k fades against your mile."],
  detailed_analysis: "You are a strong squatter whose upper body has not kept up. ".repeat(4).trim(),
  recommendations: ["Your pressing needs steady heavy work.", "Your aerobic base needs longer efforts."],
};
const PAYLOAD: Any = { text: "=== THEIR PROFILE ===\nTIER 1 — BASICS\n- Age: 41 · Gender: male" };

/** Answers each AI call with the next reply in `replies`; keeps what was sent. */
function stubClaude(replies: Array<Record<string, unknown>>, toolName: string) {
  const sent: Any[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((_url: Any, init: Any) => {
    sent.push(JSON.parse(init.body));
    const input = replies[Math.min(sent.length - 1, replies.length - 1)];
    return Promise.resolve(new Response(JSON.stringify({ stop_reason: "tool_use", content: [{ type: "tool_use", name: toolName, input }] }), { status: 200 }));
  }) as Any;
  return { sent, restore: () => { globalThis.fetch = original; } };
}

// The text is pinned word for word. It used to be checked against what the
// coach state's renderer produced; that renderer is gone (2026-12-06) and
// this is what it produced.
Deno.test("a coach is shown the saved evaluation as the same text as before, word for word", () => {
  const fromSaved = ev.renderSavedEvaluationForCoach({ structured: FIVE, analysis: ev.evaluationAsText(FIVE), created_at: "2026-12-01T00:00:00Z" });
  assertEquals(fromSaved, "\n\nTHE ATHLETE'S EVALUATION (the text they were shown on their profile):\nHeadline: Your pressing is the clearest gap.\nStrengths:\n  - Your squat is strong for your bodyweight.\nWeaknesses it named:\n  - Your bench press is light for your bodyweight.\n  - Your 5k fades against your mile.\nAnalysis: You are a strong squatter whose upper body has not kept up. You are a strong squatter whose upper body has not kept up. You are a strong squatter whose upper body has not kept up. You are a strong squatter whose upper body has not kept up.\nWhat it recommended:\n  - Your pressing needs steady heavy work.\n  - Your aerobic base needs longer efforts.");
  // What to do with it is the coach's instructions, not the member's information.
  assert(!fromSaved.includes("ASSESSMENT") && ev.EVALUATION_RULES_COACH.includes("ASSESSMENT of where they stand, NOT the plan their program follows"));
  for (const gone of ["Priorities (ranked)", "ADJUSTMENT RULES", "re-litigate", "Recovery stance", "Strength emphasis", "Deliberately set aside", "work WITHIN this plan", "profile bans"]) {
    assert(!fromSaved.includes(gone), `still says "${gone}"`);
  }
});

Deno.test("no saved evaluation shows a coach nothing; one saved before the five parts existed shows its text", () => {
  assertEquals(ev.renderSavedEvaluationForCoach(null), "");
  assertEquals(ev.renderSavedEvaluationForCoach({ structured: null, analysis: null, created_at: null }), "");
  const old = ev.renderSavedEvaluationForCoach({ structured: null, analysis: "An older evaluation.", created_at: null });
  assert(old.includes("THE ATHLETE'S EVALUATION") && old.endsWith("An older evaluation."));
});

Deno.test("the evaluation is asked for as five parts, with no coach state decisions", () => {
  const p = ev.EVALUATION_SYSTEM_PROMPT;
  for (const part of ["headline_takeaway", "strengths", "weaknesses_and_priorities", "detailed_analysis", "recommendations"]) {
    assert(p.includes(part), part);
    assert(ev.EMIT_EVALUATION_TOOL.input_schema.required.includes(part), part);
  }
  for (const gone of ["emit_coach_state", "REASON CODES", "RECOVERY POSTURE", "STRENGTH EMPHASIS", "deprioritize", "recovery_stance", "evidence array", "month_in_review", "low_adherence", "largest_competition_gap"]) {
    assert(!p.includes(gone), `the evaluation prompt still says "${gone}"`);
  }
  // The rules about reading the facts and writing to the athlete are kept.
  for (const kept of ["DO NOT RECOMPUTE THEM", "HOW SURE YOU CAN BE", "TOTALIZING CLAIMS MUST BE LITERALLY TRUE", "DESCRIBE, NEVER PROMISE", "SECOND PERSON THROUGHOUT", "PLAIN LANGUAGE"]) {
    assert(p.includes(kept), kept);
  }
});

// A whole profile row, with everything a member could have entered or the
// system could have filled in, to prove what does and does not get through.
const ROW: Any = {
  age: 41, height: 70, bodyweight: 200, gender: "male", units: "lbs",
  lifts: { back_squat: 300, deadlift: 400, bench_press: 200, snatch: 150, clean_and_jerk: 200, press: 120, clean: 205, jerk: 190 },
  skills: { strict_pull_ups: "advanced", kipping_pull_ups: "beginner", butterfly_pull_ups: "none", bar_muscle_ups: "none", hspu: "beginner", strict_hspu: "none" },
  conditioning: { "2k_row": "7:30", "5k_row": "20:30", "1_mile_run": "7:00" },
  // Step 3 and everything else on the row: never given.
  equipment: { ghd: false, sled: true },
  goal: "QUALIFY FOR SEMIFINALS", days_per_week: 5, session_length_minutes: 60,
  injuries_constraints: "LEFT KNEE", self_perception_level: "advanced",
  competition_athlete_id: "COMP-123", coaching_intake: { freeform_notes: "LIKES VARIANCE" },
};

Deno.test("the evaluation is given text: tiers 1 and 2 of the profile text and one line per reference comparison, and nothing else", () => {
  const intake: Any = ev.evaluationIntakeFromProfile(ROW);
  assertEquals(Object.keys(intake), ["text"]);
  const [profile, standings] = intake.text.split(ev.EVALUATION_STANDINGS_HEADING);
  // The profile part is the member text's own first two tiers, word for word.
  const whole = memberProfileText(ROW as Any);
  assertEquals(profile.trim(), `${ev.EVALUATION_PROFILE_HEADING}\n${whole.slice(0, whole.indexOf("\nTIER 3"))}`);
  assert(profile.includes("back squat 300 lbs") && /Skills at advanced \(\d+\): [^\n]*strict pull ups/.test(profile) && profile.includes("2k row: 7:30"));
  assert(profile.includes('Skills marked "none" (17): butterfly pull ups, bar muscle ups, strict hspu,'));
  // The comparisons: the figure, its bar, how far off, and the lift value at the bar.
  assert(standings.includes("- back squat ÷ bodyweight: 1.50 against a standard of 1.90 (reached at about 380 lbs) — 21% under the standard"));
  assert(standings.includes("- row 2k ÷ 5k retention: 0.92 against a standard of 0.95 — 4% under the standard"));
  // The 10-minute air bike test against bodyweight in pounds: none here (no bike score).
  assert(!standings.includes("bike"));
  const bike: Any = ev.evaluationIntakeFromProfile({ ...ROW, conditioning: { ...ROW.conditioning, "1min_bike_cals": 20, "10min_bike_cals": 150 } });
  assert(bike.text.includes("1min bike cals: 20, 10min bike cals: 150"));
  assert(bike.text.includes("- 10 min bike calories ÷ bodyweight: 0.75 against a standard of 1.00 — 25% under the standard"));
  // How coaches read the line is on the line, once, for every reader of the
  // member's text (2026-12-10); the evaluation's instructions no longer say it.
  assertEquals(bike.text.split("How coaches read it: around 0.9 is good; 1.0 is excellent; above 1.1 is an elite competitor's score; under 0.9 they are working towards it.").length - 1, 1);
  assert(!Deno.readTextFileSync(new URL("./evaluation.ts", import.meta.url)).includes("around 0.9 is good"));
  // A kg bodyweight is converted: 100 kg is 220.46 lb.
  const kg: Any = ev.evaluationIntakeFromProfile({ ...ROW, units: "kg", bodyweight: 100, conditioning: { "10min_bike_cals": 220 } });
  assert(kg.text.includes("- 10 min bike calories ÷ bodyweight: 1.00 against a standard of 1.00 — level with the standard"));
  // No bodyweight: no line.
  assert(!ev.evaluationIntakeFromProfile({ ...ROW, bodyweight: null, conditioning: { "10min_bike_cals": 150 } }).text.includes("÷ bodyweight"));
  // Code's own labels, ranking, flags and age group are not sent.
  for (const gone of ["at the bar", "well_below", "at_or_near", "ranked", "masters", "ahead_of", "self_reported", "confidence", "{", "_to_"]) {
    assert(!intake.text.includes(gone), `the evaluation is still given "${gone}"`);
  }
  // Nothing from step 3, competition, or anything else on the row.
  for (const gone of ["SEMIFINALS", "LEFT KNEE", "COMP-123", "LIKES VARIANCE", "TIER 3", "Days per week", "Session length", "Equipment", "sled", "Goal", "Injury", "advanced\"", "Free-text"]) {
    assert(!intake.text.includes(gone), `the evaluation is still given "${gone}"`);
  }
  // No profile: nothing is filled in.
  const empty: Any = ev.evaluationIntakeFromProfile(null);
  assert(empty.text.includes("Nothing saved.") && empty.text.includes("(not enough entered to compare)"));
});

Deno.test("the AI is sent that intake and the plain instructions, with no add-ons", async () => {
  const claude = stubClaude([FIVE], "emit_evaluation");
  try {
    await ev.generateEvaluation(ev.evaluationIntakeFromProfile(ROW));
    const sent = claude.sent[0].messages[0].content;
    assert(sent.includes("back squat 300 lbs") && /Skills at advanced \(\d+\): [^\n]*strict pull ups/.test(sent));
    for (const gone of ["SEMIFINALS", "LEFT KNEE", "COMP-123", "LIKES VARIANCE", "equipment", "days_per_week"]) assert(!sent.includes(gone), gone);
    assertEquals(claude.sent[0].system, ev.EVALUATION_SYSTEM_PROMPT);
  } finally {
    claude.restore();
  }
});

Deno.test("the instructions say what the evaluation reads, and do not name what it is not given", () => {
  const p = ev.EVALUATION_SYSTEM_PROMPT;
  // Rules about things it is not sent are gone (founder, 2026-12-09): naming
  // a topic invites comment on it.
  for (const gone of ["MIXED-MODAL", "metcon", "attitude", "signed up", "target with a date", "normative", "below-threshold", "structural gap"]) assert(!p.includes(gone), gone);
  // No list of forbidden topics: the evaluation is simply not given them
  // (founder, 2026-12-03: naming a topic invites comment on it).
  assert(!p.includes("YOU ARE NOT GIVEN"));
  for (const unnamed of ["equipment", "injur", "goal", "schedule", "competition"]) assert(!p.toLowerCase().includes(unnamed), unnamed);
  for (const gone of ["opportunity to set their goal", "NORTH STAR", "THE GOAL IS OPTIONAL", "coach_notes", "outside_training", "competition_movements", "logged_competition_results", "self_report", "training_context", "days_per_week", "sample_size", "SIGNATURE PROFILE", "TWO-DAY", "ENGINE TRAINING CONTEXT", "how it serves the stated goal"]) {
    assert(!p.includes(gone), `the evaluation's instructions still say "${gone}"`);
  }
});

Deno.test("the intake mark changes with a tier 1 or tier 2 value, and with nothing else", async () => {
  const mark = await ev.intakeMark(ev.evaluationIntakeFromProfile(ROW));
  assertEquals(mark.length, 64);
  // A goal, an injury, equipment, the schedule, a competition link: no change.
  const later = { ...ROW, goal: "A 10K", injuries_constraints: "SHOULDER", equipment: { ghd: true }, days_per_week: 3, competition_athlete_id: "OTHER", updated_at: "2027-01-01" };
  assertEquals(await ev.intakeMark(ev.evaluationIntakeFromProfile(later)), mark);
  // A lift, a skill, a time, bodyweight, age: changed.
  for (const changed of [
    { lifts: { ...ROW.lifts, back_squat: 305 } },
    { skills: { ...ROW.skills, hspu: "intermediate" } },
    { conditioning: { ...ROW.conditioning, "2k_row": "7:25" } },
    { bodyweight: 195 },
    { age: 42 },
  ]) {
    assert(await ev.intakeMark(ev.evaluationIntakeFromProfile({ ...ROW, ...changed })) !== mark, JSON.stringify(changed));
  }
});

Deno.test("an internal field name or a promise about the program is counted; plain coaching is not", () => {
  assertEquals(ev.proseProblems(ev.evaluationTexts(FIVE)), []);
  assertEquals(ev.proseProblems(["Your bench_to_bodyweight is well below."]).length, 1);
  assertEquals(ev.proseProblems(["Your program will build your press."]).length, 1);
  assertEquals(ev.proseProblems(["We'll test your 5k row."]).length, 1);
});

Deno.test("a reply that is not five parts is named", () => {
  assertEquals(ev.evaluationShapeProblems(FIVE), []);
  assert(ev.evaluationShapeProblems({ ...FIVE, strengths: "one" }).length === 1);
  assert(ev.evaluationShapeProblems({ ...FIVE, weaknesses_and_priorities: [] }).length === 1);
  assert(ev.evaluationShapeProblems({ headline_takeaway: "x" }).length >= 4);
});

Deno.test("the evaluation is one call, written from the bundle, and returns the five parts", async () => {
  const claude = stubClaude([FIVE], "emit_evaluation");
  try {
    const out = await ev.generateEvaluation(PAYLOAD);
    assertEquals(out, FIVE);
    assertEquals(claude.sent.length, 1);
    assertEquals(claude.sent[0].tool_choice, { type: "tool", name: "emit_evaluation" });
    assertEquals(claude.sent[0].messages[0].content, PAYLOAD.text);
    assertEquals(claude.sent[0].system, ev.EVALUATION_SYSTEM_PROMPT);
  } finally {
    claude.restore();
  }
});

Deno.test("an evaluation that shows the athlete a field name is sent back once, and the second reply is used", async () => {
  const bad = { ...FIVE, headline_takeaway: "Your bench_to_bodyweight is the clearest gap." };
  const claude = stubClaude([bad, FIVE], "emit_evaluation");
  try {
    const out = await ev.generateEvaluation(PAYLOAD);
    assertEquals(out.headline_takeaway, FIVE.headline_takeaway);
    assertEquals(claude.sent.length, 2);
    assert(claude.sent[1].messages[0].content.startsWith("YOUR PREVIOUS REPLY WAS SENT BACK."));
    assert(claude.sent[1].messages[0].content.includes("bench_to_bodyweight"));
  } finally {
    claude.restore();
  }
});

// ── No AI month in review is written any more (founder, 2026-12-08) ─────────

Deno.test("nothing writes an AI month in review any more, and nothing removes or reveals a saved one", () => {
  let exists = true;
  try { Deno.statSync(new URL("./month-review.ts", import.meta.url)); } catch { exists = false; }
  assertEquals(exists, false, "month-review.ts");
  for (const f of ["../generate-program-v3/index.ts", "../generate-next-month/index.ts", "../profile-analysis/index.ts", "../metcon-dry-run/index.ts", "./evaluation.ts"]) {
    const src = read(f);
    for (const gone of ["askForMonthReview", "writeMonthReview", "generateMonthReview", "MONTH_REVIEW_SYSTEM_PROMPT", "emit_month_review", "month_review", 'from("training_evaluations")']) {
      assert(!src.includes(gone), `${f} still has ${gone}`);
    }
  }
});

// ── No coach state anywhere it used to be made or read ───────────────────────

Deno.test("nothing makes, saves or reads a coach state any more", () => {
  for (const gone of ["generate-coach-state.ts", "persist-coach-state.ts", "coach-state-audits.ts", "coach-state-prompt.ts"]) {
    let exists = true;
    try { Deno.statSync(new URL(`./${gone}`, import.meta.url)); } catch { exists = false; }
    assertEquals(exists, false, gone);
  }
  for (const f of ["../generate-program-v3/index.ts", "../profile-analysis/index.ts", "../profile-analysis-v2/index.ts", "../chat/index.ts", "../workout-review/index.ts", "./evaluation.ts"]) {
    const src = read(f);
    for (const gone of ["generateAndPersistCoachState", "persistCoachState", 'from("coach_states")', "evaluationFromCoachState", "renderEvaluationForCoach("]) {
      assert(!src.includes(gone), `${f} still has ${gone}`);
    }
  }
  // Both evaluation functions write the five parts straight from the bundle.
  assert(read("../profile-analysis-v2/index.ts").includes("const evaluation = await generateEvaluation(await loadEvaluationIntake(supa, targetUserId));"));
  assert(read("../profile-analysis/index.ts").includes("await evaluationForRun(supa, userId, { monthNumber, evalId })"));
  assert(read("../profile-analysis/index.ts").includes("intake_mark: mark"));
});

Deno.test("the evaluation a coach is shown is the latest one the member has been shown", () => {
  const record = read("./member-record.ts");
  const pull = record.slice(record.indexOf("export async function pullShownEvaluation("), record.indexOf("/** The member's latest evaluations"));
  for (const filter of ['.eq("status", "complete")', '.eq("visible", true)', 'if (since) query = query.gt("created_at", since);', '.order("created_at", { ascending: false }).limit(1)']) {
    assert(pull.includes(filter), filter);
  }
});

Deno.test("the dry run writes an evaluation with the real call and saves nothing", () => {
  const dry = read("../metcon-dry-run/index.ts");
  assert(dry.includes('"member_file", "evaluation", "review"];'));
  const step = dry.slice(dry.indexOf('if (step === "evaluation") {'), dry.indexOf("// ── One day, changed by the program's day writer"));
  assert(step.includes("const intake = await loadEvaluationIntake(supa, userId);"));
  assert(step.includes("await generateEvaluation(intake,") && step.includes("given: intake,"));
  for (const write of [".insert(", ".update(", ".upsert(", ".delete("]) assert(!step.includes(write), write);
});

Deno.test("what a reply was sent back for is reported to the caller", async () => {
  const bad = { ...FIVE, headline_takeaway: "Your program will fix your bench." };
  const claude = stubClaude([bad, FIVE], "emit_evaluation");
  try {
    let told: string[] = [];
    await ev.generateEvaluation(PAYLOAD, (problems) => { told = problems; });
    assertEquals(told.length, 1);
    assert(told[0].includes("promises what the program will do"));
  } finally {
    claude.restore();
  }
});

Deno.test("a new month uses the last evaluation again when the intake is unchanged, and writes fresh when it changed", async () => {
  const { evaluationForRun } = await import("./evaluation-run.ts");
  const mark = await ev.intakeMark(ev.evaluationIntakeFromProfile({ ...ROW, lifts: { back_squat: 300 } }));
  const OLD = { ...FIVE, headline_takeaway: "Last month's evaluation." };
  let calls = 0;
  const deps = (last: Any, lifts: Any = { back_squat: 300 }): Any => ({
    loadIntake: () => Promise.resolve(ev.evaluationIntakeFromProfile({ ...ROW, lifts })),
    generate: () => { calls++; return Promise.resolve(FIVE); },
    last: () => (last instanceof Error ? Promise.reject(last) : Promise.resolve(last)),
  });
  const saved = { structured: OLD, analysis: "OLD TEXT", mark };

  // Unchanged: reused, no AI call, and the mark is carried forward.
  let run = await evaluationForRun({} as Any, "u", { monthNumber: 2, evalId: "e" }, deps(saved));
  assertEquals([run.reused, run.evaluation, run.analysis, run.mark, calls], [true, OLD, "OLD TEXT", mark, 0]);

  // Changed intake: fresh.
  run = await evaluationForRun({} as Any, "u", { monthNumber: 2, evalId: "e" }, deps(saved, { back_squat: 320 }));
  assertEquals([run.reused, run.evaluation, calls], [false, FIVE, 1]);
  assert(run.mark !== mark && run.analysis.includes(FIVE.headline_takeaway));

  // A first evaluation is always fresh, even if an identical one is on file.
  run = await evaluationForRun({} as Any, "u", { monthNumber: 1, evalId: "e" }, deps(saved));
  assertEquals([run.reused, calls], [false, 2]);

  // No earlier evaluation, one saved before marks existed, or one that cannot be read: fresh.
  for (const last of [null, { ...saved, mark: null }, new Error("read failed")]) {
    run = await evaluationForRun({} as Any, "u", { monthNumber: 3, evalId: "e" }, deps(last));
    assertEquals(run.reused, false);
  }
  assertEquals(calls, 5);
});

Deno.test("the instructions point whole-sheet and group claims about skills at the counts, and define the ambiguous skill names", () => {
  const p = ev.EVALUATION_SYSTEM_PROMPT;
  assert(p.includes("The skills are listed one line per rating") && p.includes("never count the skills yourself"));
  assert(p.includes("OR ABOUT A GROUP OF THEM") && p.includes("MUST MATCH the skill lists in THEIR PROFILE"));
  assert(p.includes("ONLY when the lists show no other skill at that rating or below it"));
  assert(!p.includes("athlete_model") && !p.includes("JSON"));
  // Names and levels are written as the intake form writes them; the
  // meanings of the three ambiguous names are for the AI's understanding only.
  assert(p.includes("use the intake form's name for that skill, EXACTLY as it is here: Muscle-Ups, Bar Muscle-Ups,"));
  assert(p.includes("Write every level EXACTLY as one of the form's four: None, Beginner, Intermediate, Advanced."));
  assert(p.includes("these words do NOT go in what you write"));
  assert(p.includes('"HSPU" is done with a kip, back to the wall. It is not freestanding.'));
  assert(p.includes('"Muscle-Ups" is done with a kip, on the rings.'));
  assert(p.includes('"Wall-Facing HSPU" is done chest to the wall.'));
  assert(!p.includes("unrated"));
  assert(p.includes('A skill marked "none" is treated as one they do not have: never call it blank, unanswered or untested.'));
  assert(!p.includes("A skill left blank"));
  // The bike tests are calories.
  assert(p.includes("are CALORIES done in that time on an air bike, not times"));
  // The founder's scale is on the bike line in the member's text, not here (2026-12-10).
  assert(!p.includes("around 0.9 is good"));
  assert(p.includes('The "10 min bike calories ÷ bodyweight" line says on the line itself what it is and how coaches read it.'));
  assert(p.includes("their own absolute standards. A proportion accuses"));
  // Lift-to-bodyweight comparisons stay; remarks on bodyweight or size do not.
  assert(p.includes("NEVER comment on the athlete's bodyweight, height, size or build itself"));
  assert(p.includes("those comparisons are yours to use"));
});

Deno.test("an athlete with nothing to name gets an empty strengths list, and the text leaves that part out", async () => {
  // The form the AI fills in no longer demands a strength.
  const strengths: Any = ev.EMIT_EVALUATION_TOOL.input_schema.properties.strengths;
  assert(!("minItems" in strengths));
  assert(ev.EVALUATION_SYSTEM_PROMPT.includes("emit strengths as an EMPTY list"));
  const none = { ...FIVE, strengths: [] };
  assertEquals(ev.evaluationShapeProblems(none), []);
  const claude = stubClaude([none], "emit_evaluation");
  try {
    const out = await ev.generateEvaluation(ev.evaluationIntakeFromProfile(null));
    assertEquals(out.strengths, []);
    assertEquals(claude.sent.length, 1);
    const text = ev.evaluationAsText(out);
    assert(!text.includes("Strengths") && text.includes("**Weaknesses & Priorities**"));
  } finally {
    claude.restore();
  }
  // A coach reading it is shown no empty heading either.
  assert(!ev.renderSavedEvaluationForCoach({ structured: none, analysis: null, created_at: null }).includes("Strengths:"));
});

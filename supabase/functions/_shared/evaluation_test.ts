import { assert, assertEquals } from "jsr:@std/assert";

Deno.env.set("ANTHROPIC_API_KEY", "test-key");
const ev = await import("./evaluation.ts");
const { writeMonthReview } = await import("./month-review.ts");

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
const PAYLOAD: Any = {
  training_context: { days_per_week: 4 },
  athlete_model: { version: 3 },
  signature_profile: null,
  engine_training: null,
  previous_cycle: null,
};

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
  assertEquals(fromSaved, "\n\nTHE ATHLETE'S EVALUATION (the text they were shown on their profile. It is an ASSESSMENT of where they stand, NOT the plan their program follows: their program's lifts and skills are planned from their goal and their own numbers. Use it to answer questions about the evaluation; never present it as what their program is built around):\nHeadline: Your pressing is the clearest gap.\nStrengths:\n  - Your squat is strong for your bodyweight.\nWeaknesses it named:\n  - Your bench press is light for your bodyweight.\n  - Your 5k fades against your mile.\nAnalysis: You are a strong squatter whose upper body has not kept up. You are a strong squatter whose upper body has not kept up. You are a strong squatter whose upper body has not kept up. You are a strong squatter whose upper body has not kept up.\nWhat it recommended:\n  - Your pressing needs steady heavy work.\n  - Your aerobic base needs longer efforts.");
  for (const gone of ["Priorities (ranked)", "ADJUSTMENT RULES", "re-litigate", "Recovery stance", "Strength emphasis", "Deliberately set aside", "work WITHIN this plan", "profile bans"]) {
    assert(!fromSaved.includes(gone), `still says "${gone}"`);
  }
  assert(fromSaved.includes("NOT the plan their program follows"));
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
    assert(!ev.ENGINE_EVALUATION_ADDENDUM.includes(gone), `the Engine add-on still says "${gone}"`);
  }
  // The rules about reading the facts and writing to the athlete are kept.
  for (const kept of ["DO NOT RECOMPUTE THEM", "HOW SURE YOU CAN BE", "MIXED-MODAL SILENCE", "TOTALIZING CLAIMS MUST BE LITERALLY TRUE", "DESCRIBE, NEVER PROMISE", "SECOND PERSON THROUGHOUT", "PLAIN LANGUAGE"]) {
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

Deno.test("the evaluation is given tier 1, tier 2 and figures computed from them, and nothing else", () => {
  const intake: Any = ev.evaluationIntakeFromProfile(ROW);
  // An explicit list: these keys and no others.
  assertEquals(Object.keys(intake).sort(), ["athlete_model", "basics", "conditioning", "lifts", "skills"]);
  assertEquals(intake.basics, { age: 41, height: 70, bodyweight: 200, gender: "male", units: "lbs" });
  assertEquals([intake.lifts.back_squat, intake.lifts.front_squat], [300, null]);
  assertEquals(Object.keys(intake.lifts).length, 14);
  assertEquals(Object.keys(intake.skills).length, 20);
  assertEquals([intake.skills["Strict Pull-Ups"], intake.skills["Pistols"]], ["Advanced", "None"]);
  assertEquals(Object.keys(intake.conditioning).length, 7);
  assertEquals([intake.conditioning["2k_row"], intake.conditioning["5k_run"]], ["7:30", null]);
  // Computed by code from those alone.
  assertEquals(Object.keys(intake.athlete_model).sort(), ["capabilities", "derived_metrics", "normative", "ranked_by_position", "recovery_class", "skill_summary", "strength_ratios"]);
  assertEquals(intake.athlete_model.strength_ratios.back_squat_to_bodyweight, 1.5);
  assertEquals(intake.athlete_model.recovery_class, "masters_40");
  assert(typeof intake.athlete_model.derived_metrics.row_2k_to_5k_retention === "number");
  assertEquals(intake.athlete_model.derived_metrics.strict_pulling_ahead_of_dynamic, true);
  assert(typeof intake.athlete_model.normative.bench_to_bodyweight.target_estimate === "number");
  assertEquals(intake.athlete_model.capabilities.back_squat, { value: 300, source: "self_reported", confidence: "low" });
  // The skill sheet is counted by code: the AI reads the totals, it does not tally.
  const sum = intake.athlete_model.skill_summary;
  assertEquals(sum.counts, { Advanced: 1, Intermediate: 0, Beginner: 2, None: 17 });
  assertEquals(sum.by_level.Advanced, ["Strict Pull-Ups"]);
  assertEquals(sum.by_level.Beginner.sort(), ["HSPU", "Kipping Pull-Ups"]);
  assertEquals(Object.values(sum.counts).reduce((a: number, b: number) => a + b, 0), 20);
  // Nothing from step 3, competition, or anything else on the row.
  const text = JSON.stringify(intake);
  for (const gone of ["SEMIFINALS", "LEFT KNEE", "COMP-123", "LIKES VARIANCE", "days_per_week", "session_length", "equipment", "sled", "goal", "injur", "competition", '"self_report"', "outside_training", "logged_", "training_fingerprint", "signature", "self_perception", "as_of", "created_at", "version"]) {
    assert(!text.includes(gone), `the evaluation is still given "${gone}"`);
  }
  // A blank stays a blank: no defaults are filled in.
  const empty: Any = ev.evaluationIntakeFromProfile(null);
  assertEquals(empty.basics, { age: null, height: null, bodyweight: null, gender: null, units: null });
  // Skills are the one exception: the form shows a blank skill as None.
  assertEquals(empty.athlete_model.skill_summary.counts, { Advanced: 0, Intermediate: 0, Beginner: 0, None: 20 });
  assert(!JSON.stringify(empty).includes("unrated"));
});

Deno.test("the AI is sent that intake and the plain instructions, with no add-ons", async () => {
  const claude = stubClaude([FIVE], "emit_evaluation");
  try {
    await ev.generateEvaluation(ev.evaluationIntakeFromProfile(ROW));
    const sent = claude.sent[0].messages[0].content;
    assert(sent.includes('"back_squat": 300') && sent.includes("Strict Pull-Ups"));
    for (const gone of ["SEMIFINALS", "LEFT KNEE", "COMP-123", "LIKES VARIANCE", "equipment", "days_per_week"]) assert(!sent.includes(gone), gone);
    assertEquals(claude.sent[0].system, ev.EVALUATION_SYSTEM_PROMPT);
  } finally {
    claude.restore();
  }
});

Deno.test("the instructions say what the evaluation reads, and do not name what it is not given", () => {
  const p = ev.EVALUATION_SYSTEM_PROMPT;
  // No list of forbidden topics: the evaluation is simply not given them
  // (founder, 2026-12-03: naming a topic invites comment on it).
  assert(!p.includes("YOU ARE NOT GIVEN"));
  for (const unnamed of ["equipment", "injur", "goal", "schedule", "competition"]) assert(!p.toLowerCase().includes(unnamed), unnamed);
  for (const gone of ["opportunity to set their goal", "NORTH STAR", "THE GOAL IS OPTIONAL", "coach_notes", "outside_training", "competition_movements", "logged_competition_results", "self_report", "training_context", "days_per_week", "sample_size", "SIGNATURE PROFILE", "TWO-DAY", "ENGINE TRAINING CONTEXT", "how it serves the stated goal"]) {
    assert(!p.includes(gone), `the evaluation's instructions still say "${gone}"`);
  }
  // The month in review still reads the training.
  assert(ev.MONTH_REVIEW_SYSTEM_PROMPT.includes("outside_training"));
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
    assert(claude.sent[0].messages[0].content.startsWith("ATHLETE PAYLOAD (JSON):"));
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

Deno.test("no finished cycle, no month in review: the AI is not called", async () => {
  const claude = stubClaude([{ month_in_review: "x".repeat(300) }], "emit_month_review");
  try {
    assertEquals(await ev.generateMonthReview(PAYLOAD), null);
    assertEquals(claude.sent.length, 0);
    const review = await ev.generateMonthReview({ ...PAYLOAD, previous_cycle: { sessions: 12 } });
    assertEquals(review, "x".repeat(300));
    assertEquals(claude.sent.length, 1);
    assert(claude.sent[0].system.startsWith("You are an expert CrossFit coach writing a MONTH IN REVIEW"));
    assert(claude.sent[0].system.includes("Review what happened; do not describe what the coming program will do."));
  } finally {
    claude.restore();
  }
});

// ── Saving the month in review ───────────────────────────────────────────────

/** training_evaluations in memory, with the filters the writer uses. */
function reviewsDb(rows: Any[] = []) {
  const table = { rows };
  const supa: Any = {
    from(name: string) {
      if (name !== "training_evaluations") {
        // The archive date read: this member was never archived.
        const q: Any = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve({ data: null, error: null }) };
        return q;
      }
      const filters: Array<(r: Any) => boolean> = [];
      let action: "select" | "update" | "delete" = "select";
      let patch: Any = null;
      const q: Any = {
        select: () => q,
        update: (p: Any) => { action = "update"; patch = p; return q; },
        delete: () => { action = "delete"; return q; },
        insert: (row: Any) => { table.rows.push({ ...row, created_at: `2026-12-0${table.rows.length + 1}T00:00:00Z` }); return Promise.resolve({ error: null }); },
        eq: (c: string, v: Any) => { filters.push((r) => r[c] === v); return q; },
        gt: (c: string, v: Any) => { filters.push((r) => r[c] > v); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: () => Promise.resolve({ data: table.rows.filter((r) => filters.every((f) => f(r))).at(-1) ?? null, error: null }),
        then: (ok: Any) => {
          const hit = (r: Any) => filters.every((f) => f(r));
          if (action === "update") table.rows.filter(hit).forEach((r) => Object.assign(r, patch));
          if (action === "delete") table.rows = table.rows.filter((r) => !hit(r));
          return Promise.resolve({ error: null }).then(ok);
        },
      };
      return q;
    },
  };
  return { supa, table };
}
const deps = (review: string | null) => {
  const calls = { payload: 0, generate: 0 };
  return {
    calls,
    deps: {
      buildPayload: () => { calls.payload++; return Promise.resolve(PAYLOAD); },
      generate: () => { calls.generate++; return Promise.resolve(review); },
    },
  };
};

Deno.test("the review asked for at the start of a build is saved hidden, as that month's training evaluation", async () => {
  const { supa, table } = reviewsDb();
  const d = deps("You trained 12 sessions.");
  assertEquals(await writeMonthReview(supa, "u", { monthNumber: 3, programId: "P", visible: false, onlyIfMissing: false }, d.deps), "written");
  assertEquals(table.rows.length, 1);
  assertEquals({ ...table.rows[0], created_at: undefined }, { user_id: "u", analysis: "You trained 12 sessions.", month_number: 3, visible: false, program_id: "P", created_at: undefined });
});

Deno.test("asking twice leaves one review, and another month's review is not touched", async () => {
  const { supa, table } = reviewsDb([{ user_id: "u", month_number: 2, analysis: "month 2", visible: true, created_at: "2026-11-01T00:00:00Z" }]);
  const d = deps("month 3");
  await writeMonthReview(supa, "u", { monthNumber: 3, programId: null, visible: false, onlyIfMissing: false }, d.deps);
  await writeMonthReview(supa, "u", { monthNumber: 3, programId: null, visible: false, onlyIfMissing: false }, d.deps);
  assertEquals(table.rows.map((r) => r.analysis).sort(), ["month 2", "month 3"]);
});

Deno.test("the ask after the build writes nothing when a review is there, and reveals one that arrived late", async () => {
  const { supa, table } = reviewsDb([{ user_id: "u", month_number: 3, analysis: "late", visible: false, created_at: "2026-12-01T00:00:00Z" }]);
  const d = deps("should not be written");
  assertEquals(await writeMonthReview(supa, "u", { monthNumber: 3, programId: null, visible: true, onlyIfMissing: true }, d.deps), "exists");
  assertEquals(d.calls.generate, 0);
  assertEquals(table.rows, [{ user_id: "u", month_number: 3, analysis: "late", visible: true, created_at: "2026-12-01T00:00:00Z" }]);
});

Deno.test("the ask after the build fills a gap, visible", async () => {
  const { supa, table } = reviewsDb();
  const d = deps("written after the build");
  assertEquals(await writeMonthReview(supa, "u", { monthNumber: 3, programId: null, visible: true, onlyIfMissing: true }, d.deps), "written");
  assertEquals(table.rows[0].visible, true);
});

Deno.test("a review the member can already see is never hidden again by a slower ask", async () => {
  const { supa, table } = reviewsDb([{ user_id: "u", month_number: 3, analysis: "shown", visible: true, created_at: "2026-12-01T00:00:00Z" }]);
  const d = deps("the first ask, finishing late");
  await writeMonthReview(supa, "u", { monthNumber: 3, programId: null, visible: false, onlyIfMissing: false }, d.deps);
  assertEquals(table.rows.length, 1);
  assertEquals(table.rows[0].visible, true);
});

Deno.test("a member with no finished cycle gets no review and nothing is saved", async () => {
  const { supa, table } = reviewsDb();
  const d = deps(null);
  assertEquals(await writeMonthReview(supa, "u", { monthNumber: 1, programId: null, visible: false, onlyIfMissing: false }, d.deps), "no_cycle");
  assertEquals(table.rows.length, 0);
});

// ── No coach state anywhere it used to be made or read ───────────────────────

Deno.test("nothing makes, saves or reads a coach state any more", () => {
  for (const gone of ["generate-coach-state.ts", "persist-coach-state.ts", "coach-state-audits.ts", "coach-state-prompt.ts"]) {
    let exists = true;
    try { Deno.statSync(new URL(`./${gone}`, import.meta.url)); } catch { exists = false; }
    assertEquals(exists, false, gone);
  }
  for (const f of ["../generate-program-v3/index.ts", "../profile-analysis/index.ts", "../profile-analysis-v2/index.ts", "../chat/index.ts", "../workout-review/index.ts", "./evaluation.ts", "./month-review.ts"]) {
    const src = read(f);
    for (const gone of ["generateAndPersistCoachState", "persistCoachState", 'from("coach_states")', "evaluationFromCoachState", "renderEvaluationForCoach("]) {
      assert(!src.includes(gone), `${f} still has ${gone}`);
    }
  }
  // Both evaluation functions write the five parts straight from the bundle.
  assert(read("../profile-analysis-v2/index.ts").includes("const evaluation = await generateEvaluation(await loadEvaluationIntake(supa, targetUserId));"));
  assert(read("../profile-analysis/index.ts").includes("await evaluationForRun(supa, userId, { monthNumber, evalId })"));
  assert(read("../profile-analysis/index.ts").includes("intake_mark: mark"));
  // The month in review is asked for by service calls only.
  const pa = read("../profile-analysis/index.ts");
  assert(pa.indexOf("if (body?.month_review === true) {") > 0);
  assert(pa.indexOf("if (!isServiceCall) {", pa.indexOf("if (body?.month_review === true) {")) > 0);
});

Deno.test("the evaluation a coach is shown is the latest one the member has been shown", () => {
  const record = read("./member-record.ts");
  const pull = record.slice(record.indexOf("export async function pullShownEvaluation("), record.indexOf("/** The member's latest evaluations"));
  for (const filter of ['.eq("status", "complete")', '.eq("visible", true)', 'if (since) query = query.gt("created_at", since);', '.order("created_at", { ascending: false }).limit(1)']) {
    assert(pull.includes(filter), filter);
  }
});

Deno.test("the dry run writes an evaluation and a month in review with the real calls and saves nothing", () => {
  const dry = read("../metcon-dry-run/index.ts");
  assert(dry.includes('"member_file", "evaluation", "month_review", "review"];'));
  const step = dry.slice(dry.indexOf('if (step === "evaluation" || step === "month_review") {'), dry.indexOf("// ── One day, changed by the program's day writer"));
  assert(step.includes("const payload = await buildWriterPayload(supa, userId, { readOnly: true });"));
  assert(step.includes("const intake = await loadEvaluationIntake(supa, userId);"));
  assert(step.includes("await generateEvaluation(intake,") && step.includes("given: intake,"));
  assert(step.includes("await generateMonthReview(payload,"));
  assert(step.includes("if (!hasCycleToReview(payload)) {"));
  for (const write of [".insert(", ".update(", ".upsert(", ".delete(", "writeMonthReview("]) assert(!step.includes(write), write);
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

Deno.test("the month in review is told to quote hit rates as given and make no sweeping claim that is not literally true", () => {
  const p = ev.MONTH_REVIEW_SYSTEM_PROMPT;
  assert(p.includes("HIT RATES AND SWEEPING CLAIMS MUST BE LITERALLY TRUE"));
  assert(p.includes("A hit rate is quoted as given") && p.includes("any lift below 100% is an exception too"));
});

Deno.test("the instructions point whole-sheet and group claims about skills at the counts, and define the ambiguous skill names", () => {
  const p = ev.EVALUATION_SYSTEM_PROMPT;
  assert(p.includes("athlete_model.skill_summary = the skill sheet ALREADY COUNTED"));
  assert(p.includes("OR ABOUT A GROUP OF THEM") && p.includes("MUST MATCH athlete_model.skill_summary"));
  assert(p.includes('ONLY when by_level shows no other skill at that level or below it'));
  // Names and levels are written as the intake form writes them; the
  // meanings of the three ambiguous names are for the AI's understanding only.
  assert(p.includes("Write every skill name EXACTLY as it appears in the skills list"));
  assert(p.includes("Write every level EXACTLY as one of the form's four: None, Beginner, Intermediate, Advanced."));
  assert(p.includes("these words do NOT go in what you write"));
  assert(p.includes('"HSPU" is done with a kip, back to the wall. It is not freestanding.'));
  assert(p.includes('"Muscle-Ups" is done with a kip, on the rings.'));
  assert(p.includes('"Wall-Facing HSPU" is done chest to the wall.'));
  assert(!p.includes("unrated"));
  // A blank or unknown rating counts as None, as the form shows it.
  assertEquals(ev.skillSummary({ A: "advanced", B: "none", C: null, D: "bogus" }).counts, { Advanced: 1, Intermediate: 0, Beginner: 0, None: 3 });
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

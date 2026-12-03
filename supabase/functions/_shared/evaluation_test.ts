import { assert, assertEquals } from "jsr:@std/assert";

Deno.env.set("ANTHROPIC_API_KEY", "test-key");
const ev = await import("./evaluation.ts");
const { renderEvaluationForCoach } = await import("./coach-state.ts");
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

Deno.test("a coach is shown the saved evaluation as the same text it was shown from the coach state", () => {
  const coachState: Any = {
    headline: FIVE.headline_takeaway,
    summary: FIVE.detailed_analysis,
    maintain: FIVE.strengths.map((s) => ({ athlete_facing_rationale: s })),
    priorities: FIVE.weaknesses_and_priorities.map((w, i) => ({ rank: i + 1, athlete_facing_rationale: w, recommended_action: FIVE.recommendations[i] })),
  };
  const fromSaved = ev.renderSavedEvaluationForCoach({ structured: FIVE, analysis: ev.evaluationAsText(FIVE), created_at: "2026-12-01T00:00:00Z" });
  assertEquals(fromSaved, renderEvaluationForCoach(coachState));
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
    assert(!ev.SIGNATURE_PROFILE_EVALUATION_ADDENDUM.includes(gone), `the signature add-on still says "${gone}"`);
    assert(!ev.ENGINE_EVALUATION_ADDENDUM.includes(gone), `the Engine add-on still says "${gone}"`);
  }
  // The rules about reading the facts and writing to the athlete are kept.
  for (const kept of ["DO NOT RECOMPUTE THEM", "WEIGH EVIDENCE BY CONFIDENCE", "MIXED-MODAL SILENCE", "TOTALIZING CLAIMS MUST BE LITERALLY TRUE", "DESCRIBE, NEVER PROMISE", "SECOND PERSON THROUGHOUT", "PLAIN LANGUAGE"]) {
    assert(p.includes(kept), kept);
  }
});

Deno.test("the add-ons ride only with what the member's bundle carries", () => {
  assertEquals(ev.evaluationSystemPrompt(PAYLOAD), ev.EVALUATION_SYSTEM_PROMPT);
  const all = ev.evaluationSystemPrompt({ ...PAYLOAD, signature_profile: {}, engine_training: {}, training_context: { days_per_week: 2 } });
  assert(all.includes("SIGNATURE PROFILE") && all.includes("TWO-DAY SCHEDULE"));
  // Engine sessions are training logs: the evaluation is never told about them.
  assert(!all.includes("ENGINE TRAINING CONTEXT"));
});

Deno.test("the evaluation is given the intake only: no requests, no logs, no last cycle, no earlier evaluations", async () => {
  const whole = {
    ...PAYLOAD,
    lifts: { back_squat: 300 },
    equipment: { ghd: false, sled: true },
    vocabulary: ["SLED PUSH"],
    vocabulary_by_block: { strength: ["SLED DRAG"] },
    training_context: { days_per_week: 5, goal_text: "a 60 minute 10k", coach_notes: ["more squats please"], injuries_constraints_text: "left knee" },
    athlete_model: { capabilities: { back_squat: 300 }, self_report: { freeform_notes: "likes variance" }, outside_training: { total_count: 9 }, training_fingerprint: { sessions_logged: 8 } },
    competition: { competition_summary: { seasons: 3 } },
    performance_grid: { competition: { grid: [], skill_cost: [], scored: 4 }, training: { grid: [], skill_cost: [], scored: 2 } },
    engine_training: { sessions: 6 },
    previous_cycle: { program_name: "LAST CYCLE" },
    profile_evaluation: "EARLIER EVALUATION",
    training_evaluation: "EARLIER MONTH REVIEW",
  };
  const intake = ev.intakeForEvaluation(whole);
  // Kept: the profile, the goal when there is one, injuries, intake answers, competition.
  assertEquals(intake.lifts, { back_squat: 300 });
  assertEquals(intake.training_context, { days_per_week: 5, goal_text: "a 60 minute 10k", injuries_constraints_text: "left knee" });
  assertEquals(intake.athlete_model.self_report, { freeform_notes: "likes variance" });
  assertEquals(intake.competition, { competition_summary: { seasons: 3 } });
  assertEquals(intake.performance_grid, { competition: { grid: [], skill_cost: [], scored: 4 }, training: null });
  // Gone.
  assertEquals([intake.equipment, intake.vocabulary, intake.vocabulary_by_block], [{}, [], null]);
  assertEquals(intake.athlete_model.outside_training, null);
  assert(!("training_fingerprint" in intake.athlete_model));
  assertEquals([intake.engine_training, intake.previous_cycle, intake.profile_evaluation, intake.training_evaluation], [null, null, null, null]);
  assertEquals(ev.intakeForEvaluation({ ...whole, performance_grid: { competition: null, training: { scored: 2 } } }).performance_grid, null);
  // And that is what the AI is actually sent; the whole bundle is not changed.
  const claude = stubClaude([FIVE], "emit_evaluation");
  try {
    await ev.generateEvaluation(whole);
    const sent = claude.sent[0].messages[0].content;
    for (const gone of ["more squats please", "LAST CYCLE", "EARLIER EVALUATION", "EARLIER MONTH REVIEW", "sessions_logged", "total_count", "ghd", "SLED PUSH", "SLED DRAG"]) assert(!sent.includes(gone), gone);
    assert(sent.includes("a 60 minute 10k") && sent.includes("left knee"));
    assert(!claude.sent[0].system.includes("ENGINE TRAINING CONTEXT"));
  } finally {
    claude.restore();
  }
  assertEquals(whole.training_context.coach_notes, ["more squats please"]);
});

Deno.test("the evaluation's instructions: the goal is optional, and nothing is said about setting one later", () => {
  const p = ev.EVALUATION_SYSTEM_PROMPT;
  assert(p.includes("THE GOAL IS OPTIONAL"));
  assert(p.includes("You are NOT given the athlete's equipment"));
  assert(p.includes("never tell the athlete they will set one later"));
  for (const gone of ["opportunity to set their goal", "NORTH STAR", "coach_notes", "outside_training", "how it serves the stated goal"]) assert(!p.includes(gone), gone);
  // The month in review still reads the training.
  assert(ev.MONTH_REVIEW_SYSTEM_PROMPT.includes("outside_training"));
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
  assert(read("../profile-analysis-v2/index.ts").includes("const evaluation = await generateEvaluation(payload);"));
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
  assert(dry.includes('"member_file", "evaluation", "month_review"];'));
  const step = dry.slice(dry.indexOf('if (step === "evaluation" || step === "month_review") {'), dry.indexOf("// ── One day, changed by the program's day writer"));
  assert(step.includes("const payload = await buildWriterPayload(supa, userId, { readOnly: true });"));
  assert(step.includes("await generateEvaluation(payload,"));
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

Deno.test("the intake mark changes with the intake and not with what the evaluation is never given", async () => {
  const base = { ...PAYLOAD, lifts: { back_squat: 300 }, training_context: { days_per_week: 4, goal_text: null, coach_notes: [] }, athlete_model: { version: 3, created_at: "2026-11-01", capabilities: { back_squat: 300 } }, vocabulary: ["a"], rag: "" };
  const mark = await ev.intakeMark(base);
  assertEquals(mark.length, 64);
  // Same member, a month of training later: logs, last cycle, requests, a new fact-sheet version, a longer movement list.
  const later = {
    ...base,
    training_context: { coach_notes: ["more squats"], goal_text: null, days_per_week: 4 },
    athlete_model: { capabilities: { back_squat: 300 }, version: 9, created_at: "2026-12-01", outside_training: { total_count: 4 }, training_fingerprint: { sessions_logged: 20 } },
    previous_cycle: { program_name: "x" }, engine_training: { sessions: 3 }, vocabulary: ["a", "b"], training_evaluation: "t", profile_evaluation: "p",
    performance_grid: { competition: null, training: { scored: 5 } },
  };
  assertEquals(await ev.intakeMark(later), mark);
  // The intake itself changing: a lift, a goal, an injury, competition history.
  assertEquals(await ev.intakeMark({ ...base, equipment: { sled: true } }), mark);
  assert(await ev.intakeMark({ ...base, lifts: { back_squat: 305 } }) !== mark);
  assert(await ev.intakeMark({ ...base, training_context: { ...base.training_context, goal_text: "a 10k" } }) !== mark);
  assert(await ev.intakeMark({ ...base, training_context: { ...base.training_context, injuries_constraints_text: "knee" } }) !== mark);
  assert(await ev.intakeMark({ ...base, competition: { competition_summary: { seasons: 1 } } }) !== mark);
});

Deno.test("a new month uses the last evaluation again when the intake is unchanged, and writes fresh when it changed", async () => {
  const { evaluationForRun } = await import("./evaluation-run.ts");
  const payload = { ...PAYLOAD, lifts: { back_squat: 300 } };
  const mark = await ev.intakeMark(payload);
  const OLD = { ...FIVE, headline_takeaway: "Last month's evaluation." };
  let calls = 0;
  const deps = (last: Any, lifts = payload.lifts): Any => ({
    buildPayload: () => Promise.resolve({ ...payload, lifts }),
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

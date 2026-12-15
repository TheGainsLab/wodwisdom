// deno test supabase/functions/_shared/single-source_test.ts --no-check --allow-all
//
// ONE SOURCE (founder, 2026-12-09: "I just want one single source of
// information"). Everything an AI is told about a member is to come from the
// member's text (member-record-text.ts), each fact said once.
//
// How this checks it. A made-up member is given values that appear nowhere
// else: a bodyweight of 187.3, a back squat of 317, a goal reading "ZZ-GOAL".
// The real message each AI step would be sent is then built for that member,
// with no AI call, and every value is looked for in it. A value found OUTSIDE
// the member's text is a finding: it is being sent a second way.
//
// The findings are compared with a list written down here. That list is what
// is still to be fixed. It can only shrink: a new way of sending a member
// fact fails this test, and so does a fixed one until its line is removed.
// When the work is done the list is empty.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { computeMergedAvoidance, writerPayloadFromRecord } from "./build-writer-payload.ts";
import { buildComposerInputs } from "./compose-metcons.ts";
import { buildDayWriterMessage, dayWriterSystemPrompt } from "./day-writer.ts";
import { CROSSFIT_PACK } from "./domain-packs/crossfit/index.ts";
import { evaluationIntakeFromProfile, evaluationUserMessage } from "./evaluation.ts";
import { loadMemberRecord } from "./member-record.ts";
import { COACH_SECTIONS, memberTextFromRecord, sectionsText } from "./member-record-text.ts";
import { buildComposerUserMessage } from "./metcon-composer.ts";
import { memberProfileText } from "./profile-on-file.ts";
import { standingsText } from "./standings.ts";
import { plannerDocument, plannerInputFor } from "./planner-inputs.ts";
import { weekWriterSystemPrompt } from "./v2-system-prompt.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

// The planner and the week writer build their message inside the call. The
// key is read once when pipeline.ts loads; give that load a dummy and put the
// environment back.
const KEYS = ["ANTHROPIC_API_KEY_PIPELINE", "WEEK_FILL_MODEL"];
const before = KEYS.map((k) => Deno.env.get(k));
Deno.env.set("ANTHROPIC_API_KEY_PIPELINE", "test-key-not-real");
Deno.env.delete("WEEK_FILL_MODEL");
const { callSkeletonWriter, callWeekFill } = await import("./engine/pipeline.ts");
KEYS.forEach((k, i) => (before[i] == null ? Deno.env.delete(k) : Deno.env.set(k, before[i]!)));

/** A database that answers each table with the rows given. */
function db(tables: Record<string, unknown[]>) {
  const supa: Any = {
    from(table: string) {
      const answer = (one: boolean) => {
        const rows = tables[table] ?? [];
        return Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
      };
      let none = false;
      const q: Any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") return (ok: Any, bad: Any) => (none ? Promise.resolve({ data: [], error: null }) : answer(false)).then(ok, bad);
          if (prop === "maybeSingle" || prop === "single") return () => answer(true);
          if (prop === "not") return () => { none = true; return q; };
          return () => q;
        },
      });
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  return supa;
}

// ── The made-up member. Every value here is a marker. ──
const today = new Date().toISOString().slice(0, 10);
const PROFILE = {
  age: 47, gender: "female", units: "kg", height: 171.3, bodyweight: 87.3,
  lifts: {
    back_squat: 317, front_squat: 271, deadlift: 431, snatch: 163, clean_and_jerk: 211, overhead_squat: 149,
    press: 119, bench_press: 247, power_snatch: 139, power_clean: 181, clean: 213, jerk: 219, push_press: 157,
    // Asked on the form and left blank.
    push_jerk: null,
  },
  skills: { rope_climbs: "advanced", muscle_ups: "beginner", pistols: "none" },
  conditioning: { "2k_row": "7:03", "5k_row": "18:41", "1_mile_run": "6:37", "5k_run": "22:09", "1min_bike_cals": 29, "10min_bike_cals": 191 },
  days_per_week: 5, session_length_minutes: 73,
  goal: "ZZ-GOAL", injuries_constraints: "ZZ-INJURY",
  equipment: { rower: false },
  // The Engine (added 2026-12-15, with the lock): their program and where they are in it.
  engine_program_version: "main_4day", engine_current_day: 4, engine_months_unlocked: 2, engine_ai_sequencing: false,
};
const TABLES = {
  athlete_profiles: [PROFILE],
  coach_notes: [{ id: "n1", text: "ZZ-REQUEST", horizon: "until_removed", created_at: "2026-11-01T00:00:00Z", expires_at: null, week_num: null, consumed_engine_at: null, consumed_programming_at: null, program_id: null, month_number: null }],
  programs: [{ id: "P", name: "Program", program_version: "v3" }],
  // Month 1 is written and trained; the build is of month 2.
  program_workouts: [
    { id: "d1", week_num: 1, day_num: 1, workout_text: null, sort_order: 1, status: "written", month_number: 1 },
    { id: "d2", week_num: 1, day_num: 2, workout_text: null, sort_order: 2, status: "written", month_number: 1 },
  ],
  program_month_skeletons: [{ id: "s1", month_number: 1, skeleton: { weeks: [] }, composed_metcons: null, written_weeks: [], replan_count: 0, built_from: null }],
  program_blocks_v2: [{ id: "b1", program_workout_id: "d1", block_type: "strength", block_label: null, block_scheme: "5 x 5", time_cap_seconds: null, sort_order: 1 }],
  program_movements_v2: [{ block_id: "b1", movement: "Back Squat", sets: 5, reps: 5, rep_scheme: null, calories: null, weight: 143, weight_unit: "kg", rpe: null, time_seconds: null, distance: null, distance_unit: null, scaling_note: null, counts_toward: "back_squat", sort_order: 1 }],
  profiles: [{ timezone: "UTC" }],
  workout_logs: [{ id: "l1", source_id: "d1", workout_date: today, workout_text: "squats", workout_type: "strength", status: "completed" }],
  workout_log_blocks: [{ id: "lb1", log_id: "l1", workout_log_entries: [{ count: 1 }], block_type: "strength", block_label: "Strength", block_text: "Back Squat 5x5", score: null, rx: null, rpe: 7, capped: null, capped_reps: null, notes: "ZZ-LOGNOTE", sort_order: 1, performed_date: today }],
  workout_log_entries: [],
  // One Engine session, one time trial and the running average for that
  // session type. Each figure appears nowhere else in the fixture.
  engine_workout_sessions: [{ id: "es1", date: today, created_at: today + "T10:00:00Z", program_version: "main_4day", sequence_position: 3, program_day_number: 3, program_day: 3, day_type: "endurance", modality: "c2_row_erg", units: "meters", actual_pace: 238.7, target_pace: 244.1, total_output: 4774, performance_ratio: 0.978, perceived_exertion: 6, average_heart_rate: 151, peak_heart_rate: 169, workout_data: { total_work_time: 1200, intervals_completed: 1, total_intervals: 1 }, completed: true }],
  engine_time_trials: [{ id: "tt1", user_id: "u", date: today, created_at: today + "T09:00:00Z", modality: "c2_row_erg", units: "meters", total_output: 2613, calculated_rpm: 261.3, is_current: true, program_version: "main_4day" }],
  engine_user_performance_metrics: [{ day_type: "endurance", modality: "c2_row_erg", rolling_avg_ratio: 0.963, rolling_count: 5, learned_max_pace: 271.9 }],
  athlete_activities: [{ date: today, raw_text: "ran", workout_type: null, activity_type: "run", duration_minutes: 37, distance: null, distance_unit: null, calories: null, score: "ZZ-SCORE", rpe: 5, avg_hr: null, peak_hr: null, parsed: null, is_benchmark: false }],
  athlete_benchmarks: [],
  movements: [{ display_name: "Back Squat" }, { display_name: "Rope Climb" }],
};

/** Each fact about the member, and how to find it however it is written. */
function factsOf(doNotProgram: string[]): Array<[string, RegExp]> {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [
    ["age", /(?<![\d.])47(?![\d.]*\d)/g],
    ["sex", /\bfemale\b/g],
    ["bodyweight", /(?<![\d.])87\.3(?![\d.]*\d)/g],
    ["height", /(?<![\d.])171\.3(?![\d.]*\d)/g],
    ["weight unit, said as a statement", /Units: kg|weights (are )?in kg/gi],
    ["a max (back squat 317)", /(?<![\d.])317(?![\d.]*\d)/g],
    ["a max (snatch 163)", /(?<![\d.])163(?![\d.]*\d)/g],
    ["a skill rating (rope climbs: advanced)", /rope[_ ]climbs: advanced|Skills at advanced \(\d+\): [^\n]*rope climbs/gi],
    ["a conditioning time (2k row 7:03)", /7:03/g],
    ["bike calories (191)", /(?<![\d.])191(?![\d.]*\d)/g],
    ["goal, their words", /ZZ-GOAL/g],
    ["injury note, their words", /ZZ-INJURY/g],
    ["a saved request", /ZZ-REQUEST/g],
    ["days per week", /Days per week \(AI Programming\): 5|"days_per_week": 5/g],
    ["session length (73)", /(?<![\d.])73(?![\d.]*\d)/g],
    ["equipment they lack (rower)", /Rower[^\n:]*: NO|"rower":\s*false|do NOT have:[^\n]*rower/gi],
    ["a movement not to program", new RegExp(esc(doNotProgram[0] ?? "NO-SUCH-MOVEMENT"), "g")],
    ["last month's written weight (143)", /(?<![\d.])143(?![\d.]*\d)/g],
    ["a note they logged", /ZZ-LOGNOTE/g],
    ["an outside activity's score", /ZZ-SCORE/g],
    // The Engine (2026-12-15): what they did, what they were set, and what sets their targets.
    ["an Engine session's pace (238.7)", /(?<![\d.])238\.7(?![\d.]*\d)/g],
    ["an Engine session's target (244.1)", /(?<![\d.])244\.1(?![\d.]*\d)/g],
    ["an Engine session's output (4774)", /(?<![\d.])4774(?![\d.]*\d)/g],
    ["the time-trial pace in force (261.3)", /(?<![\d.])261\.3(?![\d.]*\d)/g],
    ["their Engine program (main_4day)", /main_4day/g],
    // Not entered by the member: worked out or listed by code.
    ["comparison lines", /against a standard of/g],
    ["the list of maxes not entered", /No max entered for/g],
    ["the last-month summary", /"logged_hit_rate"/g],
    ["Engine minutes in each zone", /minutes in zone/g],
  ];
}

const count = (text: string, re: RegExp) => [...text.matchAll(new RegExp(re.source, re.flags))].length;

/** What is sent about the member beside their text, one line per fact. */
function findings(reader: string, message: string, memberText: string[], facts: Array<[string, RegExp]>): string[] {
  const out: string[] = [];
  // Only a piece of the member's text that is in the message, word for word, counts.
  const sent = memberText.filter((piece) => piece.trim() !== "" && message.includes(piece));
  for (const [fact, re] of facts) {
    const total = count(message, re);
    const inside = sent.reduce((n, piece) => n + count(piece, re), 0);
    const outside = total - inside;
    if (outside > 0) out.push(`${reader}: ${fact} — ${inside === 0 ? "ONLY outside the member's text" : "repeated outside the member's text"} (${outside}x)`);
  }
  return out;
}

/** Run a call that asks the model, and hand back the message it sent. */
async function messageSentBy(toolName: string, run: () => Promise<unknown>): Promise<string> {
  const realFetch = globalThis.fetch;
  let sent = "";
  globalThis.fetch = ((_url: Any, init: Any) => {
    const body = JSON.parse(init.body);
    sent = body.messages[0].content as string;
    return Promise.resolve(new Response(JSON.stringify({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: toolName, input: { month_plan: {}, weeks: [], week_num: 1, days: [] } }] }), { status: 200 }));
  }) as Any;
  try { await run(); } catch { /* only the message is wanted */ } finally { globalThis.fetch = realFetch; }
  return sent;
}

/** Every finding, for every AI step whose message can be built here. */
async function allFindings(): Promise<{ found: string[]; messages: Record<string, string> }> {
  const record = await loadMemberRecord(db(TABLES), "u", { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS });
  const file = memberTextFromRecord(record);
  const memberText = file.text;
  const { payload: built } = writerPayloadFromRecord(record, { monthNumber: 2 });
  const payload: Any = { ...built, engine_active: true };
  const facts = factsOf(computeMergedAvoidance(PROFILE as Any).injuries_structured.do_not_program);
  const messages: Record<string, string> = {};

  // The planner.
  const tdi = plannerInputFor(payload);
  messages.planner = await messageSentBy("emit_skeleton", () => callSkeletonWriter(tdi, "", CROSSFIT_PACK, plannerDocument(memberText, "")));

  // The week writer, on a plan that names what the accessory block supports.
  const skeleton: Any = {
    month_plan: {},
    weeks: [{ week_num: 1, weekly_intent: "build", days: [1, 2, 3, 4, 5].map((d) => ({ day_num: d, block_types: ["strength", "accessory"], accessory_focus: "the squat" })) }],
  };
  messages["week writer"] = await messageSentBy("emit_week", () => callWeekFill(payload, skeleton, 1, [], "", CROSSFIT_PACK, [], memberText));

  // The metcon composer.
  messages.composer = buildComposerUserMessage({ ...buildComposerInputs(payload, tdi, { examples: "", articles: "", memberFile: memberText }), slots: [] });

  // The day writer.
  messages["day writer"] = buildDayWriterMessage({
    payload, memberFile: memberText, memberWords: [], request: "make it shorter", period: "today", weekNum: 1, days: [{ dayNum: 1, blocks: [] }],
  });

  // The evaluation. Its member text is its own: the first two steps of the profile.
  const intake = evaluationIntakeFromProfile(PROFILE as Any);
  messages.evaluation = evaluationUserMessage(intake);

  // The chat coach puts its message together inside the request. Its member
  // text is the coach's sections; the one block it works out for itself from
  // the member's rows is built here the same way.
  const coachText = sectionsText(memberTextFromRecord(record, { reader: "coach" }), COACH_SECTIONS);
  messages["chat coach"] = coachText;

  const texts: Record<string, string[]> = {
    planner: [memberText], "week writer": [memberText], composer: [memberText], "day writer": [memberText],
    // The evaluation reads the first two steps of the profile and where their
    // numbers stand, each written by the member text's own writer.
    evaluation: [memberProfileText(PROFILE as Any, [1, 2]), standingsText(PROFILE as Any)],
    "chat coach": [coachText],
  };
  const found = Object.keys(messages).flatMap((reader) => findings(reader, messages[reader], texts[reader], facts));
  return { found, messages };
}

const opts = { sanitizeOps: false, sanitizeResources: false }; // AbortSignal.timeout leaves its timer behind

Deno.test("the made-up member's facts all reach the member's text", opts, async () => {
  const { messages } = await allFindings();
  // A check that finds nothing because the fixture is empty proves nothing.
  for (const marker of ["87.3", "317", "ZZ-GOAL", "ZZ-INJURY", "ZZ-REQUEST", "ZZ-LOGNOTE", "ZZ-SCORE", "Units: kg", "7:03", "143"]) {
    assertEquals(messages.planner.includes(marker), true, `the planner's message has no ${marker}`);
  }
  // The Engine session reaches the writers too, inside the member's text.
  for (const marker of ["238.7", "244.1", "4774"]) assertEquals(messages.planner.includes(marker), true, `the planner's message has no ${marker}`);
  for (const reader of Object.keys(messages)) assertEquals(messages[reader].length > 200, true, `${reader}: no message was built`);
});

// The coach is given the Engine sections as well (the chat asks for them on
// every message). The made-up member's Engine figures have to be IN that
// text: a figure that is not there is one the coach would have to be handed
// some other way, or work out.
Deno.test("the made-up member's Engine facts reach the coach's member text", opts, async () => {
  const record = await loadMemberRecord(db(TABLES), "u", { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["account", "engine_detail", "coach_changes", "schedule"] as Any);
  const coachText = sectionsText(memberTextFromRecord(record, { reader: "coach" }), COACH_SECTIONS);
  for (const [what, marker] of [
    ["their Engine program", "main_4day"], ["their next Engine day", "Their next session is Day 4"], ["months unlocked", "Months unlocked: 2"],
    ["the time-trial pace in force", "261.3"], ["a session's pace", "238.7"], ["a session's target", "244.1"], ["a session's output", "4774"],
  ]) assertEquals(coachText.includes(marker), true, `the coach's member text has no ${what} (${marker})`);
});

Deno.test("the check itself: a fact planted beside the member's text is found, and one inside it is not", () => {
  const facts = factsOf([]);
  const text = "=== THEIR PROFILE ===\n- Bodyweight: 87.3 kg · Units: kg\n- Goal: \"ZZ-GOAL\"";
  // Nothing beside the text: nothing found.
  assertEquals(findings("reader", `RULES\n\n${text}\n\nMORE RULES`, [text], facts), []);
  // The same fact said again after it, in other words.
  assertEquals(findings("reader", `${text}\n\nTheir weights are in kg.\nbodyweight 87.3`, [text], facts), [
    "reader: bodyweight — repeated outside the member's text (1x)",
    "reader: weight unit, said as a statement — repeated outside the member's text (1x)",
  ]);
  // A fact the text does not hold at all.
  assertEquals(findings("reader", `${text}\n\n- snatch ÷ back squat: 0.51 against a standard of 0.60`, [text], facts), [
    "reader: comparison lines — ONLY outside the member's text (1x)",
  ]);
  // A text that was not sent word for word does not count as the member's text.
  assertEquals(findings("reader", "Goal: ZZ-GOAL", [text], facts), ["reader: goal, their words — ONLY outside the member's text (1x)"]);
});

Deno.test("a member fact sent outside the member's text: the list only shrinks", opts, async () => {
  const { found } = await allFindings();
  if (Deno.env.get("SHOW_FINDINGS")) console.log("\n" + found.join("\n") + "\n");
  assertEquals(found, EXPECTED);
});

// The writers' instructions carry sample workouts. A sample tells the writer a
// unit as surely as a sentence does, so each is written in the member's unit.
Deno.test("the sample workouts in the writers' instructions are in the member's unit", () => {
  for (const units of ["kg", "lbs"] as const) {
    const other = units === "kg" ? "lbs" : "kg";
    for (const [who, text] of [["week writer", weekWriterSystemPrompt(units)], ["day writer", dayWriterSystemPrompt(units)]] as const) {
      const samples = [...text.matchAll(/"weight_unit": "(\w+)"/g)].map((m) => m[1]);
      assert(samples.length >= 2, `${who}: the sample workout has no weights`);
      assertEquals(samples.filter((u) => u !== units), [], `${who} for a ${units} member has a sample weight in ${other}`);
    }
  }
  // A weight that loads in kg: no sample is a pound figure with the label changed.
  assert(weekWriterSystemPrompt("kg").includes('"weight": 107.5, "weight_unit": "kg"'));
  assert(weekWriterSystemPrompt("lbs").includes('"weight": 240, "weight_unit": "lbs"'));
});

// Steps whose message is put together inside a request, and cannot be built
// here. What each adds beside the member's text is read from its source.
Deno.test("what is added beside the member's text inside a request: the list only shrinks", () => {
  const chat = read("../chat/index.ts");
  const briefing = read("../workout-review/index.ts");
  const found = [
    chat.includes("TODAY'S TRAINING (Week") ? "chat coach: the open day, written out again as TODAY'S TRAINING" : "",
    chat.includes("RECENT OUTSIDE TRAINING: ${") ? "chat coach: the last 7 days of outside training, as RECENT OUTSIDE TRAINING" : "",
    briefing.includes("detectSessionIntent(") ? "briefing: code decides what kind of session a block is, and adds coaching instructions to match" : "",
    // Added 2026-12-15 with the lock. Each is a figure or a fact about the
    // member that reaches an AI from somewhere other than the member's text.
    /\bengineTargetPace,\s*\n/.test(chat) ? "chat coach: the target pace the BROWSER worked out is written into the Engine day block" : "",
    chat.includes("- Engine pacing: target = ") ? "chat coach: given the pace formula, to work a target out for itself" : "",
    ["They already have AI Nutrition bundled", "This athlete has NO generated program", "(no program, no nutrition tracking)"].some((t) => chat.includes(t))
      ? "chat coach: facts about the member stated from their plan, not read from their record (USER TIER lines)" : "",
    /history\s*=\s*\[\]/.test(chat) ? "chat coach: the conversation so far is taken from the browser, not from the saved messages" : "",
    briefing.includes("calculate specific working weights") || briefing.includes("specific loads from their 1RMs")
      ? "briefing: told to work out working weights from the member's maxes, instead of quoting the stored weight" : "",
  ].filter(Boolean);
  assertEquals(found, EXPECTED_IN_A_REQUEST);
});

/** STILL TO FIX. Each line is one member fact sent outside the member's text. */
const EXPECTED: string[] = [];

const EXPECTED_IN_A_REQUEST: string[] = [
  // Found 2026-12-15. Each goes when its stage of the build order removes it.
  "chat coach: the target pace the BROWSER worked out is written into the Engine day block", // stage 3
  "chat coach: given the pace formula, to work a target out for itself", // stage 3
  "chat coach: facts about the member stated from their plan, not read from their record (USER TIER lines)", // stage 1
  "chat coach: the conversation so far is taken from the browser, not from the saved messages", // stage 2
  "briefing: told to work out working weights from the member's maxes, instead of quoting the stored weight", // stage 4
];

import { assert, assertEquals } from "jsr:@std/assert";
import { failedSections, loadMemberRecord, LOGGED_SETS_DAYS, MEMBER_PROFILE_COLUMNS, recordForJob } from "./member-record.ts";
import { TRAINING_WINDOW_DAYS } from "./training-summary.ts";
import { writerPayloadFromRecord } from "./build-writer-payload.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS, memberTextFromRecord, sectionsText } from "./member-record-text.ts";
import { PROFILE_ON_FILE_COLUMNS } from "./profile-on-file.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const settings = { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS };

/** A database that answers each table with the rows given, or fails it. The
 *  tables it was asked for are kept in `asked`. */
function db(tables: Record<string, unknown[] | "fail">) {
  const asked: string[] = [];
  const supa: Any = {
    from(table: string) {
      asked.push(table);
      const answer = (one: boolean) => {
        const t = tables[table];
        if (t === "fail") return Promise.resolve({ data: null, error: { message: "connection lost" } });
        const rows = t ?? [];
        return Promise.resolve({ data: one ? (rows[0] ?? null) : rows, error: null });
      };
      // ".not(...)" is only used to ask which days belong to an ARCHIVED
      // program: this member has none.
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
    // The one thing the database works out for the record: the last cycle's summary.
    rpc(name: string) {
      asked.push(`rpc:${name}`);
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { supa, asked };
}

const today = new Date().toISOString().slice(0, 10);
const full = {
  athlete_profiles: [{ age: 40, gender: "male", units: "lbs", lifts: { back_squat: 300 }, skills: {}, conditioning: {}, days_per_week: 4, goal: "get stronger", equipment: {} }],
  coach_notes: [{ id: "n1", text: "more pulling", horizon: "until_removed", created_at: "2026-11-01T00:00:00Z", expires_at: null, week_num: null, consumed_engine_at: null, consumed_programming_at: null, program_id: null, month_number: null }],
  programs: [{ id: "P", name: "Program", program_version: "v3" }],
  program_workouts: [
    { id: "d1", week_num: 1, day_num: 1, workout_text: null, sort_order: 1, status: "written", month_number: 1 },
    { id: "d2", week_num: 1, day_num: 2, workout_text: null, sort_order: 2, status: "written", month_number: 1 },
  ],
  program_month_skeletons: [{ id: "s1", month_number: 1, skeleton: { weeks: [] }, composed_metcons: null, written_weeks: [], replan_count: 0, built_from: null }],
  program_blocks_v2: [{ id: "b1", program_workout_id: "d1", block_type: "strength", block_label: null, block_scheme: "5 x 5", time_cap_seconds: null, sort_order: 1 }],
  program_movements_v2: [{ block_id: "b1", movement: "Back Squat", sets: 5, reps: 5, rep_scheme: null, calories: null, weight: 225, weight_unit: "lbs", rpe: null, time_seconds: null, distance: null, distance_unit: null, scaling_note: null, sort_order: 1 }],
  profiles: [{ timezone: "UTC" }],
  workout_logs: [{ id: "l1", source_id: "d1", workout_date: today, workout_text: "squats", workout_type: "strength", status: "completed" }],
  // The database returns each saved block with its count of logged sets.
  workout_log_blocks: [{ id: "lb1", log_id: "l1", workout_log_entries: [{ count: 1 }], block_type: "strength", block_label: "Strength", block_text: "Back Squat 5x5", score: null, rx: null, rpe: 7, capped: null, capped_reps: null, notes: "felt heavy", sort_order: 1 }],
  workout_log_entries: [],
  engine_workout_sessions: [],
  athlete_activities: [{ date: today, raw_text: "ran 5k", workout_type: null, activity_type: "run", duration_minutes: 30, distance: null, distance_unit: null, calories: null, score: null, rpe: 5, avg_hr: null, peak_hr: null, parsed: null, is_benchmark: false }],
  athlete_benchmarks: [],
};

Deno.test("every section of the record is read and says it was loaded", async () => {
  const { supa } = db(full);
  const record = await loadMemberRecord(supa, "u", settings);
  assertEquals(failedSections(record), []);
  for (const name of ["profile", "saved_requests", "program", "trained", "month_plans", "day_blocks", "recent_training", "outside_training"] as const) {
    assertEquals(record.sections[name].status, "loaded", name);
  }
  // No competition link, no Engine track, no evaluation yet: read, and empty.
  for (const name of ["competition_linked", "competition_logged", "engine", "evaluations", "signature"] as const) {
    assertEquals(record.sections[name].status, "empty", name);
  }
  assertEquals(record.sections.program.data.days.length, 2);
  assertEquals(record.sections.trained.data.savedBlocks, [{ log_id: "l1", block_type: "strength", score: null, sets_logged: 1, rx: null, rpe: 7 }]);
});

Deno.test("a member with nothing saved has empty sections, not failed ones", async () => {
  // Every account has a time zone (the column is never empty); nothing else is saved.
  const { supa } = db({ profiles: [{ timezone: "UTC" }] });
  const record = await loadMemberRecord(supa, "u", settings);
  assertEquals(failedSections(record), []);
  for (const [name, s] of Object.entries(record.sections)) assertEquals(s.status, "empty", name);
  assertEquals(memberTextFromRecord(record).text, "");
});

Deno.test("a section that cannot be read is marked failed, the rest is still returned, and the file says so", async () => {
  const { supa } = db({ ...full, coach_notes: "fail", athlete_activities: "fail" });
  const record = await loadMemberRecord(supa, "u", settings);
  assertEquals(failedSections(record).sort(), ["outside_training", "saved_requests"]);
  assertEquals(record.sections.profile.status, "loaded");
  assert((record.sections.saved_requests.error ?? "").includes("connection lost"));
  const file = memberTextFromRecord(record).text;
  assert(file.includes("(their saved requests could not be read just now)"));
  assert(file.includes("(their outside training could not be read just now)"));
  assert(file.includes("Back Squat"), "the program is still written out");
});

Deno.test("when the program cannot be read, what hangs off it is failed too, never read as empty", async () => {
  const { supa } = db({ ...full, programs: "fail" });
  const record = await loadMemberRecord(supa, "u", settings);
  for (const name of ["program", "trained", "month_plans", "day_blocks"] as const) assertEquals(record.sections[name].status, "failed", name);
  const file = memberTextFromRecord(record);
  assertEquals(file.position, null);
  assert(file.text.includes("(their program could not be read just now)"));
});

Deno.test("each table is read once for a record", async () => {
  const { supa, asked } = db(full);
  await loadMemberRecord(supa, "u", settings);
  const count = (t: string) => asked.filter((a) => a === t).length;
  for (const t of ["athlete_profiles", "coach_notes", "programs", "program_month_skeletons", "program_blocks_v2", "program_movements_v2", "athlete_activities", "athlete_benchmarks"]) {
    assertEquals(count(t), 1, t);
  }
  // The program's days: once for the program, once to see which logged days belong to an archived program.
  assertEquals(count("program_workouts"), 2);
});

Deno.test("the file is written from the record alone: writing it reads nothing", async () => {
  const { supa, asked } = db(full);
  const record = await loadMemberRecord(supa, "u", settings);
  const before = asked.length;
  const file = memberTextFromRecord(record);
  assertEquals(asked.length, before);
  for (const title of ["THEIR PROFILE", "WHAT THEY HAVE ASKED THE COACH TO KEEP", "WHICH DAYS THEY HAVE TRAINED", "THEIR PROGRAM", "WHAT THE ATHLETE ACTUALLY DID on the written days of that month", "TRAINING OUTSIDE THE PROGRAM"]) {
    assert(file.text.includes(`=== ${title}`), title);
  }
  assert(file.text.includes('"more pulling"'));
  // Facts only: which days are trained, and none they are said to be "on".
  assert(file.text.includes("THEIR PROGRAM DAYS, MONTH 1"));
  assert(/Week 1: Day 1 trained/.test(file.text));
  for (const guess of ["Their training week", "next session", "WHERE THEY ARE"]) assert(!file.text.includes(guess), guess);
  // A logged program day is in the file once: by program day, with the athlete's note, and not again by date.
  assert(file.text.includes('"felt heavy"'));
  assertEquals(file.text.split("felt heavy").length - 1, 1);
});

Deno.test("every reader is given the same section in the same words: the coach and the builders differ only in which sections they read", async () => {
  const { supa } = db(full);
  const record = await loadMemberRecord(supa, "u", settings);
  const builder = memberTextFromRecord(record);
  const coach = memberTextFromRecord(record, { reader: "coach", engineDay: "They have the page of Day 3 open." });
  const of = (f: typeof builder, k: string) => f.sections.find((s) => s.key === k);
  // The same heading and the same words, whoever reads (saved requests apart: the coach's list is longer).
  for (const k of ["profile", "position", "program", "did", "logged", "outside", "add_ons", "today"]) {
    assertEquals(of(coach, k), of(builder, k), k);
  }
  assert(of(builder, "today")!.title === "TODAY'S DATE (the athlete's local date)");
  // A builder's text has no evaluation and no open-day section; the chat's has the Engine day open on the member's
  // screen, under its own heading. THEIR ENGINE is every reader's (engine-one-section_test.ts); this record was
  // read without the Engine in full, so it has none.
  assert(!(BUILDER_SECTIONS as readonly string[]).includes("evaluation") && !(BUILDER_SECTIONS as readonly string[]).includes("engine_day"));
  assert((BUILDER_SECTIONS as readonly string[]).includes("engine") && (COACH_SECTIONS as readonly string[]).includes("engine"));
  assert(!builder.text.includes("THEIR ENGINE ==="));
  assert(sectionsText(coach, COACH_SECTIONS).includes("=== THE ENGINE DAY OPEN ON THEIR SCREEN ===\nThey have the page of Day 3 open."));
  assertEquals(builder.text, sectionsText(builder, BUILDER_SECTIONS));
  // Both are told their competition history when there is one.
  for (const list of [BUILDER_SECTIONS, COACH_SECTIONS]) assert((list as readonly string[]).includes("competition"));
  // The day open on the member's screen is marked for the chat alone.
  const dayId = record.sections.program.data.days[0].id;
  assert(of(memberTextFromRecord(record, { reader: "coach", openWorkoutId: dayId }), "position")!.text.includes("(the day open on their screen now)"));
  assert(!of(builder, "position")!.text.includes("open on their screen"));
});

Deno.test("the record's profile read covers every column the profile block reads", () => {
  for (const col of PROFILE_ON_FILE_COLUMNS) assert((MEMBER_PROFILE_COLUMNS as readonly string[]).includes(col), col);
  for (const col of ["lifts", "skills", "conditioning", "gender", "age", "engine_current_day", "programs_archived_at"]) {
    assert((MEMBER_PROFILE_COLUMNS as readonly string[]).includes(col), col);
  }
});

Deno.test("the member's file and the loaders it was built from read the database only through the record", () => {
  // The record is the one reader. These files turn its rows into text and
  // hold no query of their own on a member's tables.
  const noQuery = ["member-record-text.ts", "training-history.ts", "training-program.ts", "day-trained.ts", "v3-workout-prose.ts", "build-writer-payload.ts", "training-summary.ts"];
  for (const f of noQuery) {
    assertEquals((read(`./${f}`).match(/\.from\("/g) ?? []).length, 0, f);
  }
  // The record saves nothing.
  const record = read("./member-record.ts");
  for (const write of [".insert(", ".update(", ".upsert(", ".delete("]) assert(!record.includes(write), write);
  // Its one database function only reads: today's question count (the account).
  assertEquals(record.match(/\.rpc\("([a-z_]+)"/g), ['.rpc("get_daily_usage"']);
});

Deno.test("the bundle is worked out from the record alone: it reads nothing and saves nothing", async () => {
  const { supa, asked } = db({
    ...full,
    movements: [{ display_name: "Back Squat" }, { display_name: "Burpee" }],
    profile_evaluations: [{ analysis: "PROFILE" }],
  });
  const record = await loadMemberRecord(supa, "u", settings);
  const before = asked.length;
  const { payload } = writerPayloadFromRecord(record, { includeEvaluations: true, monthNumber: 2 });
  assertEquals(asked.length, before);
  assertEquals(payload.lifts.back_squat, 300);
  assertEquals(payload.vocabulary, ["Back Squat", "Burpee"]);
  assertEquals(payload.training_context.coach_notes, ["more pulling"]);
  assertEquals(payload.profile_evaluation, "PROFILE");
  assertEquals(payload.athlete_model.version, 0);
  // The evaluator's own bundle never carries an evaluation, though the record holds one.
  assertEquals(writerPayloadFromRecord(record, { monthNumber: 2 }).payload.profile_evaluation, null);
});

Deno.test("a bundle cannot be made when the profile could not be read or does not exist", async () => {
  const failed = await loadMemberRecord(db({ ...full, athlete_profiles: "fail" }).supa, "u", settings);
  let message = "";
  try { writerPayloadFromRecord(failed); } catch (e) { message = (e as Error).message; }
  assert(message.includes("connection lost"), message);
  const none = await loadMemberRecord(db({}).supa, "u", settings);
  message = "";
  try { writerPayloadFromRecord(none); } catch (e) { message = (e as Error).message; }
  assert(message.includes("not found"), message);
});

Deno.test("the record reads logged sets over the training summary's window", () => {
  assertEquals(LOGGED_SETS_DAYS, TRAINING_WINDOW_DAYS);
});

Deno.test("a program build reads the member once and every stage uses that record", () => {
  const gen = read("../generate-program-v3/index.ts");
  // One read of the record, at the first stage, kept on the job.
  assertEquals((gen.match(/loadMemberRecord\(/g) ?? []).length, 1);
  assert(gen.includes("const record = await readRecordForBuild(supa, userId);"));
  assert(gen.includes("memberRecord: recordForJob(record)"));
  // The bundle is made from it, and so is the file at every later stage.
  assert(gen.includes("const payload = await buildWriterPayload(supa, userId, {\n    record,"));
  assertEquals((gen.match(/memberFileFor\(rs\)/g) ?? []).length, 3);
  // No other way to read a member: a job with no record stops.
  assert(gen.includes('if (!rs.memberRecord) throw new Error("the job holds no member record");'));
  assert(!gen.includes("loadMemberText"));
  // The first stage no longer reads the profile row or the saved requests for itself.
  const first = gen.slice(gen.indexOf("async function stagePayloadBuilding("), gen.indexOf("async function stageCoachState("));
  assertEquals((first.match(/\.from\("/g) ?? []).length, 0);
  assert(!first.includes("loadCoachNotes("));
  // A record that could not be read whole stops the build.
  assert(gen.includes("if (failed.length === 0) return record;"));
  assert(gen.includes("could not be read whole"));
  // When the job re-plans the month, its record carries the new plan.
  assert(gen.includes("memberRecord = withMonthPlan(memberRecord, rs.continuation.monthNumber, skeleton);"));
});

Deno.test("the copy of the record kept on a job writes the same file, without the raw career results", async () => {
  const { supa } = db(full);
  const record = await loadMemberRecord(supa, "u", settings);
  record.sections.competition_linked = { status: "loaded", data: { all_results: [{ workout_name: "24.1" }], competency: { a: 1 } } as Any };
  const kept = JSON.parse(JSON.stringify(recordForJob(record)));
  assertEquals("all_results" in kept.sections.competition_linked.data, false);
  assertEquals(kept.sections.competition_linked.data.competency, { a: 1 });
  assertEquals(memberTextFromRecord(kept).text, memberTextFromRecord(record).text);
  // The record itself is not changed by making the copy.
  assert("all_results" in (record.sections.competition_linked.data as Any));
});

Deno.test("the sections read only when named: not read by default, read when asked, and a failed one does not fail the record", async () => {
  const extraTables = [
    "engine_time_trials", "engine_user_performance_metrics", "engine_user_modality_preferences", "engine_assessments",
    "food_entries", "nutrition_evaluations", "workout_reviews", "chat_messages", "ai_edit_log", "signature_evidence", "athlete_gate_possession",
  ];
  // By default none of them is read, and none is on the record.
  const plain = db(full);
  const before = await loadMemberRecord(plain.supa, "u", settings);
  for (const t of extraTables) assert(!plain.asked.includes(t), `${t} was read without being asked for`);
  assertEquals(before.sections.nutrition, undefined);

  // Named: read, and marked loaded or empty like any other section.
  const some = db({ ...full, engine_time_trials: [{ id: "t1", modality: "row", calculated_rpm: 20, date: today }], chat_messages: [{ id: "m1", question: "q", answer: "a" }], food_entries: "fail" });
  const rec = await loadMemberRecord(some.supa, "u", settings, ["engine_detail", "chat_history", "nutrition", "coach_changes"]);
  assertEquals(rec.sections.engine_detail?.status, "loaded");
  assertEquals(rec.sections.engine_detail?.data.timeTrials.length, 1);
  assertEquals(rec.sections.chat_history?.status, "loaded");
  assertEquals(rec.sections.coach_changes?.status, "empty");
  assertEquals(rec.sections.nutrition?.status, "failed");
  assert(failedSections(rec).includes("nutrition"));
  // Not named, so not read.
  assertEquals(rec.sections.workout_reviews, undefined);
  assert(!some.asked.includes("workout_reviews") && !some.asked.includes("signature_evidence"));

  // The account: who they are, what they pay for, how they pay, and usage.
  const acct = db({ ...full, profiles: [{ full_name: "A Member", role: "user", timezone: "UTC" }], user_entitlements: [{ feature: "programming", expires_at: null }], paid_periods: [{ cadence: "monthly" }] });
  const withAccount = await loadMemberRecord(acct.supa, "u", settings, ["account"]);
  assertEquals(withAccount.sections.account?.status, "loaded");
  assertEquals(withAccount.sections.account?.data.person?.full_name, "A Member");
  assertEquals(withAccount.sections.account?.data.entitlements.length, 1);
  assertEquals(withAccount.sections.account?.data.paidPeriods.length, 1);
  assert(acct.asked.includes("rpc:get_daily_usage"));
  assert(!plain.asked.includes("paid_periods") && !plain.asked.includes("rpc:get_daily_usage"));
  assert((MEMBER_PROFILE_COLUMNS as readonly string[]).includes("eval_credits_remaining"));

  // The Engine's other settings and the calorie override come with the profile row.
  for (const col of ["engine_curve", "engine_reset_at", "engine_restarts", "engine_months_unlocked", "engine_targets_v2", "tdee_override"]) {
    assert((MEMBER_PROFILE_COLUMNS as readonly string[]).includes(col), col);
  }
});

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  describeGaps, EVALUATION_RUNNING_WINDOW_MS, EVALUATION_USED, FRESH_EVALUATION_NOTE, GENERATE_REMINDER,
  GENERATE_REMINDER_WITH_FRESH_EVALUATION, injuryBoxText, NO_CREDIT_NOTE, profilePageAnswer, type ProfilePageRows,
} from "./profile-page-answer.ts";

const NOW = new Date("2026-12-20T12:00:00Z");
const FULL = {
  age: 30, height: 70, bodyweight: 180, gender: "male", units: "lbs",
  athletic_reviewed_at: "2026-12-01T00:00:00Z",
  lifts: { back_squat: 300, deadlift: 400 }, conditioning: { "2k_row": "7:30" },
  days_per_week: 4, goal: "Get fitter", injuries_constraints: "None", equipment: { rower: true },
  eval_credits_remaining: 1,
};
const done = (id: string, created_at: string) => ({ id, created_at, status: "complete", visible: true });
const rows = (o: Partial<ProfilePageRows> = {}): ProfilePageRows => ({ profile: FULL, role: null, features: [], evaluations: [], otherEvaluations: [], hasProgram: false, ...o });
const answer = (o: Partial<ProfilePageRows> = {}) => profilePageAnswer(rows(o), NOW);

Deno.test("credits: the saved count; none saved is none, never one", () => {
  assertEquals([answer().evaluation.credits, answer().evaluation.has_credit, answer().evaluation.can_run], [1, true, true]);
  const none = answer({ profile: { ...FULL, eval_credits_remaining: null } }).evaluation;
  assertEquals([none.credits, none.has_credit, none.can_run, none.no_credit_note], [null, false, false, NO_CREDIT_NOTE]);
  const spent = answer({ profile: { ...FULL, eval_credits_remaining: 0 } }).evaluation;
  assertEquals([spent.can_run, spent.used], [false, { ...EVALUATION_USED, note: NO_CREDIT_NOTE }]);
  // An admin can always run one.
  assertEquals(answer({ profile: { ...FULL, eval_credits_remaining: 0 }, role: "admin" }).evaluation.can_run, true);
  // A credit does not open the evaluation before the steps are done.
  assertEquals(answer({ profile: { ...FULL, athletic_reviewed_at: null } }).evaluation.can_run, false);
});

Deno.test("which evaluations count: finished, shown, and run since the archive", () => {
  const evaluations = [
    done("old", "2026-10-01T00:00:00Z"), done("new", "2026-12-10T00:00:00Z"),
    { id: "hidden", created_at: "2026-12-11T00:00:00Z", status: "complete", visible: false },
    { id: "failed", created_at: "2026-12-12T00:00:00Z", status: "failed", visible: true },
  ];
  assertEquals(answer({ evaluations }).evaluation.counted_ids, ["new", "old"]);
  const returner = answer({ evaluations, otherEvaluations: [{ id: "t1", created_at: "2026-09-01T00:00:00Z" }, { id: "t2", created_at: "2026-12-15T00:00:00Z" }], profile: { ...FULL, programs_archived_at: "2026-11-21T00:00:00Z" } });
  assertEquals([returner.is_returner, returner.evaluation.counted_ids, returner.evaluation.earlier_ids], [true, ["new"], ["old", "t1"]]);
  // With one that counts and no credit left, the card is the Ready card, not "used".
  assertEquals(answer({ evaluations, profile: { ...FULL, eval_credits_remaining: 0 } }).evaluation.used, null);
});

Deno.test("an evaluation still being written: unfinished and started in the last ten minutes", () => {
  const at = (ms: number, status: string) => [{ id: "r", created_at: new Date(NOW.getTime() - ms).toISOString(), status, visible: true }];
  assertEquals(answer({ evaluations: at(30_000, "pending") }).evaluation.running_id, "r");
  assertEquals(answer({ evaluations: at(9 * 60_000, "processing") }).evaluation.running_id, "r");
  assertEquals(answer({ evaluations: at(EVALUATION_RUNNING_WINDOW_MS, "pending") }).evaluation.running_id, null);
  assertEquals(answer({ evaluations: at(30_000, "complete") }).evaluation.running_id, null);
  assertEquals(answer({ evaluations: at(30_000, "failed") }).evaluation.running_id, null);
  assertEquals(answer({ evaluations: [{ id: "r", created_at: null, status: "pending", visible: true }] }).evaluation.running_id, null);
});

Deno.test("blank numbers: counted from what is saved, in page order, the first three named", () => {
  const b = answer().evaluation.blank;
  assertEquals([b.count, b.first], [18, { key: "front_squat", kind: "lift" }]);
  assertEquals(b.sentence, "18 numbers are still blank: front squat 1RM, overhead squat 1RM, clean (only) 1RM and 15 more.");
  const lifts = Object.fromEntries(["back_squat", "front_squat", "overhead_squat", "deadlift", "clean", "power_clean", "clean_and_jerk", "jerk", "snatch", "power_snatch", "push_jerk", "press", "push_press", "bench_press"].map((k) => [k, 100]));
  const cond = { "1_mile_run": "6:45", "5k_run": "22:00", "1k_row": "3:40", "2k_row": "7:30", "5k_row": "20:00", "1min_bike_cals": 25 };
  const one = answer({ profile: { ...FULL, lifts, conditioning: cond } }).evaluation.blank;
  assertEquals([one.count, one.first, one.sentence], [1, { key: "10min_bike_cals", kind: "cond" }, "1 number is still blank: 10-min bike cals."]);
  const zero = answer({ profile: { ...FULL, lifts, conditioning: { ...cond, "10min_bike_cals": 180 } } }).evaluation.blank;
  assertEquals(zero, { count: 0, first: null, sentence: null });
  assertEquals([describeGaps(["a"]), describeGaps(["a", "b"]), describeGaps(["a", "b", "c"]), describeGaps(["a", "b", "c", "d", "e"])], ["a", "a and b", "a, b and c", "a, b, c and 2 more"]);
});

Deno.test("before the evaluation unlocks: how many steps are left, and whether it is the free one", () => {
  assertEquals(answer().evaluation.banner, null);
  assertEquals(answer({ profile: { ...FULL, athletic_reviewed_at: null } }).evaluation.banner, { steps_left: 1, free: true });
  assertEquals(answer({ profile: null, features: ["programming"] }).evaluation.banner, { steps_left: 2, free: false });
  assertEquals(answer({ profile: null }).evaluation.save_buttons_help !== null, true);
  assertEquals(answer().evaluation.save_buttons_help, null);
});

Deno.test("Step 3: locked without Programming; held for a member with no evaluation that counts", () => {
  assertEquals([answer().step3.locked, answer().step3.pitch !== null, answer().step3.held], [true, true, null]);
  const noStep3 = { ...FULL, days_per_week: null, goal: null };
  const held = answer({ features: ["programming"], profile: noStep3 }).step3;
  assertEquals([held.locked, held.pitch, held.held !== null], [false, null, true]);
  assertEquals(answer({ features: ["programming"], profile: noStep3, evaluations: [done("e", "2026-12-10T00:00:00Z")] }).step3.held, null);
  assertEquals(answer({ features: ["programming"] }).step3.held, null);
  assertEquals(answer({ role: "admin", profile: noStep3 }).step3, { locked: false, pitch: null, held: null });
});

Deno.test("Generate: offered with Programming and no program; evaluation first, then Step 3", () => {
  const e = [done("e", "2026-12-10T00:00:00Z")];
  assertEquals(answer().generate.offered, false);
  assertEquals(answer({ features: ["programming"], hasProgram: true }).generate.offered, false);
  assertEquals(answer({ features: ["programming"] }).generate, { offered: true, blocked_by: "evaluation", title: "Run your evaluation first.", reminder: null });
  assertEquals(answer({ features: ["programming"], evaluations: e, profile: { ...FULL, days_per_week: null } }).generate.title, "Complete Step 3 to Generate.");
  // Ready, with a credit and an evaluation on file: pointed at the fresh one.
  const ready = answer({ features: ["programming"], evaluations: e });
  assertEquals([ready.generate.blocked_by, ready.generate.reminder, ready.evaluation.fresh_note], [null, GENERATE_REMINDER_WITH_FRESH_EVALUATION, FRESH_EVALUATION_NOTE]);
  const noCredit = answer({ features: ["programming"], evaluations: e, profile: { ...FULL, eval_credits_remaining: 0 } });
  assertEquals([noCredit.generate.reminder, noCredit.evaluation.fresh_note], [GENERATE_REMINDER, null]);
  assertEquals(answer({ evaluations: e }).evaluation.fresh_note, null);
  assertEquals(answer({ features: ["programming"], evaluations: e, hasProgram: true }).evaluation.fresh_note, null);
  // A returner needs one run since the archive, an admin too.
  const back = { ...FULL, programs_archived_at: "2026-12-15T00:00:00Z" };
  assertEquals(answer({ features: ["programming"], evaluations: e, profile: back }).generate.title, "Run a new evaluation first.");
  assertEquals(answer({ role: "admin", evaluations: e, profile: back }).generate.blocked_by, "evaluation");
  assertEquals(answer({ role: "admin" }).generate.blocked_by, null);
});

Deno.test("units and basics: as saved; nothing is put in place of a missing one", () => {
  assertEquals([answer().units, answer().needs_basics], ["lbs", false]);
  assertEquals([answer({ profile: null }).units, answer({ profile: null }).needs_basics], [null, true]);
  assertEquals(answer({ profile: { ...FULL, units: "kg", age: null } }).needs_basics, true);
  // What Home, the program list and the banner ask (build 20).
  assertEquals([answer().has_profile_data, answer({ profile: null }).has_profile_data], [true, false]);
  assertEquals(answer({ profile: { ...FULL, lifts: {}, skills: {}, conditioning: {} } }).has_profile_data, false);
  assertEquals(answer().has_evaluation, false);
  assertEquals(answer({ evaluations: [{ id: "e", created_at: "2026-12-01T00:00:00Z", status: "pending", visible: true }] }).has_evaluation, false);
  assertEquals(answer({ evaluations: [done("e", "2026-12-01T00:00:00Z")] }).has_evaluation, true);
  assertEquals([answer({ features: ["engine"] }).engine_only, answer({ features: ["engine", "programming"] }).engine_only, answer({ features: ["engine"], role: "admin" }).engine_only, answer().engine_only], [true, false, false, false]);
  assertEquals([injuryBoxText("None"), injuryBoxText(" None "), injuryBoxText("Left knee"), injuryBoxText(null)], ["", "", "Left knee", ""]);
});

Deno.test("what the newest evaluation said: its headline and first priority, and only for the one that counts", () => {
  const evaluations = [done("old", "2026-10-01T00:00:00Z"), done("new", "2026-12-10T00:00:00Z")];
  const said = { headline_takeaway: " Strong, short of engine. ", weaknesses_and_priorities: ["Row a faster 2k.", "Learn muscle-ups."] };
  assertEquals(answer({ evaluations, newestEvaluation: { id: "new", structured_evaluation: said } }).evaluation.newest,
    { id: "new", created_at: "2026-12-10T00:00:00Z", headline: "Strong, short of engine.", top_priority: "Row a faster 2k." });
  // No evaluation counts: nothing to say.
  assertEquals(answer().evaluation.newest, null);
  // One written before headlines, or not read: the evaluation is named, with no words put in its mouth.
  assertEquals(answer({ evaluations, newestEvaluation: { id: "new", structured_evaluation: null } }).evaluation.newest,
    { id: "new", created_at: "2026-12-10T00:00:00Z", headline: null, top_priority: null });
  assertEquals(answer({ evaluations }).evaluation.newest?.headline, null);
  // The words of an evaluation from before the archive are not given as the newest one's.
  const returner = answer({ evaluations: [done("old", "2026-10-01T00:00:00Z")], newestEvaluation: { id: "old", structured_evaluation: said }, profile: { ...FULL, programs_archived_at: "2026-11-21T00:00:00Z" } });
  assertEquals(returner.evaluation.newest, null);
});

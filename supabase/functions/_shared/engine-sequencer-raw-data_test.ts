// deno test supabase/functions/_shared/engine-sequencer-raw-data_test.ts --no-check --allow-all
//
// THE SEQUENCER IS GIVEN THE RAW DATA, NO LABELS (founder, 2026-12-09: "I
// think the AI sequencer should just get the raw data no labels"; "I never
// want code to do judgment. The AI does judgment.").
//
// Code used to hang labels on the conditioning curve by fixed cut-offs
// (GLYCOLYTIC_BELOW_BALANCED at a ratio of 0.90, TRIAL_STALE at 40 days, …)
// and the sequencer's instructions said what each label meant and what to do
// about it. Two members 0.02 apart were handed different conclusions.
//
//   1. the curve text has no "Flags" line and no label, for a member who
//      crossed the old cut-offs;
//   2. the scores, how each was measured, the session counts and the time
//      trials are still there;
//   3. three plain facts the rows above do not show are written as facts,
//      with their numbers and dates: a machine in use with no time trial, an
//      effort held longer than a balanced athlete holds that pace, and short
//      efforts not yet re-measured since a new time trial;
//   4. the sequencer's instructions name no label and no cut-off;
//   5. no code works a label out.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { C2_CAL_CURVE_V1, type ContinuumSessionInput, ECHO_BIKE_CAL_CURVE_V1, formatCurveForPrompt, replayCurve, summarizeCurve, type TrialInput } from "./engine-continuum.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const fixture = JSON.parse(read("./fixtures/continuum_athlete.json")) as { sessions: ContinuumSessionInput[]; trials: TrialInput[] };
const CURVES = { "echo_bike|cal": ECHO_BIKE_CAL_CURVE_V1, "c2_row_erg|cal": C2_CAL_CURVE_V1 };
const textOf = (sessions: ContinuumSessionInput[], trials: TrialInput[]) => {
  const { curve, sessions: scored } = replayCurve(sessions, trials, CURVES);
  return formatCurveForPrompt(curve, summarizeCurve(curve, scored), trials);
};

const LABELS = [/GLYCOLYTIC_BELOW_BALANCED/, /AEROBIC_SIDE_BEHIND_SPRINT/, /TRIAL_LOW/, /TRIAL_STALE/, /UNCALIBRATED/, /AWAITING_RIGHT_ANCHOR/, /\bFlags?:/, /RISING|FALLING|FLAT/];

Deno.test("1. the curve text has no Flags line and no label", () => {
  // This member's short max efforts sit well above the curve (the old AEROBIC_SIDE_BEHIND_SPRINT)…
  const whole = textOf(fixture.sessions, fixture.trials);
  // …before the retest they held a long effort past the balanced max (the old TRIAL_LOW)…
  const early = textOf(fixture.sessions.filter((s) => s.date < "2026-10-15"), fixture.trials.filter((t) => t.date < "2026-10-15"));
  // …and a member training on a time trial 70 days old (the old TRIAL_STALE).
  const old = textOf(
    [{ date: "2026-11-10", day_type: "threshold", modality: "echo_bike", units: "cal", actual_pace: 16, total_work_seconds: 600, intervals: 1 }],
    [{ modality: "echo_bike", units: "cal", pace: 17, date: "2026-09-01" }],
  );
  for (const text of [whole, early, old]) for (const l of LABELS) assert(!l.test(text), `${l} is in:\n${text}`);
});

Deno.test("2. the scores, how each was measured, the counts and the time trials are still there", () => {
  const text = textOf(fixture.sessions, fixture.trials);
  for (const row of ["ATHLETE CONDITIONING CURVE", "effort: ", "M:      ", "state:  ", "n:      ", "16.1 (2026-09-14) → 18.4 (2026-10-15)"]) assert(text.includes(row), `"${row}" is missing:\n${text}`);
});

Deno.test("3a. a machine in use with no time trial is a plain fact", () => {
  const last = fixture.sessions.filter((x) => x.day_type !== "time_trial").at(-1)!;
  const text = textOf([last, { ...last, modality: "c2_row_erg", units: "cal" }], fixture.trials);
  assert(text.includes("Trained on in the last 28 days, with no time trial: c2 row erg (cal)."), text);
  // Not said of a machine that has one, nor of one last used long ago.
  assert(!textOf([last], fixture.trials).includes("with no time trial"));
  assert(!textOf([last, { ...last, modality: "c2_row_erg", units: "cal", date: "2025-01-01" }], fixture.trials).includes("with no time trial"));
});

Deno.test("3b. an effort held longer than a balanced athlete holds that pace is a plain fact, with its numbers", () => {
  const text = textOf(fixture.sessions.filter((s) => s.date < "2026-10-15"), fixture.trials.filter((t) => t.date < "2026-10-15"));
  const line = text.split("\n").find((l) => l.includes("a balanced athlete holds that pace for")) ?? "";
  assert(/^On 2026-\d\d-\d\d they held \d+:\d\d at \d\.\d\d× their time-trial pace \(echo bike, cal\); a balanced athlete holds that pace for \d+:\d\d\. No time trial on it since\.$/.test(line), text);
  // A time trial after it: the fact is no longer written.
  assert(!textOf(fixture.sessions, fixture.trials).includes("a balanced athlete holds that pace for"));
});

Deno.test("3c. short efforts not re-measured since a new time trial is a plain fact, with its date", () => {
  const trials: TrialInput[] = [{ modality: "echo_bike", units: "cal", pace: 16, date: "2026-09-01" }, { modality: "echo_bike", units: "cal", pace: 18, date: "2026-10-01" }];
  const trial = (date: string, pace: number): ContinuumSessionInput => ({ date, day_type: "time_trial", modality: "echo_bike", units: "cal", actual_pace: pace, total_work_seconds: 600, intervals: 1 });
  const sprint: ContinuumSessionInput = { date: "2026-10-05", day_type: "anaerobic", modality: "echo_bike", units: "cal", actual_pace: 40, total_work_seconds: 120, intervals: 6, prescription: { blocks: [{ work_seconds: 20, rest_seconds: 100, pace_multiple: null, max_effort: true, continuous: false }] } };
  const text = textOf([trial("2026-09-01", 16), trial("2026-10-01", 18)], trials);
  assert(text.includes("Their time trial changed on 2026-10-01 and no max effort of 1:00 or shorter has been logged since: the scores for efforts under 1:00 are carried over from before it."), text);
  // A short max effort after it: the fact is no longer written.
  assert(!textOf([trial("2026-09-01", 16), trial("2026-10-01", 18), sprint], trials).includes("carried over"));
});

Deno.test("4. the sequencer's instructions name no label and no cut-off", () => {
  const src = read("./run-resequence.ts");
  for (const l of [...LABELS, /\bFLAGS\b/, /over 40 days old/, /short hard work is the gap/]) assert(!l.test(src), `run-resequence.ts still has ${l}`);
  // How to read the rows is still there.
  for (const kept of ["READING THE CURVE.", `"measured" = a max effort`, "WHAT TO DO WITH IT."]) assert(src.includes(kept), kept);
});

Deno.test("5. no code works a label out", () => {
  for (const f of ["./engine-continuum.ts", "./conditioning-state.ts", "./engine-continuum-io.ts", "../engine-continuum-backfill/index.ts", "../../../src/pages/AdminContinuumPage.tsx"]) {
    const src = read(f);
    for (const gone of ["GLYCOLYTIC_BELOW_BALANCED", "AEROBIC_SIDE_BEHIND_SPRINT", "TRIAL_STALE", "TRIAL_LOW", "UNCALIBRATED", "AWAITING_RIGHT_ANCHOR", "qualifyFlag", "ceilingRatio", ".flags", "flags:"]) {
      assert(!src.includes(gone), `${f} still has ${gone}`);
    }
  }
  assertEquals(replayCurve([], [], CURVES).curve.facts, []);
});

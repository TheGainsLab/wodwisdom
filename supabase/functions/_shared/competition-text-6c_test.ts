/**
 * Stage 6c: one competition text for every AI reader.
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { COMPETITION_RULES, competitionHistoryText, COMPETITION_DEFINITIONS, LINKED_HISTORY_UNREAD, loggedCompetitionText, namedCompetitionFigures } from "./competition-text.ts";
import { failedSections, failedSectionsThatStop, pullLinkedCompetition } from "./member-record.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS } from "./member-record-text.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

// deno-lint-ignore no-explicit-any
const bundle = (n: number): any => ({
  identity: { name: "Pat Example", profile_url: "https://example.test/athlete/777", competitor_id: "777" },
  competition_summary: { overall_competitive_tier: "open", seasons_competed: 4, latest_percentile: 71.2, consistency: 21.24, trend: { direction: "plateau", percentile_points_per_year: -1.03 } },
  movement_affinity: Array.from({ length: n }, (_, i) => ({
    category: `c${i}`, exposures: 9, avg_percentile: 68.98, trend: { direction: "plateau" },
    by_stage: { open: { exposures: 8, avg_percentile: 71.09 } }, by_movement: { burpee: { exposures: 3, avg_percentile: 58.14 } },
  })),
  character_affinity: [{ tag: "short_sprint", exposures: 12, avg_percentile: 73.43 }],
  recent_raw_results: Array.from({ length: n }, (_, i) => ({
    workout_label: `w${i}`, stage: "open", movements: ["row"], time_domain: "medium", raw_score: 172, scoring_unit: "reps",
    rank: 76953, cohort_n: 11075, percentile: 34.76, worldwide_percentile: 24.31, worldwide_n: 102246, competition_workout_id: "id-1",
  })),
  fitness_signature: {
    closable_gaps: [{ bucket: "bodyweight", cohort_percentile: 66.68, gap_vs_overall_pp: 21.98, worldwide_percentile: 51.45 }],
    stage_progression: [{ season: 2014, highest_stage_reached: "open", season_cohort_percentile: 44.17 }],
    stimulus_breakdown: { load_class: { bodyweight: { n_workouts: 8, cohort_percentile: 66.68, worldwide_percentile: 51.45 } } },
  },
  movement_competency: [{ movement: "bar-muscle-up", gap_signal: "inconclusive", n_workouts: 6 }],
  power_profile: {
    body_mass_basis: "default_84m_64w", overall: { n_results: 25, avg_w_per_kg: 1.76, avg_power_watts: 147.9, cohort_percentile: 64.6 },
    by_modality: { mixed: { n_results: 25, avg_w_per_kg: 1.76, avg_power_watts: 147.9, cohort_percentile: 64.6 } }, by_time_domain: {},
    peak_power_result: { workout_name: "21.2", season: 2021, stage: "open", avg_power_watts: 238.4, avg_w_per_kg: 2.84, cohort_percentile: 83.4 },
    watts_trend: { from_year: 2014, to_year: 2024, direction: "plateau", slope_watts_per_year: 2.18, confidence: "low", n_results_basis: 25 },
  },
});

Deno.test("who the athlete is goes to no AI: no name, profile link or competitor id in the text (D66)", () => {
  const t = competitionHistoryText(bundle(3));
  for (const leak of ["Pat Example", "example.test", '"777"', "identity", "competitor_id", "profile_url"]) assert(!t.includes(leak), leak);
  assert(t.includes('"overall_competitive_tier":"open"'));
});

Deno.test("every figure is sent under a name that says what it is; no vague percentile name is left", () => {
  const t = competitionHistoryText(bundle(2));
  const json = t.slice(t.indexOf('{"competition_summary"'));
  // The three vague names are gone from the data; the clear ones carry the same numbers.
  for (const vague of ['"percentile":', '"avg_percentile":', '"latest_percentile":', '"rank":']) assert(!json.includes(vague), `still sent as: ${vague}`);
  const f = namedCompetitionFigures(bundle(1));
  assertEquals(f.competition_summary, { overall_competitive_tier: "open", seasons_competed: 4, latest_season_cohort_percentile: 71.2, consistency: 21.24, trend: { direction: "plateau", percentile_points_per_year: -1.03 } });
  assertEquals(f.recent_results, [{
    workout_label: "w0", stage: "open", movements: ["row"], time_domain: "medium", raw_score: 172, scoring_unit: "reps",
    rank_in_division: 76953, cohort_n: 11075, cohort_percentile: 34.76, worldwide_percentile: 24.31, worldwide_n: 102246, competition_workout_id: "id-1",
  }]);
  assertEquals(f.movement_affinity, [{
    category: "c0", exposures: 9, avg_cohort_percentile: 68.98, trend: { direction: "plateau" },
    by_stage: { open: { exposures: 8, avg_cohort_percentile: 71.09 } }, by_movement: { burpee: { exposures: 3, avg_cohort_percentile: 58.14 } },
  }]);
  assertEquals(f.character_affinity, [{ tag: "short_sprint", exposures: 12, avg_cohort_percentile: 73.43 }]);
  // Already clearly named by the service: sent as they are.
  // deno-lint-ignore no-explicit-any
  const b: any = bundle(1);
  assertEquals(f.fitness_signature, b.fitness_signature);
  assertEquals(f.movement_competency, b.movement_competency);
  // Power is the figures the member's screens show, never the service's
  // wattage at its standard body mass (owner, 2026-12-20).
  assertEquals("power_profile" in f, false);
  assertEquals(f.power, null); // this bundle did not come through the member record
  const shown = { workouts_with_power: 1, basis: [{ basis_words: "at your bodyweight", workouts: 1 }] };
  assertEquals((namedCompetitionFigures({ ...b, power_shown: shown }) as any).power, shown);
  const shownText = competitionHistoryText({ ...b, power_shown: shown });
  for (const gone of ["avg_power_watts", "population body-mass estimate", "power_profile"]) assert(!shownText.includes(gone), gone);
  assert(shownText.includes('"basis_words":"at your bodyweight"'), "power as shown");
  assert(COMPETITION_RULES.includes("Each power figure states its basis: say the basis when you cite one"));
});

Deno.test("the service's definitions lead the text, in one wording", () => {
  const t = competitionHistoryText(bundle(1));
  assert(t.indexOf(COMPETITION_DEFINITIONS) > 0 && t.indexOf(COMPETITION_DEFINITIONS) < t.indexOf('{"competition_summary"'));
  for (const said of [
    "worldwide percentile: against everyone of the athlete's gender on that workout",
    "cohort percentile: against the athlete's own gender and age division on that workout",
    "A cohort percentile is never a worldwide one.",
    "rank_in_division: the official rank on that workout within the division",
    "overall_competitive_tier: the highest stage ever reached",
    "short is under 8 minutes, medium 8 to 15, long 15 or more",
    "at least 185 lb (men) or 130 lb (women)",
    "not from reps anyone saw them do",
    "the same figures their Power screen shows",
    "'at standard body mass' is the service's figure at 84 kg (men) or 64 kg (women)",
  ]) assert(COMPETITION_DEFINITIONS.includes(said), said);
  // The document the definitions come from is kept in the repository.
  assert(read("../../../docs/competition_service_field_definitions.md").includes("**Cohort** = same gender × age division × workout."));
});

Deno.test("the cut is said: how many are shown and of how many", () => {
  const t = competitionHistoryText(bundle(30));
  assert(t.includes("the first 12 of 30 results of the latest season") && t.includes("the first 12 of 30 movement categories"), t.slice(0, 500));
  assert(t.includes('"w11"') && !t.includes('"w12"'));
  assert(competitionHistoryText(bundle(3)).includes("the first 3 of 3 results of the latest season"));
  assert(t.includes("What is not shown is not known here."));
});

Deno.test("the workouts they logged themselves: one line each, as stored, nothing worked out (D65)", () => {
  assertEquals(loggedCompetitionText([]), "");
  const t = loggedCompetitionText([
    { workout_name: "18.1", movements: ["row", "toes-to-bar"], score_type: "reps", score_value: 300, finished: null, worldwide_percentile: 61.4, cohort_percentile: 58.2, avg_power_watts: 210.4, performed_at: "2026-02-20" },
    { workout_name: "14.5", movements: [], score_type: "time", score_value: 754, finished: false, worldwide_percentile: null, cohort_percentile: null, avg_power_watts: null, performed_at: "2025-02-10" },
  ]);
  assert(t.startsWith("COMPETITION WORKOUTS THEY LOGGED THEMSELVES (2, newest first)."));
  assert(t.includes("outside competition"));
  assert(t.includes("- 2026-02-20: 18.1 (row, toes-to-bar): 300 reps; worldwide percentile 61.4; age-group percentile 58.2; average power 210 W"), t);
  assert(t.includes("- 2025-02-10: 14.5: 12:34, did not finish under the time cap; worldwide percentile not stored"), t);
});

Deno.test("a linked member whose history did not come back is a failed read, and not linked is not (D64)", async () => {
  assertEquals(await pullLinkedCompetition(null), null);
  // No service configured here: the read cannot succeed for a linked member.
  let threw = false;
  try { await pullLinkedCompetition("777"); } catch { threw = true; }
  assert(threw, "a linked member's unread history was taken for not linked");
  const text = read("./member-record-text.ts");
  assert(text.includes('r.competition_linked.status === "failed"') && text.includes("LINKED_HISTORY_UNREAD"));
  assert(LINKED_HISTORY_UNREAD.includes("could not be read just now"));
});

Deno.test("a program build and the sequencer go on without the linked history, and stop for anything else", () => {
  // deno-lint-ignore no-explicit-any
  const record: any = { sections: { profile: { status: "loaded" }, competition_linked: { status: "failed" }, program: { status: "failed" } } };
  assertEquals(failedSections(record), ["competition_linked", "program"]);
  assertEquals(failedSectionsThatStop(record), ["program"]);
  assert(read("../generate-program-v3/index.ts").includes("failed = failedSectionsThatStop(record);"));
  assert(read("./run-resequence.ts").includes("const unread = failedSectionsThatStop(record);"));
});

Deno.test("the Coach and the program writers read the same competition section", () => {
  assert((COACH_SECTIONS as readonly string[]).includes("competition") && (BUILDER_SECTIONS as readonly string[]).includes("competition"));
  const text = read("./member-record-text.ts");
  assert(text.includes("loggedCompetitionText(r.competition_logged.data)"));
});

Deno.test("the Coach estimates no standard: on file, or it says it does not have it (D67)", () => {
  const chat = read("../chat/index.ts");
  assert(!/ballpark/i.test(chat), "the Coach is still told to give a ballpark");
  assert(chat.includes("say you do not have it and point the athlete to the published results. Give no estimate of one."));
  assert(COMPETITION_RULES.includes("Never call a cohort percentile worldwide") && COMPETITION_RULES.includes("in your age division"));
  assert(COMPETITION_RULES.includes("outside competition") && COMPETITION_RULES.includes("could not be read just now"));
});

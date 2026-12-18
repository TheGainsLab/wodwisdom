/**
 * Stage 6c: one competition text for every AI reader.
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert, assertEquals } from "jsr:@std/assert";
import { COMPETITION_RULES, competitionHistoryText, LINKED_HISTORY_UNREAD, loggedCompetitionText } from "./competition-text.ts";
import { failedSections, failedSectionsThatStop, pullLinkedCompetition } from "./member-record.ts";
import { BUILDER_SECTIONS, COACH_SECTIONS } from "./member-record-text.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

// deno-lint-ignore no-explicit-any
const bundle = (n: number): any => ({
  identity: { name: "Pat Example", profile_url: "https://example.test/athlete/777", competitor_id: "777" },
  competition_summary: { overall_competitive_tier: "open", latest_percentile: 71.2 },
  movement_affinity: Array.from({ length: n }, (_, i) => ({ category: `c${i}` })),
  character_affinity: [],
  recent_raw_results: Array.from({ length: n }, (_, i) => ({ workout_name: `w${i}` })),
});

Deno.test("who the athlete is goes to no AI: no name, profile link or competitor id in the text (D66)", () => {
  const t = competitionHistoryText(bundle(3));
  for (const leak of ["Pat Example", "example.test", "777", "identity", "competitor_id", "profile_url"]) assert(!t.includes(leak), leak);
  assert(t.includes('"latest_percentile":71.2'));
});

Deno.test("the cut is said: how many are shown and of how many", () => {
  const t = competitionHistoryText(bundle(30));
  assert(t.includes("the first 12 of 30 recent results") && t.includes("the first 12 of 30 movement-affinity groups"), t.slice(0, 500));
  assert(t.includes('"w11"') && !t.includes('"w12"'));
  assert(competitionHistoryText(bundle(3)).includes("the first 3 of 3 recent results"));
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
  assert(COMPETITION_RULES.includes("outside competition") && COMPETITION_RULES.includes("could not be read just now"));
});

// deno test supabase/functions/_shared/engine-first-month-fixes_test.ts --no-check --allow-read
//
// WHAT NEW ENGINE MEMBERS RAN INTO (founder's review of members who left in
// their first month, 2026-12-14), and what now stops each one:
//
//   1. "Pace this" with no time trial was answered as if a target existed.
//      The answer is now the app's own fixed words, in three cases.
//   2. Every kind of day but the time trial has an effort line, with no numbers.
//   3. Answers ran to 300 words for a one-line question. The limit is set per
//      question, given to the coach last, and backed by the room it writes in.
//   4. One member got five different track recommendations. The coach now
//      follows one rule and is given back what it recommended.
//   5. A product was pushed in four replies running: once per conversation.
//   6. The stored session length is gone; a length is always summed.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ENGINE_EFFORT_LINES, noTimeTrialAnswer, noTrialCase } from "./engine-no-time-trial.ts";
import { ANSWER_WORD_LIMITS, answerLengthDirective, answerLengthOf, answerMaxTokens } from "./answer-length.ts";
import { buildRecordTrackRecommendationTool, FEWER_DAYS_ANSWER, TRACK_RECOMMENDATION_RULES, trackRecommendationLine } from "./engine-track-advice.ts";
import { SCREEN_TARGETS_RULES } from "./engine-screen-targets.ts";
import { resolveEngineDay } from "./engine-block-resolve.ts";

const src = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));

Deno.test("1. which case a member is in: no time trial, another unit, another machine, or none of these", () => {
  const bike = { modality: "echo_bike", units: "cal" };
  assertEquals(noTrialCase([], "c2_row_erg", "cal"), { kind: "none" });
  assertEquals(noTrialCase([bike], "c2_row_erg", "cal"), { kind: "other_machine", modality: "echo_bike" });
  assertEquals(noTrialCase([bike], "echo_bike", "watts"), { kind: "other_unit", units: "cal" });
  // The same machine in another unit is said before another machine.
  assertEquals(noTrialCase([{ modality: "c2_row_erg", units: "meters" }, bike], "echo_bike", "watts"), { kind: "other_unit", units: "cal" });
  assertEquals(noTrialCase([bike], "echo_bike", "cal"), null);
});

Deno.test("1. the three answers, in the approved words, each ending with the day's effort by feel", () => {
  const feel = "\n\nIf you'd rather train today, pace it by feel: hard and even. The aim is the same output on every round.";
  assertEquals(
    noTimeTrialAnswer({ which: { kind: "none" }, machine: "C2 Rowing Erg", units: "calories", trialDay: 1, dayType: "rocket_races_a" }),
    "You haven't recorded a time trial yet. A time trial lets us give you a personalized target for every session. It's a 10-minute effort on Day 1, and your result sets your pace from then on, so we suggest starting there." + feel,
  );
  assertEquals(
    noTimeTrialAnswer({ which: { kind: "other_machine", modality: "echo_bike" }, machine: "C2 Rowing Erg", units: "calories", otherMachine: "Echo Bike", trialDay: 41, dayType: "rocket_races_a" }),
    "You haven't recorded a time trial on the C2 Rowing Erg yet. Your Echo Bike time trial is on record, but each machine measures output differently, so an Echo Bike pace doesn't translate reliably to the C2 Rowing Erg. A 10-minute time trial on the C2 Rowing Erg lets us give you a personalized target here." + feel,
  );
  assertEquals(
    noTimeTrialAnswer({ which: { kind: "other_unit", units: "cal" }, machine: "C2 Rowing Erg", units: "watts", otherUnits: "calories", trialDay: 1, dayType: "rocket_races_a" }),
    "You haven't recorded a time trial on the C2 Rowing Erg in watts yet. Your C2 Rowing Erg time trial is on record in calories, and a pace in one unit doesn't convert reliably to the other. A 10-minute time trial in watts lets us give you a personalized target here, or you can switch today's session back to calories." + feel,
  );
  // Every answer opens the same way: the member is told first that none is recorded.
  for (const which of [{ kind: "none" }, { kind: "other_machine", modality: "x" }, { kind: "other_unit", units: "cal" }] as const) {
    assert(noTimeTrialAnswer({ which, machine: "M", units: "u", trialDay: null, dayType: null }).startsWith("You haven't recorded a time trial"));
  }
});

Deno.test("1. the member is shown that answer without the AI being asked, and the coach is told the same first", () => {
  // Since 2026-12-19 the server writes the answer (engine-pace-without-trial.ts); the page only asks.
  const page = src("../../../src/pages/EngineTrainingDayPage.tsx");
  assert(page.includes("onClick={handlePaceThis}"));
  const chat = src("../chat/index.ts");
  assert(chat.indexOf("paceWithoutTrial(supa,") > 0 && chat.indexOf("paceWithoutTrial(supa,") < chat.indexOf("api.anthropic.com/v1/messages"), "answered before any AI call");
  const review = src("../../../src/pages/EngineTrainingDayReviewPage.tsx");
  for (const shown of ["Do the time trial (Day {trialChoices.trialDay})", "Pace today by feel", "PACE_BY_FEEL_QUESTION"]) assert(review.includes(shown), shown);
  assert(SCREEN_TARGETS_RULES.startsWith("NO TIME TRIAL COMES FIRST."));
  for (const said of ["open by saying they have not recorded a time trial yet", "never refuse to help", "Never give a pace, a number or a percentage as a target"]) assert(SCREEN_TARGETS_RULES.includes(said), said);
});

Deno.test("2. every kind of day but the time trial has an effort line, and none holds a number", () => {
  const kinds = ["afterburner", "anaerobic", "ascending", "ascending_devour", "atomic", "descending_devour", "devour", "endurance", "flux", "flux_stages", "hybrid_aerobic", "hybrid_anaerobic", "infinity", "interval", "max_aerobic_power", "polarized", "rocket_races_a", "rocket_races_b", "synthesis", "threshold", "towers"];
  assertEquals(Object.keys(ENGINE_EFFORT_LINES).sort(), kinds);
  assert(!("time_trial" in ENGINE_EFFORT_LINES));
  for (const [kind, line] of Object.entries(ENGINE_EFFORT_LINES)) assert(!/\d/.test(line), `${kind} has a number: ${line}`);
});

Deno.test("3. the length of an answer: 100, 150 and 300 words, said last and backed by the room to write in", () => {
  assertEquals(ANSWER_WORD_LIMITS, { short: 100, explanation: 150, in_depth: 300 });
  assert(answerLengthDirective("short").startsWith("LENGTH OF THIS ANSWER: at most 100 words in total. Put the answer itself in the first sentence."));
  assert(answerMaxTokens("short") < answerMaxTokens("explanation") && answerMaxTokens("explanation") < answerMaxTokens("in_depth"));
  assert(answerMaxTokens("in_depth") < 1536, "the longest answer has less room than every answer had before");
  assertEquals(answerLengthOf("in_depth"), "in_depth");
  assertEquals(answerLengthOf("essay"), null);
  const chat = src("../chat/index.ts");
  // The classifier labels it; the directive is the last system text; the room follows it.
  assert(chat.includes("ANSWER_LENGTH_CLASSIFIER_FIELD +"));
  assert(chat.includes("answerLength = answerLengthOf(parsed?.length) ?? answerLength;"));
  assert(/\{ type: "text", text: answerLengthDirective\(answerLength\) \},\s*\],\s*messages,/.test(chat));
  assert(chat.includes("max_tokens: editTool ? 4096 : answerMaxTokens(answerLength),"));
  assert(!chat.includes("stays under 80 words"));
});

Deno.test("4. recommending a track: one rule, the founder's answer for few days, and the recommendation given back", () => {
  for (const said of [
    "Never ask for something you have already been given",
    "Ask at most once",
    "Recommend ONE track",
    "Hold it.",
    "What they rule out stays out",
    "Never tell a paying member not to use the Engine",
    "it sets no calendar, and the days of an unlocked month can be done on any day and in any order",
    "Never invent a track or a frequency",
    "say so once",
    "Record it.",
    "Never bring up billing",
    FEWER_DAYS_ANSWER,
  ]) assert(TRACK_RECOMMENDATION_RULES.includes(said), said);
  const tracks = [{ id: "main_3day", name: "Year of the Engine (3-Day)" }, { id: "hyrox_3day", name: "Hyrox Race Prep (3-Day)" }];
  assertEquals(trackRecommendationLine(null, tracks), "TRACK RECOMMENDATION ON RECORD: none. You have not recommended an Engine track to this athlete.");
  assertEquals(
    trackRecommendationLine({ track_id: "main_3day", reason: "Two days a week alongside lifting.", recommended_at: "2026-12-14T10:00:00Z" }, tracks),
    "TRACK RECOMMENDATION ON RECORD: on 2026-12-14 you recommended Year of the Engine (3-Day). Your reason then: Two days a week alongside lifting.",
  );
  // The coach can only record a track that exists.
  assertEquals(buildRecordTrackRecommendationTool(tracks).input_schema.properties.track.enum, ["main_3day", "hyrox_3day"]);
  const chat = src("../chat/index.ts");
  for (const wired of ["trackRecommendationLine(trackRecommendation, engineTrackRows.programs)", "TRACK_RECOMMENDATION_RULES +", "profileTool, noteTool, trackTool]", "saveTrackRecommendation(supa, user.id,"]) assert(chat.includes(wired), wired);
});

Deno.test("5. a product is named at most once in a conversation, unless the member asks about one", () => {
  const chat = src("../chat/index.ts");
  assert(chat.includes("At most ONE product mention per CONVERSATION."));
  assert(chat.includes("the athlete then asks about a product directly"));
});

Deno.test("6. a session's length is summed from its segments; no code reads or writes a stored one", () => {
  const day = { day_number: 1, day_type: "interval", phase: null, month: null, block_count: 1, set_rest_seconds: null, block_1_params: { rounds: 6, workDuration: 120, restDuration: 60, paceRange: [0.8, 1.1] }, block_2_params: null, block_3_params: null, block_4_params: null };
  // 6 x 2:00 with 5 rests of 1:00 is 17 minutes.
  assertEquals(resolveEngineDay(day, { title: "Interval", coaching_intent: null }).total_duration_minutes, 17);
  for (const f of ["./member-record.ts", "./engine-continuum-io.ts", "./engine-continuum-reaches.ts", "./run-resequence.ts", "../engine-day-targets/index.ts", "../gym-services/index.ts", "../../../src/lib/engineService.ts"]) {
    assert(!src(f).includes("total_duration_minutes"), `${f} still names the stored length`);
  }
});

// ── The coach's length instruction never reaches a member (2026-12-14) ──
import { lengthEchoFilter, stripLengthEcho } from "./answer-length.ts";

const ECHOED = [
  "Go all-out for the full 10 minutes.\n\nLENGTH OF THIS ANSWER: at most 100 words.",
  "Six rounds. Go.\n\nLENGTH OF THIS ANSWER: 150 words.",
  "Warm-up is extra.\n\n**Length of this answer:** at most 100 words in total.\n",
];

Deno.test("length instruction: removed from a whole answer, nothing else touched", () => {
  for (const a of ECHOED) {
    const s = stripLengthEcho(a);
    assert(!/length of this answer/i.test(s), s);
    assertEquals(s, a.split("\n\n")[0]);
  }
  const plain = "Hold 2:05.\n\n- Length matters less than pace.\n- LEN is short.";
  assertEquals(stripLengthEcho(plain), plain);
});

Deno.test("length instruction: removed from streamed text however it is split", () => {
  const cases = [...ECHOED, "Hold 2:05.\n\n- Length matters less than pace.\nLENGTHEN the stroke.\n\nL", "One line only", "A\n\nLENGTH OF THIS ANSWER: 100 words.\n\nWant more?"];
  for (const a of cases) {
    for (const size of [1, 2, 3, 7, 1000]) {
      const f = lengthEchoFilter();
      let out = "";
      for (let i = 0; i < a.length; i += size) out += f.push(a.slice(i, i + size));
      out += f.end();
      assert(!/length of this answer/i.test(out), `${size}: ${out}`);
      const want = a.split("\n").filter((l) => !/^[\s*_#>-]*length of this answer/i.test(l)).join("\n");
      assertEquals(out.replace(/\s+/g, " ").trim(), want.replace(/\s+/g, " ").trim(), `size ${size}`);
    }
  }
});

Deno.test("length instruction: the coach is told never to write it", () => {
  assert(answerLengthDirective("short").includes("never write it, the limit or a word count in your answer"));
});

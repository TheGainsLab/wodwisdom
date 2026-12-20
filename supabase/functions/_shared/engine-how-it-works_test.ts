// deno test supabase/functions/_shared/engine-how-it-works_test.ts --no-check --allow-all
//
// THE COACH IS TOLD HOW THE ENGINE WORKS, ONCE (founder, 2026-12-14/15).
//
// Two new subscribers cancelled within hours. One asked four times how to get
// to Hyrox Race Prep and whether it "would include actual implements"; the
// coach could not say how to reach a track, what was in one, or that every
// Engine day is machine work. The other typed "no anaerobic intervals" as a
// goal and met a time trial and an anaerobic day, with nothing saying month
// one is an assessment. The facts were scattered over four long paragraphs,
// some wrong, some missing.
//
//   1. with the sequencer on there is no track: days per week only, month one
//      is the assessment because the sequencer needs a baseline, and from
//      month two it writes days from every kind they are ready for;
//   2. with it off they follow a written track, with no assessment month;
//   3. the member picks the machine, the app never does; no track has
//      implements;
//   4. where the switch and the gear icon are, and the way to a track;
//   5. what turning it off or on does, and what changing track does;
//   6. the chat gives the section, the tracks and the kinds of day to every
//      chat, and what they replace is gone;
//   7. the kinds of day come from the day-types table, not from a second copy
//      in the search articles;
//   8. the sequencer is not told to weigh "modality";
//   9. the setup screen says month one is an assessment.
import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ENGINE_WORKS_RULES, engineStateLine, HOW_THE_ENGINE_WORKS } from "./engine-tracks.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));
const has = (text: string, ...parts: string[]) => { for (const p of parts) assert(text.includes(p), `missing: "${p}"`); };

Deno.test("1. sequencer on: no track, days per week, the assessment month and why, days from every kind they are ready for", () => {
  has(HOW_THE_ENGINE_WORKS,
    "With the AI sequencer on, there is no track",
    "Their only choice is days per week: 3, 4 or 5.",
    "Month one is an assessment month.",
    "because the sequencer needs a baseline",
    "from every kind of day they are ready for, out of all 22",
    "A kind of day is ready once the kinds it builds on have each been done twice, or once it has itself been done twice.",
    "The first day of every month is a time trial, which the sequencer never replaces.",
  );
});

Deno.test("2. sequencer off: a written track, in its written order, with no assessment month", () => {
  has(HOW_THE_ENGINE_WORKS,
    "They follow one of the tracks in THE ENGINE TRACKS, in its written order.",
    "There is no assessment month.",
    "Day 1 of every track is a time trial.",
  );
});

Deno.test("3. the member picks the machine; no track has implements", () => {
  has(HOW_THE_ENGINE_WORKS,
    "The member picks the machine at the start of every day. The app never chooses it: not the track, not the goal, not the sequencer.",
    "Every Engine day in every track is conditioning on a machine or running. No track includes sleds, wall balls, weights or any other implement.",
    "It never changes the number of days and never chooses the machine.",
  );
});

Deno.test("4. where the switch and the gear icon are, and the way to a track", () => {
  has(HOW_THE_ENGINE_WORKS,
    "Open the side menu with the three-line button at the top left, and tap Settings at the bottom.",
    'The "AI Sequencing" card has one tick box, "Let the Engine choose my days".',
    "tap the gear icon at the top right. It has no label.",
    'With the sequencer on it opens "Days per week", with three choices.',
    'With the sequencer off it opens "Switch Program", which lists every track',
    "untick the box in Settings, then tap the gear icon and choose the track.",
  );
});

Deno.test("5. what turning it off or on does, and what changing track does", () => {
  has(HOW_THE_ENGINE_WORKS,
    "Nothing moves: same day number, same days per week.",
    "never more than 3, 4 or 5",
    "A member on Day 81 carries on from Day 81; they do not go back to month 1.",
    "If their next day is in month two or later, the sequencer writes their next days the next time it runs. You are not told when that is: give no time for it, and say the days show on their Engine dashboard once written.",
    "A member who has trained nothing starts at Day 1.",
    "week 6 of one track becomes week 7 of the other",
    '"Restart current program from Day 1"',
  );
  // The two things the coach must not say are instructions, kept apart from the facts.
  has(ENGINE_WORKS_RULES, "never deny the sequencer exists", "never tell a member with it OFF that their days are being chosen for them");
});

Deno.test("6. every chat is given the section, the tracks and the kinds of day; what they replace is gone", () => {
  const chat = read("../chat/index.ts");
  has(chat, "HOW_THE_ENGINE_WORKS", "ENGINE_WORKS_RULES", "loadEngineTracks(supa)", "engineTracksText(", "engineDayKindsText(");
  for (const gone of [
    "ENGINE PROGRAM CATALOG",
    "Engine setup & the assessment month",
    "there is no briefing screen",
    "athletes pick or switch on the Engine program screen",
    "Switching program variants keeps per-program progress",
    "the program is NOT tied to one machine",
  ]) assert(!chat.includes(gone), `chat/index.ts still has "${gone}"`);
  // The equipment and start-over facts stay.
  has(chat, "- Engine equipment & modalities:", "- Engine start-over:", "Restart current program from Day 1");
});

Deno.test("7. the kinds of day come from the day-types table: the search has no second copy", () => {
  const chat = read("../chat/index.ts");
  assert(!/\["journal", "science", "strength-science", "engine"\]/.test(chat), "the search still reads the engine articles");
  assert(!/\["journal", "engine"\]/.test(chat), "the search still reads the engine articles");
  const sql = read("../../migrations/20261215100000_remove_engine_day_type_articles.sql");
  has(sql, "DELETE FROM chunks", "category = 'engine'");
});

Deno.test("8. the sequencer is not told to weigh modality", () => {
  const seq = read("./run-resequence.ts");
  assert(!seq.includes("modality emphasis"));
  has(seq, "(weigh day-type selection ` +", "`and intensity placement toward them where the signals permit");
});

Deno.test("9. setup starts with the choice of a track or the Engine building the days, and the coach is told so", () => {
  const setup = read("../../../src/components/engine/EngineSetup.tsx");
  has(
    setup,
    "There are two ways to train with us.",
    "Follow a track",
    "Let the Engine build my days",
    "Month one is an assessment",
    "You can switch at any time",
  );
  assert(!setup.includes("There is deliberately NO briefing"), "the old decision is still recorded as current");
  has(
    HOW_THE_ENGINE_WORKS,
    'first chooses one of the two ways to train: "Follow a track" or "Let the Engine build my days"',
    "The second says, before it is chosen, that month one is an assessment.",
    "they pick one and start its Day 1 with the sequencer off, and no goal is asked",
    "days per week and one goal, and starts Day 1 with the sequencer on",
  );
  assert(!HOW_THE_ENGINE_WORKS.includes("gives two answers, days per week and one goal"), "the old setup is still described");
});

Deno.test("10. the coach is told this member's Engine state: sequencer on, sequencer off, or not set up", () => {
  assert(engineStateLine({ engine_program_version: "main_5day", engine_ai_sequencing: true }) === "AI SEQUENCING for this athlete: ON.");
  assert(engineStateLine({ engine_program_version: "hyrox_5day", engine_ai_sequencing: false }) === "AI SEQUENCING for this athlete: OFF.");
  assert(engineStateLine({ engine_program_version: "hyrox_5day", engine_ai_sequencing: null }) === "AI SEQUENCING for this athlete: OFF.");
  const none = "THE ENGINE for this athlete: NOT SET UP. They have chosen neither a track nor the AI sequencer.";
  assert(engineStateLine({ engine_program_version: null, engine_ai_sequencing: false }) === none);
  assert(engineStateLine(null) === none);
  // The chat sends this line for every member, and the section says where to find it.
  const chat = read("../chat/index.ts");
  has(chat, "engineStateLine(athleteProfile)");
  assert(!chat.includes("AI SEQUENCING for this athlete"), "the chat still writes its own copy of the line");
  has(HOW_THE_ENGINE_WORKS, "The USER TIER block says which this member has, or that they have not set up the Engine.");
});

// deno test supabase/functions/_shared/engine-tracks_test.ts --no-check --allow-all
//
// THE COACH IS TOLD WHAT IS IN EVERY ENGINE TRACK (founder, 2026-12-14).
//
// A member asked the coach which track had Hyrox, could not find it, and then
// asked whether it "would include actual implements". The coach had one line
// per track — name, days a week, total days, a description — and nothing
// about what any track contains, so it could not answer. What each track
// contains was in the app's own tables all along.
//
//   1. every track is written: name, days a week, total days and months, and
//      its description;
//   2. every month of every track is written: its day numbers and how many of
//      each kind of day, counted from the track's own days;
//   3. a time trial is written with the day it falls on;
//   3b. months that hold the same kinds of day in the same numbers are
//      written once, wherever they fall, with every time-trial day: Year of
//      the Engine repeats a month three times running ("Months 1–3"), the
//      Mini Cycle brings a month back a year later ("Months 1, 13 and 25");
//   3c. it says once that a month that comes round again is the next step on;
//   4. each track says which kinds of day it has and which it does not;
//   5. every kind of day is written once, with its description from the
//      day-types table and the tracks that use it;
//   6. the text holds facts only: nothing tells the coach what to do.
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ENGINE_DAY_KINDS_TITLE, ENGINE_TRACKS_TITLE, ENGINE_WORKS_RULES, engineDayKindsText, type EngineTracks, engineTracksText } from "./engine-tracks.ts";

const day = (program_sequence_order: number, engine_workout_day_number: number, month: number) => ({
  program_sequence_order, engine_workout_day_number, month, week_number: null,
});

const TRACKS: EngineTracks = {
  programs: [
    { id: "big", name: "Big Track", days_per_week: 3, total_days: 6, total_months: 2, description: "For most athletes." },
    { id: "small", name: "Small Track", days_per_week: 2, total_days: 2, total_months: 1, description: null },
  ],
  days: {
    // Month 1: trial, towers, towers. Month 2: trial, flux, towers.
    big: [day(1, 10, 1), day(2, 20, 1), day(3, 20, 1), day(4, 11, 2), day(5, 30, 2), day(6, 21, 2)],
    small: [day(1, 10, 1), day(2, 30, 1)],
  },
  // Catalog day -> its kind of day.
  catalog: [
    { day_number: 10, day_type: "time_trial", seconds: 600 }, { day_number: 11, day_type: "time_trial", seconds: 600 },
    { day_number: 20, day_type: "towers", seconds: 1410 }, { day_number: 21, day_type: "towers", seconds: 1740 },
    { day_number: 30, day_type: "flux", seconds: 2400 },
  ],
  dayTypes: [
    { id: "flux", name: "Flux", coaching_intent: "Structure: Zone 2 base with surges\nPrimary Stimulus: Repeatable surges" },
    { id: "time_trial", name: "Time Trial", coaching_intent: "Structure: 10 minutes, all out" },
    { id: "towers", name: "Towers", coaching_intent: "Structure: Ramp, steady, finish" },
    { id: "atomic", name: "Atomic", coaching_intent: "Structure: Very short repeats" },
  ],
};

Deno.test("1. every track is written with its name, days a week, total days and months, and description", () => {
  const t = engineTracksText(TRACKS);
  assert(t.startsWith(ENGINE_TRACKS_TITLE));
  assert(t.includes("Big Track: 3 days a week, 6 training days over 2 months. For most athletes."), t);
  assert(t.includes("Small Track: 2 days a week, 2 training days over 1 month."), t);
});

Deno.test("2. every month is written with its day numbers and how many of each kind of day", () => {
  const t = engineTracksText(TRACKS);
  assert(t.includes("- Month 1, Days 1–3: 1 Time Trial (Day 1), 2 Towers."), t);
  assert(t.includes("- Month 2, Days 4–6: 1 Time Trial (Day 4), 1 Flux, 1 Towers."), t);
  assert(t.includes("- Month 1, Days 1–2: 1 Time Trial (Day 1), 1 Flux."), t);
});

Deno.test("3. a time trial is written with every day it falls on", () => {
  const two: EngineTracks = { ...TRACKS, days: { ...TRACKS.days, small: [day(1, 10, 1), day(2, 11, 1)] } };
  assert(engineTracksText(two).includes("- Month 1, Days 1–2: 2 Time Trial (Days 1 and 2)."), engineTracksText(two));
});

Deno.test("3b. months in a row with the same days are written once, with every time-trial day", () => {
  // Months 1 and 2 are the same (trial, towers); month 3 differs (trial, flux).
  const rep: EngineTracks = {
    ...TRACKS,
    days: { ...TRACKS.days, small: [day(1, 10, 1), day(2, 20, 1), day(3, 11, 2), day(4, 21, 2), day(5, 10, 3), day(6, 30, 3)] },
  };
  const t = engineTracksText(rep);
  assert(t.includes("- Months 1–2, Days 1–4, each month: 1 Time Trial (Days 1 and 3), 1 Towers."), t);
  assert(t.includes("- Month 3, Days 5–6: 1 Time Trial (Day 5), 1 Flux."), t);
  assert(!t.includes("- Month 2, Days 3–4"), t);
});

Deno.test("3b. months apart with the same days are written once too, each with its own days", () => {
  // Months 1 and 3 are the same (trial, towers); month 2 between them differs.
  const apart: EngineTracks = {
    ...TRACKS,
    days: { ...TRACKS.days, small: [day(1, 10, 1), day(2, 20, 1), day(3, 10, 2), day(4, 30, 2), day(5, 11, 3), day(6, 21, 3)] },
  };
  const t = engineTracksText(apart);
  assert(t.includes("- Months 1 and 3, Days 1–2 and 5–6, each month: 1 Time Trial (Days 1 and 5), 1 Towers."), t);
  assert(t.includes("- Month 2, Days 3–4: 1 Time Trial (Day 3), 1 Flux."), t);
  // In the order of each group's first month.
  assert(t.indexOf("- Months 1 and 3") < t.indexOf("- Month 2, Days 3–4"), t);
});

Deno.test("3c. it says once that a month that comes round again is the next step on", () => {
  const t = engineTracksText(TRACKS);
  const line = "When a month's days come round again, the sessions are the next step on: more rounds or longer work.";
  assertEquals(t.split(line).length - 1, 1, t);
});

Deno.test("4. each track says which kinds of day it has and which it does not", () => {
  const t = engineTracksText(TRACKS);
  assert(t.includes("Kinds of day in it (3 of the 4): Flux, Time Trial, Towers."), t);
  assert(t.includes("Kinds of day not in it: Atomic."), t);
  assert(t.includes("Kinds of day in it (2 of the 4): Flux, Time Trial."), t);
  assert(t.includes("Kinds of day not in it: Atomic, Towers."), t);
});

Deno.test("5. every kind of day is written once, with its description and the tracks that use it", () => {
  const k = engineDayKindsText(TRACKS);
  assert(k.startsWith(ENGINE_DAY_KINDS_TITLE));
  assert(k.includes("Flux. In: Big Track, Small Track.\n  Structure: Zone 2 base with surges\n  Primary Stimulus: Repeatable surges"), k);
  assert(k.includes("Towers. In: Big Track.\n  Structure: Ramp, steady, finish"), k);
  assert(k.includes("Atomic. In: no track.\n  Structure: Very short repeats"), k);
  for (const name of ["Flux.", "Time Trial.", "Towers.", "Atomic."]) {
    assertEquals(k.split("\n").filter((l) => l.startsWith(name)).length, 1, name);
  }
});

Deno.test("6. the text holds facts only: nothing tells the coach what to do", () => {
  const all = engineTracksText(TRACKS) + "\n" + engineDayKindsText(TRACKS);
  for (const word of ["NEVER", "ALWAYS", "you must", "do not", "Do not", "should"]) {
    assert(!all.includes(word), `the text gives an instruction: "${word}"`);
  }
});

Deno.test("a day whose kind the tables do not hold is an error, not a guess", () => {
  const broken: EngineTracks = { ...TRACKS, days: { ...TRACKS.days, small: [day(1, 99, 1)] } };
  assertThrows(() => engineTracksText(broken), Error, "Small Track Day 1");
});

// ── SESSION LENGTHS (founder, 2026-12-14) ────────────────────────────────────
// A member asked how long sessions take and was told "20 to 45 minutes", then
// "60 to 90". The coach had no figure to read. Every length is now summed
// from the session itself and written here; the coach answers from these only.
Deno.test("7. every track gives its session lengths, and every month its shortest and longest", () => {
  const t = engineTracksText(TRACKS);
  assert(t.includes("Across every track: in month one, sessions other than the time trial run 23 to 40 minutes; over the whole of every track, the longest session of all is 40 minutes."), t);
  // Big Track: 23:30, 23:30, 40:00 and 29:00. A shortest is rounded down, a longest up.
  assert(t.includes("Session lengths in it, time trials aside: the middle session is 24 minutes; 3 of the 4 sessions are 30 minutes or under; the longest is 40 minutes (Flux, Day 5)."), t);
  assert(t.includes("- Month 1, Days 1–3: 1 Time Trial (Day 1), 2 Towers.\n  Sessions other than the time trial run: 23 to 24 minutes."), t);
  assert(t.includes("- Month 2, Days 4–6: 1 Time Trial (Day 4), 1 Flux, 1 Towers.\n  Sessions other than the time trial run: 29 to 40 minutes."), t);
  // No month is left without its lengths.
  const lines = t.split("\n");
  lines.forEach((l, i) => { if (l.startsWith("- Month")) assert(lines[i + 1]?.startsWith("  Sessions other than the time trial run: "), `no lengths after: ${l}`); });
});

Deno.test("7b. months written once still give each month's own lengths", () => {
  const rep: EngineTracks = { ...TRACKS, days: { ...TRACKS.days, small: [day(1, 10, 1), day(2, 20, 1), day(3, 11, 2), day(4, 21, 2)] } };
  assert(engineTracksText(rep).includes("  Sessions other than the time trial run: Month 1, 23 to 24 minutes; Month 2, 29 minutes."), engineTracksText(rep));
});

Deno.test("7c. a session with no length is an error, never a guess", () => {
  const broken: EngineTracks = { ...TRACKS, catalog: TRACKS.catalog.map((c) => (c.day_number === 30 ? { ...c, seconds: 0 } : c)) };
  assertThrows(() => engineTracksText(broken), Error, "no session length");
});

Deno.test("7d. the kinds of day give the sequencer's limits, and the coach is told to answer lengths only from what is written", () => {
  const k = engineDayKindsText({ ...TRACKS, dayTypes: TRACKS.dayTypes.map((d) => (d.id === "flux" ? { ...d, max_duration_minutes: 42 } : d)) });
  assert(k.includes("A session the AI sequencer writes is never longer than 60 minutes in total, work plus rest."), k);
  assert(k.includes("Flux. In: Big Track, Small Track.\n  Written by the AI sequencer: at most 42 minutes of work."), k);
  for (const said of ["answer only from the lengths written", "Never estimate a length", "a warm-up is extra", "Across every track"]) assert(ENGINE_WORKS_RULES.includes(said), said);
});

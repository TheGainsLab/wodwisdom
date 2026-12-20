/**
 * engine-tracks.ts — what is in every Engine track, as text for the coach.
 *
 * The coach had one line per track (name, days a week, total days, a
 * description) and nothing about what a track contains, so "what is in Hyrox
 * Race Prep?" could not be answered (founder, 2026-12-14). Everything here is
 * read from the app's own tables and counted; nothing is judged and nothing
 * is typed a second time:
 *
 *   engine_programs         the tracks
 *   engine_program_mapping  each track's days, in order, with their month
 *   engine_workouts         which kind of day each catalog day is, and the
 *                           session itself, from which its length is summed
 *   engine_day_types        the name and description of every kind of day
 *
 * Two texts: the tracks, month by month; and the kinds of day, each with its
 * description and the tracks that use it. Facts only — what the coach does
 * with them is said in the chat's own instructions.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { engineDaySeconds } from "./engine-day-text.ts";
import { MAX_SESSION_MINUTES } from "./engine-sequence.ts";
import { type EngineProgramDay, pullEngineProgramDays } from "./member-record.ts";

export const ENGINE_TRACKS_TITLE = "THE ENGINE TRACKS (every track a member can follow, and what is in each, month by month)";
export const ENGINE_DAY_KINDS_TITLE = "THE KINDS OF ENGINE DAY (every kind, what it is, and the tracks that have it)";

export interface EngineTrackRow { id: string; name: string; days_per_week: number; total_days: number; total_months: number; description: string | null }
export interface EngineTracks {
  /** The tracks a member can choose, in the app's own order. */
  programs: EngineTrackRow[];
  /** Each track's days, in order, by track id. */
  days: Record<string, EngineProgramDay[]>;
  /** Every catalog day: the kind of day it is and how long it runs, work plus
   *  every rest, in seconds. The length is summed from the session's own
   *  segments, the ones the timer plays (engineDaySeconds); it is never a
   *  stored or estimated figure. */
  catalog: Array<{ day_number: number; day_type: string; seconds: number }>;
  /** Every kind of day. max_duration_minutes is the most work time a session
   *  of that kind may have when the sequencer writes it. */
  dayTypes: Array<{ id: string; name: string; coaching_intent: string | null; max_duration_minutes?: number | null }>;
}

const TIME_TRIAL = "time_trial";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const listed = (xs: Array<string | number>) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** Numbers in order as their runs: 1, 2, 3 is "1–3"; 1, 13, 25 is "1, 13 and 25". */
function runs(ns: number[]): string {
  const out: Array<[number, number]> = [];
  for (const n of ns) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return listed(out.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`));
}

/** Each track's days with the kind of day each one is. */
function kindsByTrack(t: EngineTracks): Map<string, Array<{ position: number; month: number; kind: string; seconds: number }>> {
  const kindOf = new Map(t.catalog.map((c) => [c.day_number, c.day_type]));
  const secondsOf = new Map(t.catalog.map((c) => [c.day_number, c.seconds]));
  const known = new Set(t.dayTypes.map((d) => d.id));
  const out = new Map<string, Array<{ position: number; month: number; kind: string; seconds: number }>>();
  for (const p of t.programs) {
    out.set(p.id, (t.days[p.id] ?? []).map((d) => {
      const kind = d.engine_workout_day_number != null ? kindOf.get(d.engine_workout_day_number) : undefined;
      if (!kind || !known.has(kind) || d.month == null) {
        throw new Error(`engine tracks: ${p.name} Day ${d.program_sequence_order} has no kind of day or no month in the tables`);
      }
      // A length is never guessed: a day with no playable session is an error.
      const seconds = secondsOf.get(d.engine_workout_day_number!);
      if (!(typeof seconds === "number" && seconds > 0)) {
        throw new Error(`engine tracks: ${p.name} Day ${d.program_sequence_order} has no session length in the tables`);
      }
      return { position: d.program_sequence_order, month: d.month, kind, seconds };
    }));
  }
  return out;
}

/** Whole minutes. A shortest is rounded down and a longest up, so a session
 *  is never outside the range it is given in. */
const minDown = (seconds: number) => Math.floor(seconds / 60);
const minUp = (seconds: number) => Math.ceil(seconds / 60);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
/** "17 to 30 minutes", or "30 minutes" when they are the same. */
const range = (secs: number[]) => {
  const lo = minDown(Math.min(...secs)), hi = minUp(Math.max(...secs));
  return lo === hi ? `${hi} minutes` : `${lo} to ${hi} minutes`;
};

/** The tracks, month by month. */
export function engineTracksText(t: EngineTracks): string {
  const nameOf = new Map(t.dayTypes.map((d) => [d.id, d.name]));
  const allNames = t.dayTypes.map((d) => d.name).sort();
  const byTrack = kindsByTrack(t);
  const out: string[] = [
    ENGINE_TRACKS_TITLE,
    "",
    // Founder's wording, 2026-12-14. Not counted from the tables.
    "When a month's days come round again, the sessions are the next step on: more rounds or longer work.",
    "",
    // Summed from every session's own segments, the ones the timer plays.
    "SESSION LENGTHS. Every length here is the whole session as the timer runs it, work plus every rest, added up from the session itself. " +
    "A warm-up is not part of a session and is extra. A time trial is always 10 minutes. Lengths are in whole minutes: a shortest is rounded down and a longest up.",
  ];
  const firstMonth: number[] = [], everySession: number[] = [];
  for (const p of t.programs) {
    for (const d of byTrack.get(p.id)!) {
      if (d.kind === TIME_TRIAL) continue;
      everySession.push(d.seconds);
      if (d.month === 1) firstMonth.push(d.seconds);
    }
  }
  if (everySession.length) {
    out.push(
      `Across every track: ${firstMonth.length ? `in month one, sessions other than the time trial run ${range(firstMonth)}; ` : ""}` +
      `over the whole of every track, the longest session of all is ${minUp(Math.max(...everySession))} minutes.`,
    );
  }
  for (const p of t.programs) {
    const days = byTrack.get(p.id)!;
    const has = [...new Set(days.map((d) => nameOf.get(d.kind)!))].sort();
    const hasNot = allNames.filter((n) => !has.includes(n));
    out.push(
      "",
      `${p.name}: ${p.days_per_week} days a week, ${p.total_days} training days over ${plural(p.total_months, "month")}.${p.description ? ` ${p.description.trim()}` : ""}`,
      `Kinds of day in it (${has.length} of the ${allNames.length}): ${has.join(", ")}.`,
      `Kinds of day not in it: ${hasNot.length ? hasNot.join(", ") : "none"}.`,
      ...(() => {
        const work = days.filter((d) => d.kind !== TIME_TRIAL);
        if (!work.length) return [];
        const longest = work.reduce((a, b) => (b.seconds > a.seconds ? b : a));
        const within30 = work.filter((d) => d.seconds <= 30 * 60).length;
        return [
          `Session lengths in it, time trials aside: the middle session is ${Math.round(median(work.map((d) => d.seconds)) / 60)} minutes; ` +
          `${within30} of the ${work.length} sessions are 30 minutes or under; ` +
          `the longest is ${minUp(longest.seconds)} minutes (${nameOf.get(longest.kind)}, Day ${longest.position}).`,
        ];
      })(),
      "Month by month (a day number is the day's place in this track; months with the same days are written once):",
    );
    // One entry per month: its days and how many of each kind. Months that
    // hold the same kinds in the same numbers are written once, wherever they
    // fall: Year of the Engine repeats a month three times running, the Mini
    // Cycle brings a month back a year later.
    const groups: Array<{ months: number[]; days: typeof days; counts: Map<string, number>; key: string }> = [];
    for (const month of [...new Set(days.map((d) => d.month))].sort((x, y) => x - y)) {
      const inMonth = days.filter((d) => d.month === month);
      const counts = new Map<string, number>();
      for (const d of inMonth) counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
      const key = [...counts.entries()].sort().map(([k, n]) => `${k}:${n}`).join("|");
      const same = groups.find((g) => g.key === key);
      if (same) { same.months.push(month); same.days = [...same.days, ...inMonth]; }
      else groups.push({ months: [month], days: inMonth, counts, key });
    }
    for (const g of groups) {
      // The time trial first, then the most frequent kind, then by name.
      const kinds = [...g.counts.keys()].sort((x, y) =>
        Number(y === TIME_TRIAL) - Number(x === TIME_TRIAL) || g.counts.get(y)! - g.counts.get(x)! || nameOf.get(x)!.localeCompare(nameOf.get(y)!));
      const parts = kinds.map((k) => {
        const n = g.counts.get(k)!;
        if (k !== TIME_TRIAL) return `${n} ${nameOf.get(k)}`;
        const on = g.days.filter((d) => d.kind === TIME_TRIAL).map((d) => d.position);
        return `${n} ${nameOf.get(k)} (Day${on.length === 1 ? "" : "s"} ${listed(on)})`;
      });
      const many = g.months.length > 1;
      out.push(`- Month${many ? "s" : ""} ${runs(g.months)}, Days ${runs(g.days.map((d) => d.position))}${many ? ", each month" : ""}: ${parts.join(", ")}.`);
      // Every month's own shortest and longest session, the time trial aside.
      const lengths = g.months.map((m) => {
        const secs = g.days.filter((d) => d.month === m && d.kind !== TIME_TRIAL).map((d) => d.seconds);
        return secs.length ? `${many ? `Month ${m}, ` : ""}${range(secs)}` : null;
      }).filter((x): x is string => x !== null);
      if (lengths.length) out.push(`  Sessions other than the time trial run: ${lengths.join("; ")}.`);
    }
  }
  return out.join("\n");
}

/** Every kind of day: its description and the tracks that have it. */
export function engineDayKindsText(t: EngineTracks): string {
  const byTrack = kindsByTrack(t);
  const out: string[] = [
    ENGINE_DAY_KINDS_TITLE,
    "",
    `A session the AI sequencer writes is never longer than ${MAX_SESSION_MINUTES} minutes in total, work plus rest. Each kind also has a limit on the work time of a session the sequencer writes, given with it below.`,
  ];
  for (const kind of [...t.dayTypes].sort((a, b) => a.name.localeCompare(b.name))) {
    const tracks = t.programs.filter((p) => byTrack.get(p.id)!.some((d) => d.kind === kind.id)).map((p) => p.name);
    out.push("", `${kind.name}. In: ${tracks.length ? tracks.join(", ") : "no track"}.`);
    if (typeof kind.max_duration_minutes === "number") out.push(`  Written by the AI sequencer: at most ${kind.max_duration_minutes} minutes of work.`);
    for (const line of (kind.coaching_intent ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) out.push(`  ${line}`);
  }
  return out.join("\n");
}

/** The tracks are the same for every member and change only when the catalog
 *  is edited, and the read now carries every session (to sum its length). So
 *  one read is kept for ten minutes per running function, not made per chat. */
const KEEP_MS = 10 * 60 * 1000;
let kept: { at: number; tracks: Promise<EngineTracks> } | null = null;

/** Read the tracks from the app's tables. A failed read is an error, and is not kept. */
export function loadEngineTracks(supa: SupabaseClient): Promise<EngineTracks> {
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.tracks;
  const tracks = readEngineTracks(supa);
  kept = { at: Date.now(), tracks };
  tracks.catch(() => { if (kept?.tracks === tracks) kept = null; });
  return tracks;
}

async function readEngineTracks(supa: SupabaseClient): Promise<EngineTracks> {
  const [programsRes, catalogRes, typesRes] = await Promise.all([
    supa.from("engine_programs").select("id, name, days_per_week, total_days, total_months, description").eq("is_active", true).order("sort_order"),
    // The catalog is program_type 'main_5day': every track's days point into it.
    // The session itself is read so its length can be summed (engineDaySeconds).
    supa.from("engine_workouts").select("day_number, day_type, phase, month, block_count, set_rest_seconds, block_1_params, block_2_params, block_3_params, block_4_params").eq("program_type", "main_5day").order("day_number").limit(2000),
    supa.from("engine_day_types").select("id, name, coaching_intent, max_duration_minutes"),
  ]);
  for (const [res, what] of [[programsRes, "engine_programs"], [catalogRes, "engine_workouts"], [typesRes, "engine_day_types"]] as const) {
    if (res.error) throw new Error(`${what}: ${res.error.message ?? "read failed"}`);
  }
  const programs = (programsRes.data ?? []) as EngineTrackRow[];
  const dayRows = await Promise.all(programs.map((p) => pullEngineProgramDays(supa, p.id)));
  return {
    programs,
    days: Object.fromEntries(programs.map((p, i) => [p.id, dayRows[i]])),
    catalog: ((catalogRes.data ?? []) as unknown as CatalogEngineDay[]).map((d) => ({ day_number: d.day_number, day_type: d.day_type, seconds: engineDaySeconds(d) })),
    dayTypes: (typesRes.data ?? []) as EngineTracks["dayTypes"],
  };
}

/**
 * How the Engine works, said once (founder, 2026-12-14/15). Facts only. Each
 * was checked in code before it was written here: the sequencer
 * (run-resequence.ts, engine-readiness.ts, engine-resequence-cron), the
 * switch (SettingsPage.tsx), the gear icon and its two screens
 * (EngineDashboardPage.tsx, ProgramSelection.tsx), the side menu (Nav.tsx),
 * what a change of track does (engine-switch.ts, engineService.ts). Two are
 * the founder's statements: no track has implements, and the sequencer needs
 * a baseline.
 */
export const HOW_THE_ENGINE_WORKS = [
  "HOW THE ENGINE WORKS",
  "- Two ways to train. A member trains the Engine one of two ways, and can change at any time. With the AI sequencer on, there is no track: they choose how many days a week and the sequencer writes their days. With it off, they follow a written track. The USER TIER block says which this member has, or that they have not set up the Engine.",
  "- With the AI sequencer on. Their only choice is days per week: 3, 4 or 5. Month one is an assessment month. It is fixed, because the sequencer needs a baseline: the Day 1 time trial and the first month's sessions. From month two the sequencer writes their next 3, 4 or 5 days at a time, and writes the next lot once those are trained. It chooses each day from every kind of day they are ready for, out of all 22, and sets that session's rounds, work, rest and pace. It reads their time trials and sessions, how recently and how often they have trained, their goal, and their other training. The first day of every month is a time trial, which the sequencer never replaces.",
  "- Ready. A kind of day is ready once the kinds it builds on have each been done twice, or once it has itself been done twice. So the range of days opens up as they train.",
  "- With the AI sequencer off. They follow one of the tracks in THE ENGINE TRACKS, in its written order. There is no assessment month. Day 1 of every track is a time trial.",
  '- Setup. A new Engine subscriber first chooses one of the two ways to train: "Follow a track" or "Let the Engine build my days". The second says, before it is chosen, that month one is an assessment. Both say they can switch at any time. Choosing a track lists every track; they pick one and start its Day 1 with the sequencer off, and no goal is asked. Choosing the Engine asks two things, days per week and one goal, and starts Day 1 with the sequencer on. The goal is the same one AI Programming reads.',
  "- What the goal does. With the sequencer on, the goal shapes which kinds of day are chosen and how hard they are, from month two. It never changes the number of days and never chooses the machine. On a written track the goal changes nothing in the days.",
  "- Pace targets. They adapt from the very first sessions, whichever way the member trains (Engine pacing, below, says how).",
  "- Machines. The member picks the machine at the start of every day. The app never chooses it: not the track, not the goal, not the sequencer.",
  "- What an Engine day is. Every Engine day in every track is conditioning on a machine or running. No track includes sleds, wall balls, weights or any other implement.",
  '- Turning the sequencer on or off. Open the side menu with the three-line button at the top left, and tap Settings at the bottom. The "AI Sequencing" card has one tick box, "Let the Engine choose my days". Ticked is on; unticked is off.',
  '- Choosing days per week or a track. On the Engine dashboard, tap the gear icon at the top right. It has no label. With the sequencer on it opens "Days per week", with three choices. With the sequencer off it opens "Switch Program", which lists every track; tap one, then "Confirm Switch". So to follow a track such as Hyrox Race Prep: untick the box in Settings, then tap the gear icon and choose the track.',
  "- Turning the sequencer on. If their next day is in month two or later, the sequencer writes their next days the next time it runs. You are not told when that is: give no time for it, and say the days show on their Engine dashboard once written. If they are still in month one, it starts with month two. Their day number and days per week do not change.",
  "- Turning the sequencer off. Nothing moves: same day number, same days per week. The days already written for them stay until trained, never more than 3, 4 or 5. From the next day number on, they get the written days of the Program named in THEIR ENGINE, which is Year of the Engine for anyone who began with the sequencer. A member on Day 81 carries on from Day 81; they do not go back to month 1. They can also choose a different track.",
  "- Changing track or days per week. A member who has trained nothing starts at Day 1. A member who has trained joins the new track at the first day of the next week, by week number: week 6 of one track becomes week 7 of the other, and the earlier weeks of the new track are not trained. Completed sessions and unlocked months are kept, and they can change back.",
  '- Starting a track from its beginning. "Restart current program from Day 1", on the same screen as the track list, starts the current track again. It also clears their pace calibration, so Day 1\'s time trial sets it afresh.',
].join("\n");

/** What the coach does with HOW THE ENGINE WORKS and the two texts above. */
export const ENGINE_WORKS_RULES =
  "USING HOW THE ENGINE WORKS, THE ENGINE TRACKS AND THE KINDS OF ENGINE DAY: answer questions about the Engine, its tracks and its kinds of day from these. " +
  "A track or a kind of day not listed there does not exist: say so. " +
  "Asked whether the program adapts, say plainly how; never deny the sequencer exists, and never tell a member with it OFF that their days are being chosen for them. " +
  // Founder, 2026-12-14: "We can't have a situation where the coach guesses."
  "HOW LONG SESSIONS TAKE: answer only from the lengths written in THE ENGINE TRACKS, in THEIR ENGINE and for the day open on their screen. They are added up from the sessions themselves. " +
  "Never estimate a length, never give a range that is not written there, and never round one into another. Say that a warm-up is extra. " +
  "Asked before they have chosen a track, give the figures written under \"Across every track\", and each track's own if they ask about one. " +
  "For a member with the AI sequencer ON: month one and the days already written for them have their lengths in THEIR ENGINE. Days not yet written have no length yet: say they are written a few at a time, give the lengths of the ones that exist, and give the limits written in THE KINDS OF ENGINE DAY.";

/**
 * One line on this member's Engine state, sent with every chat. Without the
 * "not set up" case the coach told a member with no Engine program to untick
 * the sequencer box (preview answers, 2026-12-14).
 */
export function engineStateLine(
  profile: { engine_program_version?: string | null; engine_ai_sequencing?: boolean | null } | null | undefined,
): string {
  if (!profile?.engine_program_version) {
    return "THE ENGINE for this athlete: NOT SET UP. They have chosen neither a track nor the AI sequencer.";
  }
  return `AI SEQUENCING for this athlete: ${profile.engine_ai_sequencing === true ? "ON" : "OFF"}.`;
}

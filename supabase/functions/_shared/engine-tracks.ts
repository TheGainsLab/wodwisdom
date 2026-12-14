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
 *   engine_workouts         which kind of day each catalog day is
 *   engine_day_types        the name and description of every kind of day
 *
 * Two texts: the tracks, month by month; and the kinds of day, each with its
 * description and the tracks that use it. Facts only — what the coach does
 * with them is said in the chat's own instructions.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type EngineProgramDay, pullEngineProgramDays } from "./member-record.ts";

export const ENGINE_TRACKS_TITLE = "THE ENGINE TRACKS (every track a member can follow, and what is in each, month by month)";
export const ENGINE_DAY_KINDS_TITLE = "THE KINDS OF ENGINE DAY (every kind, what it is, and the tracks that have it)";

export interface EngineTrackRow { id: string; name: string; days_per_week: number; total_days: number; total_months: number; description: string | null }
export interface EngineTracks {
  /** The tracks a member can choose, in the app's own order. */
  programs: EngineTrackRow[];
  /** Each track's days, in order, by track id. */
  days: Record<string, EngineProgramDay[]>;
  /** Every catalog day and the kind of day it is. */
  catalog: Array<{ day_number: number; day_type: string }>;
  /** Every kind of day. */
  dayTypes: Array<{ id: string; name: string; coaching_intent: string | null }>;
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
function kindsByTrack(t: EngineTracks): Map<string, Array<{ position: number; month: number; kind: string }>> {
  const kindOf = new Map(t.catalog.map((c) => [c.day_number, c.day_type]));
  const known = new Set(t.dayTypes.map((d) => d.id));
  const out = new Map<string, Array<{ position: number; month: number; kind: string }>>();
  for (const p of t.programs) {
    out.set(p.id, (t.days[p.id] ?? []).map((d) => {
      const kind = d.engine_workout_day_number != null ? kindOf.get(d.engine_workout_day_number) : undefined;
      if (!kind || !known.has(kind) || d.month == null) {
        throw new Error(`engine tracks: ${p.name} Day ${d.program_sequence_order} has no kind of day or no month in the tables`);
      }
      return { position: d.program_sequence_order, month: d.month, kind };
    }));
  }
  return out;
}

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
  ];
  for (const p of t.programs) {
    const days = byTrack.get(p.id)!;
    const has = [...new Set(days.map((d) => nameOf.get(d.kind)!))].sort();
    const hasNot = allNames.filter((n) => !has.includes(n));
    out.push(
      "",
      `${p.name}: ${p.days_per_week} days a week, ${p.total_days} training days over ${plural(p.total_months, "month")}.${p.description ? ` ${p.description.trim()}` : ""}`,
      `Kinds of day in it (${has.length} of the ${allNames.length}): ${has.join(", ")}.`,
      `Kinds of day not in it: ${hasNot.length ? hasNot.join(", ") : "none"}.`,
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
    }
  }
  return out.join("\n");
}

/** Every kind of day: its description and the tracks that have it. */
export function engineDayKindsText(t: EngineTracks): string {
  const byTrack = kindsByTrack(t);
  const out: string[] = [ENGINE_DAY_KINDS_TITLE];
  for (const kind of [...t.dayTypes].sort((a, b) => a.name.localeCompare(b.name))) {
    const tracks = t.programs.filter((p) => byTrack.get(p.id)!.some((d) => d.kind === kind.id)).map((p) => p.name);
    out.push("", `${kind.name}. In: ${tracks.length ? tracks.join(", ") : "no track"}.`);
    for (const line of (kind.coaching_intent ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) out.push(`  ${line}`);
  }
  return out.join("\n");
}

/** Read the tracks from the app's tables. A failed read is an error. */
export async function loadEngineTracks(supa: SupabaseClient): Promise<EngineTracks> {
  const [programsRes, catalogRes, typesRes] = await Promise.all([
    supa.from("engine_programs").select("id, name, days_per_week, total_days, total_months, description").eq("is_active", true).order("sort_order"),
    // The catalog is program_type 'main_5day': every track's days point into it.
    supa.from("engine_workouts").select("day_number, day_type").eq("program_type", "main_5day").order("day_number").limit(2000),
    supa.from("engine_day_types").select("id, name, coaching_intent"),
  ]);
  for (const [res, what] of [[programsRes, "engine_programs"], [catalogRes, "engine_workouts"], [typesRes, "engine_day_types"]] as const) {
    if (res.error) throw new Error(`${what}: ${res.error.message ?? "read failed"}`);
  }
  const programs = (programsRes.data ?? []) as EngineTrackRow[];
  const dayRows = await Promise.all(programs.map((p) => pullEngineProgramDays(supa, p.id)));
  return {
    programs,
    days: Object.fromEntries(programs.map((p, i) => [p.id, dayRows[i]])),
    catalog: (catalogRes.data ?? []) as EngineTracks["catalog"],
    dayTypes: (typesRes.data ?? []) as EngineTracks["dayTypes"],
  };
}

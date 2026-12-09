/**
 * THEIR ENGINE: the one section of the member's text that says what the
 * member's Engine is. Written from the member record alone (the profile row
 * and the Engine in full, member-record.ts EngineDetailRows). Pure: nothing
 * is read here.
 *
 * Founder, 2026-12-09: "info should be in one place, one time." Each fact is
 * written once: where they are in the program, their time trials, each
 * session type and machine with its numbers, and the days ahead. The other
 * sessions are in what they logged; a time trial is here only, with the
 * effort and heart rate they logged for it. How a target is worked out is
 * the same for every member and is in the chat's product facts.
 *
 * Facts and arithmetic only (counts, averages, the best). Nothing here says
 * what a number means: the reader judges.
 */
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { describeEngineDay } from "./engine-day-text.ts";
import { resetCutoff } from "./engine-reset.ts";
import { restartAtFor } from "./engine-restart.ts";
import { type EngineDetailRows, engineSettingsOf, type ProfileRow } from "./member-record.ts";

type Row = Record<string, unknown>;
type Day = CatalogEngineDay & { id?: string };

/** How many days ahead are written out. */
export const ENGINE_SECTION_DAYS_AHEAD = 10;
/** How many earlier time trials are listed after the current one. */
const EARLIER_TRIALS = 5;
/** A time trial and its session are saved by the day page one after the
 *  other: the session saved within this many seconds of the trial is its own. */
const SAVED_TOGETHER_SECONDS = 10;

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const one = (n: number) => String(Math.round(n * 10) / 10);
const words = (v: string) => v.replace(/_/g, " ");
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
/** A pace is per minute, except watts, which is already a rate. */
const paceUnit = (units: string) => (units === "watts" ? "watts" : `${units}/min`);

/** The member's Engine as one text. "" when they have no Engine program, no
 *  completed session and no time trial. */
export function engineSectionText(profile: ProfileRow | null, engine: EngineDetailRows, opts: { openDay?: number | null } = {}): string {
  const p = (profile ?? {}) as Row;
  const { track } = engineSettingsOf(profile);
  const sessions = engine.sessions as Row[];
  const trials = (engine.timeTrials as Row[]).filter((t) => (num(t.calculated_rpm) ?? 0) > 0 && str(t.modality));
  if (!track && sessions.length === 0 && trials.length === 0) return "";

  const catalog = engine.program;
  const typeName = new Map(catalog.dayTypes.map((t) => [t.id, t.name]));
  const nameOfType = (id: string) => typeName.get(id) ?? words(id);
  const programName = (id: string) => catalog.programs.find((x) => x.id === id)?.name ?? id;
  const out: string[] = [];

  // ── Where they are ────────────────────────────────────────────────────────
  const currentDay = typeof p.engine_current_day === "number" && p.engine_current_day >= 1 ? p.engine_current_day : null;
  if (track) {
    const name = programName(track);
    const total = catalog.programs.find((x) => x.id === track)?.total_days ?? null;
    const at = currentDay != null ? catalog.days.find((d) => d.program_sequence_order === currentDay) : undefined;
    out.push(
      `Program: ${name}.` +
        (currentDay != null ? ` Their next session is Day ${currentDay}${total ? ` of ${total}` : ""}${at ? ` (Month ${at.month}, Week ${at.week_number})` : ""}.` : ""),
    );
    if (name !== "Year of the Engine") out.push(`"Year of the Engine" is the product they pay for; "${name}" is the program they chose inside it.`);
    const unlocked = num(p.engine_months_unlocked);
    if (unlocked != null) {
      const through = catalog.days.filter((d) => d.month != null && d.month <= unlocked).at(-1)?.program_sequence_order;
      out.push(`Months unlocked: ${unlocked}${through != null ? ` (through Day ${through})` : ""}.`);
    }
  }

  // ── The programs they have trained on ─────────────────────────────────────
  const byProgram = new Map<string, { n: number; first: string; last: string }>();
  for (const s of sessions) {
    const program = str(s.program_version), date = str(s.date);
    if (!program || !date) continue;
    const g = byProgram.get(program);
    if (!g) byProgram.set(program, { n: 1, first: date, last: date });
    else { g.n++; if (date < g.first) g.first = date; if (date > g.last) g.last = date; }
  }
  const span = (g: { first: string; last: string }) => (g.first === g.last ? g.first : `${g.first} to ${g.last}`);
  for (const [program, g] of [...byProgram.entries()].sort((a, b) => a[1].first.localeCompare(b[1].first))) {
    out.push(program === track
      ? `On this program: ${count(g.n, "completed session")}, ${span(g)}.`
      : `On another program (${programName(program)}): ${count(g.n, "completed session")}, ${span(g)}.`);
  }
  if (track && [...byProgram.keys()].some((k) => k !== track)) {
    out.push("A member who changes program joins the new one at the matching week, so the days before their first session on this program were not trained on it. A day number always means this program.");
  }
  const resetAt = resetCutoff(p.engine_reset_at);
  if (resetAt) out.push(`Their Engine was reset on ${resetAt.slice(0, 10)} (their access had ended): they began again from Day 1 with a new time trial, and their targets use only what they have logged since.`);
  const restartAt = track ? restartAtFor(p.engine_restarts, track) : null;
  if (restartAt) out.push(`They restarted this program on ${restartAt.slice(0, 10)}.`);
  const chosen = (engine.preferences as Row[]).find((r) => r.modality === "last_selected");
  if (chosen && str(chosen.secondary_unit)) {
    out.push(`Machine they chose last: ${words(String(chosen.secondary_unit))}${str(chosen.primary_unit) ? `, in ${chosen.primary_unit}` : ""}.`);
  }

  // ── Time trials ───────────────────────────────────────────────────────────
  const trialLines: string[] = [];
  const byMachine = new Map<string, Row[]>();
  for (const t of trials) {
    const key = `${t.modality}|${str(t.units) ?? ""}`;
    byMachine.set(key, [...(byMachine.get(key) ?? []), t]);
  }
  // The effort and heart rate logged for a time trial are on its session: the
  // completed time-trial session on that machine and unit that was saved with it.
  const trialSessions = sessions.filter((s) => s.day_type === "time_trial");
  const savedAt = (r: Row) => Date.parse(String(r.created_at ?? ""));
  const felt = (t: Row): string => {
    const s = trialSessions.find((x) => x.modality === t.modality && (str(x.units) ?? "") === (str(t.units) ?? "") &&
      Math.abs(savedAt(x) - savedAt(t)) <= SAVED_TOGETHER_SECONDS * 1000);
    if (!s) return "";
    const rpe = num(s.perceived_exertion), avg = num(s.average_heart_rate), peak = num(s.peak_heart_rate);
    const hr = [avg ? `avg ${avg}` : "", peak ? `peak ${peak}` : ""].filter(Boolean).join("/");
    return [rpe ? `RPE ${rpe}` : "", hr ? `HR ${hr}` : ""].filter(Boolean).map((x) => `, ${x}`).join("");
  };
  for (const [key, rows] of byMachine) {
    const [modality, units] = key.split("|");
    // The record holds them newest first.
    const current = rows.find((t) => t.is_current === true);
    const earlier = rows.filter((t) => t !== current).slice(0, EARLIER_TRIALS)
      .map((t) => `${one(num(t.calculated_rpm)!)} (${t.date}${felt(t)})`).join("; ");
    const head = `- ${words(modality)}${units ? ` in ${units}` : ""}: `;
    trialLines.push(current
      ? `${head}${one(num(current.calculated_rpm)!)} ${paceUnit(units)}, ${current.date}${felt(current)}${earlier ? `; before it ${earlier}` : ""}`
      : `${head}none in force; before ${earlier}`);
  }
  const trialMachines = new Set(trials.map((t) => String(t.modality)));
  const untested = [...new Set(sessions.map((s) => str(s.modality)).filter((m): m is string => !!m && !trialMachines.has(m)))];
  for (const m of untested) trialLines.push(`- ${words(m)}: none`);
  if (trialLines.length) {
    out.push("", "Time trials, by machine and unit (the one in force sets every target on that machine and unit; newest first):", ...trialLines);
  }

  // ── The days ahead ────────────────────────────────────────────────────────
  const ahead = currentDay != null ? catalog.days.filter((d) => d.program_sequence_order >= currentDay) : [];
  const written = new Map((engine.sequencedDays as unknown as Array<Day & { id: string }>).map((d) => [d.id, d]));
  const catalogDay = new Map((catalog.daysAhead as unknown as Day[]).map((d) => [d.day_number, d]));
  const inForce = new Map((engine.dayOverrides as Row[]).filter((o) => o.program_version === track).map((o) => [o.sequence_position as number, o]));
  const dayAt = (d: { program_sequence_order: number; engine_workout_day_number: number | null }) => {
    const o = inForce.get(d.program_sequence_order);
    const own = o && typeof o.engine_workout_id === "string" ? written.get(o.engine_workout_id) : undefined;
    return { day: own ?? (d.engine_workout_day_number != null ? catalogDay.get(d.engine_workout_day_number) : undefined), sequenced: !!own, reason: own ? str(o!.reason) : null };
  };
  const nextTrial = ahead.find((d) => dayAt(d).day?.day_type === "time_trial");
  if (nextTrial) out.push(`Next scheduled time trial: Day ${nextTrial.program_sequence_order}.`);

  // ── Each session type on each machine ─────────────────────────────────────
  const groups = new Map<string, Row[]>();
  for (const s of sessions) {
    const type = str(s.day_type), modality = str(s.modality);
    // A time trial is in the list above.
    if (!type || !modality || type === "time_trial") continue;
    const key = `${type}|${modality}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const typeLines: string[] = [];
  for (const [key, rows] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    const [type, modality] = key.split("|");
    const bits: string[] = [count(rows.length, "session")];
    const pacing = (engine.pacing as Row[]).find((m) => m.day_type === type && m.modality === modality);
    const hasTarget = rows.some((s) => num(s.target_pace) != null);
    const average = num(pacing?.rolling_avg_ratio);
    if (!hasTarget) bits.push("no target");
    else if (average != null) bits.push(`last-five average ${average.toFixed(2)}`);
    for (const units of [...new Set(rows.map((s) => str(s.units)).filter((u): u is string => !!u))]) {
      const of = rows.filter((s) => s.units === units);
      const paces = of.map((s) => num(s.actual_pace)).filter((x): x is number => x != null);
      const outputs = of.map((s) => num(s.total_output)).filter((x): x is number => x != null);
      if (paces.length) bits.push(`best pace ${one(Math.max(...paces))} ${paceUnit(units)}`, `average pace ${one(mean(paces))} ${paceUnit(units)}`);
      if (outputs.length) bits.push(`average output ${one(mean(outputs))} ${units}`);
    }
    typeLines.push(`- ${nameOfType(type)} on ${words(modality)}: ${bits.join("; ")}`);
  }
  if (typeLines.length) {
    out.push(
      "",
      "Each session type on each machine, over every completed session on any program (\"last-five average\" is the average of their last five actual pace ÷ target pace on it: it sets their next target there):",
      ...typeLines,
    );
  }

  // ── What is coming ────────────────────────────────────────────────────────
  const next = ahead.slice(0, ENGINE_SECTION_DAYS_AHEAD);
  if (next.length) {
    out.push("", `Their next ${count(next.length, "day")}, as their day pages show them (the first is their next session):`);
    for (const d of next) {
      // The day page open on their screen is written once, in its own section.
      if (d.program_sequence_order === opts.openDay) {
        out.push(`- Day ${d.program_sequence_order} (Month ${d.month}, Week ${d.week_number}): the day page open on their screen now`);
        continue;
      }
      const { day, sequenced, reason } = dayAt(d);
      const what = day ? describeEngineDay(day) : "";
      out.push(
        `- Day ${d.program_sequence_order} (Month ${d.month}, Week ${d.week_number})${day ? `: ${nameOfType(day.day_type)}` : ""}${what ? ` — ${what}` : ""}` +
          (sequenced ? `. Written for them by the AI sequencer${reason ? `; their day page says: "${reason}"` : ""}` : ""),
      );
    }
  }

  return out.join("\n");
}

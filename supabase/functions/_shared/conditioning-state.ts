/**
 * What the SEQUENCER reads about an Engine member's conditioning: their
 * conditioning curve, then how long since their last session and how many
 * sessions they did lately (sequencerConditioning).
 *
 * Only the sequencer reads this. The chat and the briefing read the member's
 * Engine in THEIR ENGINE of the member's text (engine-section.ts); until
 * 2026-12-09 this file also wrote them a signals block, an analytics block
 * and a session history, which repeated it.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { computeAthleteContinuum, type PdCurves, type StoredCurve } from "./engine-continuum-io.ts";
import { resetCutoff, sinceReset } from "./engine-reset.ts";
import { ECHO_BIKE_CAL_CURVE_V1, type EngineCurve, formatCurveForPrompt, type PdCurvePoint, type ReplayResult, summarizeCurve, type TrialInput } from "./engine-continuum.ts";
import type { EngineMember } from "./member-record.ts";

export interface SessionRow {
  date: string;
}

function daysBetween(a: string, b: Date): number {
  const d = new Date(a + "T00:00:00Z").getTime();
  return Math.round((b.getTime() - d) / 86400000);
}

/** The sequencer's non-curve signals: days since the last session, and the
 *  sessions done in the last 28 and 90 days beside what the cadence implies. */
export function formatSequencerSignals(inputs: { sessions: SessionRow[]; now?: Date; daysPerWeek?: number | null }): string {
  const now = inputs.now ?? new Date();
  const dates = inputs.sessions.map((s) => s.date).filter(Boolean).sort();
  if (dates.length === 0) return "";
  const within = (days: number) => dates.filter((d) => daysBetween(d, now) <= days && daysBetween(d, now) >= 0).length;
  const expected = inputs.daysPerWeek && inputs.daysPerWeek > 0 ? inputs.daysPerWeek * 4 : null;
  return [
    `Days since last completed session: ${daysBetween(dates[dates.length - 1], now)}.`,
    `Adherence: ${within(28)} sessions in the last 28 days` +
      (expected != null ? ` (the program's cadence implies ${expected})` : "") +
      `; ${within(90)} in the last 90.`,
  ].join("\n");
}

// ─── The athlete's conditioning curve ────────────────────────────────────────

export interface ContinuumBlock {
  /** "" when the athlete has no Engine sessions */
  text: string;
  /** The reference curve of the athlete's primary machine (for the catalogue's "can reach" lines). */
  primaryCurve: PdCurvePoint[];
  primaryMachine: string | null;
}

const EMPTY_CONTINUUM: ContinuumBlock = { text: "", primaryCurve: ECHO_BIKE_CAL_CURVE_V1, primaryMachine: null };

/** The member's time trials that have a pace, oldest first, as the stored-curve reader takes them. */
function trialsWithPace(member: EngineMember): StoredCurveTrial[] {
  return [...(member.engine.timeTrials as unknown as Array<{ modality: string; units: string | null; calculated_rpm: number | null; date: string; created_at?: string | null }>)]
    .reverse().filter((t) => t.calculated_rpm != null)
    .map((t) => ({ modality: t.modality, units: t.units ?? null, calculated_rpm: Number(t.calculated_rpm), date: t.date, created_at: t.created_at ?? null }));
}

/**
 * The athlete's conditioning curve as the prompt block (band table, trials,
 * flags), from the member's Engine facts. `refresh: true` (the sequencer)
 * recomputes the curve first, so a session logged this morning is
 * folded in, and writes it unless `write` is false; if that fails it uses the
 * stored curve (logged loudly), never "". `refresh: false` reads what is stored.
 */
export async function continuumBlock(supa: SupabaseClient, member: EngineMember, curves: PdCurves, opts: { refresh: boolean; write?: boolean }): Promise<ContinuumBlock> {
  let refreshFailed = false;
  if (opts.refresh) {
    try {
      // write:false computes the same fresh curve and stores nothing (a dry run).
      const r = await computeAthleteContinuum(supa, member, curves, { write: opts.write !== false });
      if (!r) return EMPTY_CONTINUUM;
      const primary = primaryMachine(r.trials, r.results.map((x) => `${x.modality}|${x.units ?? ""}`), curves);
      return { text: formatCurveForPrompt(r.curve, r.regions, r.trials), ...primary };
    } catch (err) {
      refreshFailed = true;
      console.error(JSON.stringify({ tag: "continuum_refresh_failed", user: member.userId, error: err instanceof Error ? err.message : String(err) }));
    }
  }
  return storedContinuumFromRows(
    member.profile as StoredCurveProfile | null,
    member.engine.sessions as unknown as StoredCurveSession[],
    trialsWithPace(member),
    curves,
    { refreshFailed },
  );
}

export type StoredCurveProfile = { engine_curve?: StoredCurve | null; engine_reset_at?: unknown };
export type StoredCurveSession = { date: string; modality: string | null; units: string | null; continuum_effort_s: number | null; continuum_sustain: number | null; continuum_evidence: string | null; created_at: string | null };
export type StoredCurveTrial = { modality: string; units: string | null; calculated_rpm: number; date: string; created_at: string | null };

/**
 * The stored curve as the prompt block, from rows already read: the profile's
 * curve and reset date, every completed session, every time trial that has a
 * pace, and the reference curves. No database read.
 */
export function storedContinuumFromRows(
  prof: StoredCurveProfile | null,
  sess: StoredCurveSession[],
  tts: StoredCurveTrial[],
  loaded: PdCurves,
  opts: { refreshFailed?: boolean } = {},
): ContinuumBlock {
  const refreshFailed = opts.refreshFailed === true;
  const stored = prof?.engine_curve ?? null;
  if (!stored?.nodes) return EMPTY_CONTINUUM;
  // Engine reset (2026-11-21): the stored curve of a reset athlete is built
  // from sessions and trials since the reset only; describe it with the same.
  const resetAt = resetCutoff(prof?.engine_reset_at);
  const rows = sinceReset(sess, resetAt);
  // summarizeCurve reads date / evidence / effort_seconds / sustain only
  const results = rows.map((x) => ({
    date: x.date,
    effort_seconds: x.continuum_effort_s,
    sustain: x.continuum_sustain != null ? Number(x.continuum_sustain) : null,
    evidence: (x.continuum_evidence ?? "no_curve") as ReplayResult["sessions"][number]["evidence"],
  })) as unknown as ReplayResult["sessions"];
  const machines = rows.map((x) => `${x.modality ?? "unknown"}|${x.units ?? ""}`);
  const trials: TrialInput[] = sinceReset(tts, resetAt)
    .map((t) => ({ modality: t.modality, units: t.units, pace: Number(t.calculated_rpm), date: t.date }));
  // A stored curve can carry an UNCALIBRATED flag for a machine that HAS a
  // time trial: curves computed before 2026-11-26 raised it for any session
  // logged ahead of the first trial, and a stored curve is only recomputed
  // when the athlete next trains. The trials are loaded right here, so a flag
  // they contradict is never passed on (2026-11-26: bad information from the
  // coach costs the member's trust).
  const storedFlags = currentUncalibratedOnly(stored.flags ?? [], trials);
  const curve: EngineCurve = { version: stored.version, nodes: stored.nodes, flags: storedFlags, as_of: stored.as_of ?? null, awaiting_right_anchor: stored.awaiting_right_anchor ?? false };
  const regions = summarizeCurve(curve, results);
  const primary = primaryMachine(trials, machines, loaded);
  const text = formatCurveForPrompt(curve, regions, trials) + (refreshFailed ? "\n(stored curve — inline refresh failed; see the function log)" : "");
  return { text, ...primary };
}

/** Stored flags with any UNCALIBRATED:<machine|unit> removed when that machine
 *  and unit has a time trial. Every other flag is passed through untouched. */
export function currentUncalibratedOnly(flags: string[], trials: Array<{ modality: string; units: string | null }>): string[] {
  const withTrial = new Set(trials.map((t) => `${t.modality}|${t.units ?? ""}`));
  return flags.filter((f) => !(f.startsWith("UNCALIBRATED:") && withTrial.has(f.slice("UNCALIBRATED:".length))));
}

/** The machine the athlete is sequenced on: the most recent trial's machine
 *  that has a reference curve; else the most-trained machine with one; else
 *  the Echo. */
function primaryMachine(trials: TrialInput[], sessionMachines: string[], curves: PdCurves): { primaryCurve: PdCurvePoint[]; primaryMachine: string | null } {
  const latestTrial = [...trials].sort((a, b) => (a.date < b.date ? 1 : -1)).map((t) => `${t.modality}|${t.units ?? ""}`).find((k) => curves[k]);
  if (latestTrial) return { primaryCurve: curves[latestTrial], primaryMachine: latestTrial };
  const counts = new Map<string, number>();
  for (const m of sessionMachines) if (curves[m]) counts.set(m, (counts.get(m) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (top) return { primaryCurve: curves[top], primaryMachine: top };
  return { primaryCurve: ECHO_BIKE_CAL_CURVE_V1, primaryMachine: null };
}

/**
 * What the SEQUENCER reads (Phase 1): the athlete's conditioning curve, then
 * days since the last session and adherence. Nothing else — the per-type ratio
 * table and the analytics dump are gone from its prompt. `text` is "" when the
 * athlete has no Engine data. Every member row comes from the member's Engine facts.
 */
export async function sequencerConditioning(
  supa: SupabaseClient,
  member: EngineMember,
  curves: PdCurves,
  opts: { daysPerWeek: number | null; recentDays?: number },
): Promise<ContinuumBlock> {
  const recentDays = opts.recentDays ?? 90;
  const cutoff = new Date(Date.now() - recentDays * 86400000).toISOString().slice(0, 10);
  const continuum = await continuumBlock(supa, member, curves, { refresh: true });
  const recent = (member.engine.sessions as unknown as SessionRow[]).filter((x) => x.date >= cutoff);
  const signals = formatSequencerSignals({ sessions: recent, daysPerWeek: opts.daysPerWeek });
  if (!continuum.text && !signals) return continuum;
  const text = [continuum.text, signals].filter(Boolean).join("\n");
  return { ...continuum, text };
}

/**
 * engine-targets — the pace target for one work segment (Phase 2,
 * docs/conditioning_continuum_phase2_plan.md §2–§4).
 *
 *   curve mode   target = trial × R_machine(work) × share^k × M_athlete(D(p_asked)),  ≥ the delivered-pace floor
 *   legacy mode  target = trial × centre(paceRange) × rolling_ratio      (today's day page, verbatim)
 *
 * The share is a share of EFFORT, and it is a function of the bout's duration
 * (decided 2026-11-17, after the first production preview): the catalogue's
 * pace fraction was authored for Echo calories, so
 *   share(work) = fraction / R_echo(work)
 * — on the Echo the ask equals the catalogue fraction exactly; on another
 * machine it is that ask translated at equal effort, k converting the share
 * to the machine's pace (1 fan-bike calories, 0.30 Concept2 metres, 0.73 C2
 * calories, ≈0.45 running). A block carrying its own intensityShare (a
 * sequenced day from rollout stage 3) uses that instead. M then scales the
 * ask; the delivered-pace floor keeps it from falling below ~97 % of what the
 * athlete has recently delivered on this day type and machine (misses on
 * other day types share the band's M). Exceptions keep today's shape: max
 * efforts have no target; the zone 2 family and Base/Flux segments are
 * authored fractions; a machine/unit without a reference curve uses the
 * authored fraction; no current trial → no number.
 *
 * Pure. Both the targets function and its tests use this; nothing else
 * computes a target.
 */

import { balancedBout, balancedPaceMultiple, ECHO_BIKE_CAL_CURVE_V1, effortBandOf, type EngineCurve, mAtEffort, type PdCurvePoint } from "./engine-continuum.ts";

/** The catalogue's pace fractions were authored for Echo-bike calories: the reference for deriving a share from a fraction. */
export const SHARE_REFERENCE_CURVE: PdCurvePoint[] = ECHO_BIKE_CAL_CURVE_V1;
/** Day types whose paced work is a zone-2 dose: always the authored fraction. */
export const ZONE2_DAY_TYPES = new Set(["endurance", "polarized", "flux", "flux_stages"]);

export type TargetBasis = "curve" | "legacy" | "authored" | "max_effort" | "no_curve" | "no_trial" | "rocket_b";

export interface TargetBlockParams {
  rounds?: number | number[] | string;
  workDuration?: number | number[] | string;
  paceRange?: number[] | string;
  basePace?: number[] | string;
  fluxPaceRange?: number[] | string;
  /** Phase 2: [min,max] share of the balanced max for the bout (a share of effort). Absent → authored fraction. */
  intensityShare?: number[];
  workProgression?: string;
  paceProgression?: string;
  paceIncrement?: number;
  fluxStartIntensity?: number;
  fluxIncrement?: number;
  [k: string]: unknown;
}

export interface TargetSegment {
  /** Work | Base | Flux | BURST | Max Effort */
  label: string;
  duration_seconds: number;
  round_index: number;
  /** rounds in the block (for per-round progressions) */
  rounds: number;
}

export interface TargetContext {
  mode: "curve" | "legacy";
  /** the current trial's pace on this machine/unit, units per minute; null = no current trial */
  trialPace: number | null;
  /** this machine/unit's reference curve; null = none authored */
  machineCurve: PdCurvePoint[] | null;
  /** exponent converting a share of effort to a share of this machine's pace */
  kEffort: number | null;
  athleteCurve: EngineCurve | null;
  /** legacy only: engine_user_performance_metrics.rolling_avg_ratio for (day_type, modality) */
  rollingRatio?: number | null;
  /** legacy only: sequenced days ('gen:' program) own their intensity — no rolling multiplier */
  isGenerated?: boolean;
  /** weekly cap (§4): the target last shown for this band on this machine within 7 days, and the trial it used */
  previous?: { band: string; target_pace: number; trial_pace: number } | null;
  /** the day type (zone 2 family → authored) */
  dayType?: string | null;
  /** curve mode: never ask below this pace (units/min) — ~97 % of the median delivered pace on this day type and machine in the last 28 days */
  deliveredFloor?: number | null;
}

export interface SegmentTarget {
  /** units per minute; null when there is nothing to ask (max effort, no trial) */
  target_pace: number | null;
  basis: TargetBasis;
  /** the fraction of trial actually asked (curve: p_asked × M; legacy/authored: centre × rolling) */
  fraction: number | null;
  p_balanced?: number;
  share?: number;
  p_asked?: number;
  m?: number;
  band?: string;
  effort_seconds?: number;
  /** true when the weekly cap bound the number */
  capped?: boolean;
  /** true when the delivered-pace floor lifted the number */
  floored?: boolean;
}

export const WEEKLY_CAP = 0.05;
/** the delivered-pace floor: this share of the recent median delivered pace */
export const DELIVERED_FLOOR = 0.97;

function pair(v: unknown): [number, number] | null {
  if (Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number") return [v[0], v[1]];
  if (Array.isArray(v) && v.length === 1 && typeof v[0] === "number") return [v[0], v[0]];
  return null;
}

/** The authored pace key for a segment, as the day page chooses it. */
function paceForSegment(block: TargetBlockParams, seg: TargetSegment): number[] | string | undefined {
  if (seg.label === "Flux") return block.fluxPaceRange ?? block.paceRange;
  if (seg.label === "Base") return block.basePace ?? block.paceRange;
  return block.paceRange;
}

function isMaxEffort(block: TargetBlockParams, seg: TargetSegment): boolean {
  const pace = paceForSegment(block, seg);
  return pace === "max_effort" || seg.label === "BURST" || seg.label === "Max Effort";
}

/** Per-round value on a rising progression: lo + r × increment, increment defaulting to the range span over the rounds. */
function progressed(range: [number, number], seg: TargetSegment, increment?: number): number {
  const inc = increment ?? (seg.rounds > 1 ? (range[1] - range[0]) / (seg.rounds - 1) : 0);
  return range[0] + seg.round_index * inc;
}

/** Today's authored fraction for the segment (centre of the range; progressions per round; flux stages by step). */
export function authoredFraction(block: TargetBlockParams, seg: TargetSegment): number | null {
  if (isMaxEffort(block, seg)) return null;
  if (seg.label === "Flux" && block.workProgression === "progressive_flux_intensity") {
    // No start or step stored: no fraction, so no target, for the part (D114). Every stored day has both.
    if (typeof block.fluxStartIntensity !== "number" || typeof block.fluxIncrement !== "number") return null;
    return block.fluxStartIntensity + seg.round_index * block.fluxIncrement;
  }
  const range = pair(paceForSegment(block, seg));
  if (!range) return null;
  if (seg.label === "Work" && block.paceProgression === "increasing" && seg.rounds > 1) return progressed(range, seg, block.paceIncrement);
  return (range[0] + range[1]) / 2;
}

/** Today's target, verbatim: trial × fraction × rolling (rolling = 1 on sequenced days). */
export function legacyTarget(block: TargetBlockParams, seg: TargetSegment, ctx: TargetContext): SegmentTarget {
  if (isMaxEffort(block, seg)) return { target_pace: null, basis: "max_effort", fraction: null };
  const f = authoredFraction(block, seg);
  if (f == null) return { target_pace: null, basis: "max_effort", fraction: null };
  if (ctx.trialPace == null || ctx.trialPace <= 0) return { target_pace: null, basis: "no_trial", fraction: f };
  const rolling = ctx.isGenerated ? 1 : (ctx.rollingRatio ?? 1);
  return { target_pace: ctx.trialPace * f * rolling, basis: "legacy", fraction: f * rolling };
}

/** The share for this segment: the block's own intensityShare when it carries
 *  one (centre, or per round on a rising progression); else derived from the
 *  authored fraction at THIS bout's duration against the reference (Echo) curve. */
function shareForSegment(block: TargetBlockParams, seg: TargetSegment): number | null {
  const range = pair(block.intensityShare);
  if (range) {
    if (seg.label === "Work" && block.paceProgression === "increasing" && seg.rounds > 1) return progressed(range, seg);
    return (range[0] + range[1]) / 2;
  }
  const f = authoredFraction(block, seg);
  if (f == null) return null;
  return f / balancedPaceMultiple(SHARE_REFERENCE_CURVE, Math.max(1, seg.duration_seconds));
}

/** Phase 2 target for one work segment. */
export function segmentTarget(block: TargetBlockParams, seg: TargetSegment, ctx: TargetContext): SegmentTarget {
  if (ctx.mode === "legacy") return legacyTarget(block, seg, ctx);
  if (isMaxEffort(block, seg)) return { target_pace: null, basis: "max_effort", fraction: null };
  if (ctx.trialPace == null || ctx.trialPace <= 0) return { target_pace: null, basis: "no_trial", fraction: null };

  // Base / Flux segments and the zone 2 family are authored fractions (zone 2 is a dose, not a max).
  const share = seg.label === "Work" && !ZONE2_DAY_TYPES.has(ctx.dayType ?? "") ? shareForSegment(block, seg) : null;
  if (share == null) {
    const f = authoredFraction(block, seg);
    if (f == null) return { target_pace: null, basis: "max_effort", fraction: null };
    return { target_pace: ctx.trialPace * f, basis: "authored", fraction: f };
  }
  // A machine curve without its effort constant is not a curve to work from.
  if (!ctx.machineCurve || ctx.machineCurve.length < 2 || ctx.kEffort == null) {
    const f = authoredFraction(block, seg);
    if (f == null) return { target_pace: null, basis: "max_effort", fraction: null };
    return { target_pace: ctx.trialPace * f, basis: "no_curve", fraction: f };
  }

  const work = Math.max(1, seg.duration_seconds);
  const pBalanced = balancedPaceMultiple(ctx.machineCurve, work);
  const k = ctx.kEffort;
  const pAsked = pBalanced * Math.pow(share, k);
  const effort = balancedBout(ctx.machineCurve, pAsked);
  const band = effortBandOf(effort);
  const m = mAtEffort(ctx.athleteCurve, effort);
  let target = ctx.trialPace * pAsked * m;
  let capped = false;
  // Weekly cap (§4): ±5 % against the target shown for this band within 7 days — unless the trial changed.
  const prev = ctx.previous;
  if (prev && prev.band === band && prev.target_pace > 0 && Math.abs(prev.trial_pace - ctx.trialPace) < 1e-9) {
    const lo = prev.target_pace * (1 - WEEKLY_CAP), hi = prev.target_pace * (1 + WEEKLY_CAP);
    const bound = Math.min(hi, Math.max(lo, target));
    capped = bound !== target;
    target = bound;
  }
  // Delivered-pace floor: never below ~97 % of what the athlete has recently
  // delivered on this day type and machine. A lower bound only — it lifts nothing.
  let floored = false;
  if (ctx.deliveredFloor != null && ctx.deliveredFloor > 0 && target < ctx.deliveredFloor) {
    target = ctx.deliveredFloor;
    floored = true;
  }
  return {
    target_pace: target,
    basis: "curve",
    fraction: target / ctx.trialPace,
    p_balanced: pBalanced,
    share,
    p_asked: pAsked,
    m,
    band,
    effort_seconds: effort,
    capped,
    floored,
  };
}

// ─── A whole day ──────────────────────────────────────────────────────────────

import { type CatalogEngineDay, resolveSegments } from "./engine-block-resolve.ts";

export interface DaySegmentTargets {
  label: string;
  round_index: number;
  duration_seconds: number;
  curve: SegmentTarget;
  legacy: SegmentTarget;
}
export interface DayBlockTargets {
  block_index: number;
  rounds: number;
  segments: DaySegmentTargets[];
}
export interface DayTargets {
  blocks: DayBlockTargets[];
  /** duration-weighted mean fraction of trial over targeted work segments, per mode (null when nothing is targeted) */
  curve_fraction: number | null;
  legacy_fraction: number | null;
}

/** The last target shown for each band on this machine within 7 days, for the weekly cap. */
export type PreviousByBand = Record<string, { target_pace: number; trial_pace: number }>;

/** Both formulas for every work segment of a day. `base` carries everything but `mode`/`previous`. */
export function dayTargets(day: CatalogEngineDay, baseIn: Omit<TargetContext, "mode" | "previous">, previousByBand: PreviousByBand = {}): DayTargets {
  const base = { ...baseIn, dayType: baseIn.dayType ?? day.day_type };
  const segs = resolveSegments(day).filter((s) => s.type === "work");
  const blockParams = [day.block_1_params, day.block_2_params, day.block_3_params, day.block_4_params] as Array<TargetBlockParams | null>;
  const roundsByBlock = new Map<number, number>();
  for (const s of segs) roundsByBlock.set(s.block_index, Math.max(roundsByBlock.get(s.block_index) ?? 0, s.round_index + 1));
  const blocks: DayBlockTargets[] = [];
  let cw = 0, cs = 0, lw = 0, ls = 0;
  for (const s of segs) {
    const bp = blockParams[s.block_index] ?? {};
    const rounds = roundsByBlock.get(s.block_index) ?? 1;
    const seg: TargetSegment = { label: s.label, duration_seconds: s.duration_seconds, round_index: s.round_index, rounds };
    // the cap needs the band first: compute once uncapped to learn it, then with its previous
    const probe = segmentTarget(bp, seg, { ...base, mode: "curve" });
    const previous = probe.band && previousByBand[probe.band] ? { band: probe.band, ...previousByBand[probe.band] } : null;
    const curve = previous ? segmentTarget(bp, seg, { ...base, mode: "curve", previous }) : probe;
    const legacy = segmentTarget(bp, seg, { ...base, mode: "legacy" });
    let b = blocks.find((x) => x.block_index === s.block_index);
    if (!b) { b = { block_index: s.block_index, rounds, segments: [] }; blocks.push(b); }
    b.segments.push({ label: s.label, round_index: s.round_index, duration_seconds: s.duration_seconds, curve, legacy });
    if (curve.fraction != null) { cw += s.duration_seconds; cs += s.duration_seconds * curve.fraction; }
    if (legacy.fraction != null) { lw += s.duration_seconds; ls += s.duration_seconds * legacy.fraction; }
  }
  return { blocks, curve_fraction: cw > 0 ? cs / cw : null, legacy_fraction: lw > 0 ? ls / lw : null };
}

/** The per-band "last shown" map from a stored snapshot (engine_workout_sessions.targets). */
export function previousFromSnapshot(snapshot: { trial?: { pace?: number | null } | null; blocks?: Array<Array<{ basis?: string; band?: string; target_pace?: number | null }>> } | null): PreviousByBand {
  const out: PreviousByBand = {};
  const trial = snapshot?.trial?.pace;
  if (!snapshot?.blocks || trial == null) return out;
  for (const block of snapshot.blocks) for (const s of block) {
    if (s.basis === "curve" && s.band && s.target_pace != null) out[s.band] = { target_pace: s.target_pace, trial_pace: trial };
  }
  return out;
}

/** ~97 % of the median delivered pace over recent completed sessions (units/min), or null with no sessions. */
export function deliveredPaceFloor(paces: Array<number | null | undefined>): number | null {
  const xs = paces.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  const median = xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
  return median * DELIVERED_FLOOR;
}

/** Rocket Races B re-races A's intervals: its target is the preceding A
 *  session's actual pace, in both modes (the day page's rule). Applied to every
 *  work segment that would otherwise be targeted; max efforts stay untargeted. */
export function applyRocketB(targets: DayTargets, aPace: number, trialPace: number | null): DayTargets {
  const fraction = trialPace && trialPace > 0 ? aPace / trialPace : null;
  const seg = (t: SegmentTarget): SegmentTarget => (t.basis === "max_effort" ? t : { target_pace: aPace, basis: "rocket_b", fraction });
  const blocks = targets.blocks.map((b) => ({ ...b, segments: b.segments.map((s) => ({ ...s, curve: seg(s.curve), legacy: seg(s.legacy) })) }));
  return { blocks, curve_fraction: fraction, legacy_fraction: fraction };
}

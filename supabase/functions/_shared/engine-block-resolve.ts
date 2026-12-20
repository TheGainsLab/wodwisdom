/**
 * engine-block-resolve.ts — resolve catalog Engine days into render-ready,
 * seam-shippable form (SERVICE_API_CONTRACT v2 §2.1, the generation rule).
 *
 * PURE port of the retail runner's expansion logic (EngineTrainingDayPage.tsx:
 * generateSegments / resolveRest / calculateIntervalGoal semantics). Durations
 * land as concrete SECONDS; paces ship as FRACTIONS of the athlete's baseline
 * plus a display string — the member app multiplies by its locally stored
 * baseline (target_rpm = baseline_rpm × pace_frac), which is the whole scoring
 * formula (engine_ratio_v1: performance_ratio = actual_rpm / target_rpm).
 *
 * DRIFT NOTE: if src/pages/EngineTrainingDayPage.tsx's expansion changes,
 * mirror it here — the retail runner and the seam must resolve a catalog day
 * identically.
 */

export interface CatalogEngineDay {
  day_number: number;
  day_type: string;
  phase: number | null;
  month: number | null;
  block_count: number | null;
  set_rest_seconds: number | null;
  block_1_params: Record<string, unknown> | null;
  block_2_params: Record<string, unknown> | null;
  block_3_params: Record<string, unknown> | null;
  block_4_params: Record<string, unknown> | null;
}

interface BlockParams {
  rounds?: number | number[] | string;
  workDuration?: number | number[] | string;
  restDuration?: number | number[] | string;
  workDurationOptions?: number[];
  restDurationOptions?: number[];
  workDurationIncrement?: number;
  restDurationIncrement?: number;
  paceRange?: number[] | string;
  workProgression?: string;
  paceProgression?: string;
  baseDuration?: number | number[];
  fluxDuration?: number | number[];
  fluxPaceRange?: number[] | string;
  basePace?: number[] | string;
  fluxStartIntensity?: number;
  fluxIncrement?: number;
  burstTiming?: string;
  burstDuration?: number;
}

export interface ResolvedSegment {
  type: "work" | "rest" | "block-rest";
  duration_seconds: number;
  block_index: number;
  round_index: number;
  label: string; // Work | Base | Flux | BURST | Max Effort | Rest | Block Rest
  /** Center pace as a fraction of baseline (target_rpm = baseline × this);
   *  null for max-effort / rest segments. */
  pace_frac: number | null;
  /** Human pace string ("75–85%", "MAX", "") for display without a baseline. */
  intensity: string;
}

export interface ResolvedEngineDay {
  ref: string;
  catalog_day: number;
  day_type: string;
  title: string;
  coaching_intent: string | null;
  phase: number | null;
  month: number | null;
  is_time_trial: boolean;
  /** Work plus rest, summed from the segments below. Never a stored figure. */
  total_duration_minutes: number;
  segments: ResolvedSegment[];
  scoring_params: {
    formula: "engine_ratio_v1";
    /** watts is a rate (logged value IS the pace); other units accumulate. */
    rate_units: string[];
    /** Work segments with their center pace fractions — the target-pace
     *  weighted mean the member app computes locally. */
    work_segments: { seconds: number; pace_frac: number | null }[];
    total_work_seconds: number;
  };
}

function resolveNum(v: number | number[] | string | undefined, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v === "number") return v;
  if (Array.isArray(v) && typeof v[0] === "number") return v[0];
  return fallback;
}

/**
 * A rest written as a rule of the work ("equal_to_work"), as a multiple of the
 * work. This table is the ONE place a rule becomes seconds (D114, owner
 * 2026-12-19): a sequencer-written day has it applied once, when the day is
 * saved (completeBlock below), and the seconds are stored with the day as a
 * curated day has them. A rule that names a range is stored at the middle of it.
 */
export const REST_RULES: Record<string, number> = {
  equal_to_work: 1,
  five_times_work: 5,
  half_work: 1 / 2,
  half_to_two_thirds_work: 0.58,
  double_work: 2,
  one_third_work: 1 / 3,
  two_to_three_times_work: 2.5,
  one_to_one_point_five_times_work: 1.25,
  one_point_five_to_three_times_work: 2.25,
};

/** Seconds added to the work each round. Only a day marked
 *  workProgression "increasing" grows: a number left on a day marked
 *  "consistent" (catalog days 409 and 419 held one) is not played. The one
 *  rule for the timer, the day's rows, its lines and its score. */
export function workIncrement(bp: { workProgression?: unknown; workDurationIncrement?: unknown }): number {
  return bp.workProgression === "increasing" && typeof bp.workDurationIncrement === "number" ? bp.workDurationIncrement : 0;
}

/** The rest of a block, in seconds. A stored number is the rest. A rule is
 *  read only on a day saved before rules were turned into seconds at save
 *  (the prepared statement 20261219120000 rewrites those days). No rest stored
 *  is no rest; a rule this table does not know is an error and no rest. */
export function restSeconds(rest: number | number[] | string | undefined | null, workDur: number): number {
  if (rest === undefined || rest === null) return 0;
  if (typeof rest === "number") return rest;
  if (Array.isArray(rest)) return typeof rest[0] === "number" ? rest[0] : 0;
  const multiple = REST_RULES[rest];
  if (multiple == null) { console.error(`[engine-day] rest rule not known: ${rest}`); return 0; }
  return Math.round(workDur * multiple);
}

/** "every_7_minutes" → 420. Null when the stored timing is not of that form:
 *  no interval is put in its place. */
export function burstEverySeconds(timing: unknown): number | null {
  const match = typeof timing === "string" ? timing.match(/every_(\d+)_minutes/) : null;
  return match ? parseInt(match[1]) * 60 : null;
}

/** How many blocks a stored day has. The stored count is the count; a day
 *  with none stored is an error, and the blocks it holds are counted. */
export function blockCountOf(day: { block_count?: number | null; block_1_params?: unknown; block_2_params?: unknown; block_3_params?: unknown; block_4_params?: unknown }): number {
  if (typeof day.block_count === "number") return day.block_count;
  console.error("[engine-day] a stored day has no block count");
  return [day.block_1_params, day.block_2_params, day.block_3_params, day.block_4_params].filter((b) => !!b).length;
}

/** A sequencer-written block that cannot be stored complete: the day is not saved. */
export class IncompleteEngineDay extends Error {}

/**
 * A block as it is stored (D114): rounds and work as numbers, rest in seconds.
 * What the writer wrote for the rest is kept beside it (restDurationWritten)
 * when it was a rule. A block with no rounds or no work in numbers, a rest
 * rule nobody knows, bursts with no interval, or a rising flux with no start
 * is refused: nothing is put in the place of what is missing.
 */
export function completeBlock(block: Record<string, unknown>): Record<string, unknown> {
  const bad = (what: string): never => { throw new IncompleteEngineDay(`the day cannot be stored complete: ${what}`); };
  const whole = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
  if (!whole(block.rounds)) bad(`rounds is ${JSON.stringify(block.rounds ?? null)}`);
  if (!whole(block.workDuration)) bad(`work is ${JSON.stringify(block.workDuration ?? null)}`);
  const out = { ...block };
  const rest = block.restDuration;
  if (typeof rest === "string") {
    if (REST_RULES[rest] == null) bad(`rest rule "${rest}" is not known`);
    out.restDuration = restSeconds(rest, block.workDuration as number);
    out.restDurationWritten = rest;
  } else if (Array.isArray(rest)) {
    if (typeof rest[0] !== "number") bad(`rest is ${JSON.stringify(rest)}`);
    out.restDuration = rest[0];
    out.restDurationWritten = rest;
  } else if (rest != null && !(typeof rest === "number" && Number.isFinite(rest) && rest >= 0)) {
    bad(`rest is ${JSON.stringify(rest)}`);
  }
  const progression = block.workProgression;
  if (progression === "continuous_with_bursts" && (burstEverySeconds(block.burstTiming) == null || !whole(block.burstDuration))) bad("bursts have no interval or no length");
  if ((progression === "alternating_paces" || progression === "progressive_flux_intensity") && (!whole(block.baseDuration) || !whole(block.fluxDuration))) bad("base or flux has no length");
  if (progression === "progressive_flux_intensity" && (typeof block.fluxStartIntensity !== "number" || typeof block.fluxIncrement !== "number")) bad("the rising flux has no start or no step");
  return out;
}

function paceCenter(pace: number[] | string | undefined): number | null {
  if (Array.isArray(pace) && pace.length >= 2 && typeof pace[0] === "number") {
    return (pace[0] + pace[1]) / 2;
  }
  if (Array.isArray(pace) && pace.length === 1 && typeof pace[0] === "number") return pace[0];
  return null; // max_effort / undefined
}

function formatPace(pace: number[] | string | undefined): string {
  if (pace === "max_effort") return "MAX";
  if (Array.isArray(pace) && pace.length >= 2) {
    // One figure when both ends are the same ("90%", not "90–90%"), as the day screen wrote it.
    if (pace[0] === pace[1]) return `${Math.round(pace[0] * 100)}%`;
    return `${Math.round(pace[0] * 100)}–${Math.round(pace[1] * 100)}%`;
  }
  if (Array.isArray(pace) && pace.length === 1) return `${Math.round(pace[0] * 100)}%`;
  if (typeof pace === "string") return pace;
  return "";
}

function seg(
  type: ResolvedSegment["type"], duration: number, b: number, r: number,
  label: string, pace: number[] | string | undefined, intensityOverride?: string,
  paceOverride?: number | null,
): ResolvedSegment {
  return {
    type, duration_seconds: duration, block_index: b, round_index: r, label,
    pace_frac: paceOverride !== undefined ? paceOverride : paceCenter(pace),
    intensity: intensityOverride ?? formatPace(pace),
  };
}

/** Expand one catalog day's block params into the concrete segment timeline —
 *  the same shapes the retail runner plays. */
export function resolveSegments(day: CatalogEngineDay): ResolvedSegment[] {
  const segments: ResolvedSegment[] = [];
  const blockParams: (Record<string, unknown> | null)[] = [
    day.block_1_params, day.block_2_params, day.block_3_params, day.block_4_params,
  ];
  const blockCount = blockCountOf(day);

  for (let b = 0; b < blockCount; b++) {
    const raw = blockParams[b];
    if (!raw) continue;
    const bp = raw as unknown as BlockParams;

    // No number is put in the place of a missing one: a block with no rounds
    // or no work stored plays nothing, and says so in the log.
    const rounds = resolveNum(bp.rounds);
    const workDur = resolveNum(bp.workDuration) || (bp.workDurationOptions?.[0] ?? 0);
    const restDur = restSeconds(bp.restDuration, workDur) || (bp.restDurationOptions?.[0] ?? 0);
    if (workDur === 0 || rounds === 0) { console.error(`[engine-day] day ${day.day_number} block ${b + 1} has no ${workDur === 0 ? "work" : "rounds"} stored`); continue; }
    const baseDur = resolveNum(bp.baseDuration);
    const fluxDur = resolveNum(bp.fluxDuration);
    const burstEvery = burstEverySeconds(bp.burstTiming);

    if (bp.workProgression === "alternating_paces" && baseDur > 0 && fluxDur > 0) {
      let remaining = workDur;
      let round = 0;
      while (remaining > 0) {
        const bSeg = Math.min(baseDur, remaining);
        segments.push(seg("work", bSeg, b, round, "Base", bp.basePace ?? bp.paceRange));
        remaining -= bSeg;
        if (remaining <= 0) break;
        const fSeg = Math.min(fluxDur, remaining);
        segments.push(seg("work", fSeg, b, round, "Flux", bp.fluxPaceRange ?? bp.paceRange));
        remaining -= fSeg;
        round++;
      }
    } else if (bp.workProgression === "continuous_with_bursts" && burstEvery != null && bp.burstDuration) {
      const burstInterval = burstEvery;
      let remaining = workDur;
      let round = 0;
      while (remaining > 0) {
        const baseSeg = Math.min(burstInterval, remaining);
        segments.push(seg("work", baseSeg, b, round, "Base", bp.basePace));
        remaining -= baseSeg;
        if (remaining <= 0) break;
        const bSeg = Math.min(bp.burstDuration, remaining);
        segments.push(seg("work", bSeg, b, round, "BURST", undefined, "MAX", null));
        remaining -= bSeg;
        round++;
      }
    } else if (bp.workProgression === "progressive_flux_intensity" && baseDur > 0 && fluxDur > 0) {
      // A rising flux with no start or step stored has no percentage to show.
      const startIntensity = typeof bp.fluxStartIntensity === "number" ? bp.fluxStartIntensity : null;
      const increment = typeof bp.fluxIncrement === "number" ? bp.fluxIncrement : null;
      let remaining = workDur;
      let round = 0;
      while (remaining > 0) {
        const bSeg = Math.min(baseDur, remaining);
        segments.push(seg("work", bSeg, b, round, "Base", bp.basePace));
        remaining -= bSeg;
        if (remaining <= 0) break;
        const fSeg = Math.min(fluxDur, remaining);
        const fluxIntensity = startIntensity != null && increment != null ? startIntensity + round * increment : null;
        segments.push(seg("work", fSeg, b, round, "Flux", undefined,
          fluxIntensity != null ? `${Math.round(fluxIntensity * 100)}%` : "", fluxIntensity));
        remaining -= fSeg;
        round++;
      }
    } else if (bp.workProgression === "continuous" && bp.paceProgression !== "increasing") {
      segments.push(seg("work", workDur * rounds, b, 0, "Work", bp.paceRange));
    } else {
      const workInc = workIncrement(bp);
      const restInc = bp.restDurationIncrement ?? 0;
      for (let r = 0; r < rounds; r++) {
        const roundWorkDur = Math.max(0, workDur + r * workInc);
        const roundRestDur = Math.max(0, restDur + r * restInc);
        const label = bp.paceRange === "max_effort" ? "Max Effort" : "Work";
        segments.push(seg("work", roundWorkDur, b, r, label, bp.paceRange));
        if (roundRestDur > 0 && r < rounds - 1) {
          segments.push(seg("rest", roundRestDur, b, r, "Rest", undefined, "", null));
        }
      }
    }

    if (b < blockCount - 1 && day.set_rest_seconds) {
      segments.push(seg("block-rest", day.set_rest_seconds, b, 0, "Block Rest", undefined, "", null));
    }
  }

  return segments;
}

/** How long a session runs, work plus every rest, in seconds: the sum of the
 *  segments the timer plays. This is the ONE source for a session's length.
 *  The catalog once stored a length per day (total_duration_minutes); it
 *  disagreed with the real session on most days and was removed 2026-12-14. */
export function sessionSeconds(segments: ResolvedSegment[]): number {
  return segments.reduce((sum, s) => sum + s.duration_seconds, 0);
}

/** Resolve a catalog day into the seam-shippable shape. */
export function resolveEngineDay(
  day: CatalogEngineDay,
  meta: { title: string; coaching_intent: string | null },
): ResolvedEngineDay {
  const segments = resolveSegments(day);
  const work = segments.filter((s) => s.type === "work");
  return {
    ref: `d${day.day_number}`,
    catalog_day: day.day_number,
    day_type: day.day_type,
    title: meta.title,
    coaching_intent: meta.coaching_intent,
    phase: day.phase,
    month: day.month,
    is_time_trial: day.day_type === "time_trial",
    total_duration_minutes: Math.round(sessionSeconds(segments) / 6) / 10,
    segments,
    scoring_params: {
      formula: "engine_ratio_v1",
      rate_units: ["watts"],
      work_segments: work.map((s) => ({ seconds: s.duration_seconds, pace_frac: s.pace_frac })),
      total_work_seconds: work.reduce((sum, s) => sum + s.duration_seconds, 0),
    },
  };
}

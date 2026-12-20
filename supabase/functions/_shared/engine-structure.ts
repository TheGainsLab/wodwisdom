/**
 * engine-structure — a plain-language line for an Engine day's structure:
 * rounds, work and rest, flux and burst patterns, read straight off the day's
 * block params. It says nothing about pace: targets need a machine and a time
 * trial. Moved here from src/lib/engineStructure.ts (stage 3d, 2026-12-16) so
 * the server writes the month list's line. Since 2026-12-20 the day page is
 * sent its lines too (engine-day-layout.ts) and runs none of this code.
 *
 * Two forms per block: `long` for the day screen ("4 rounds · 3:00 work /
 * 1:30 rest") and `compact` for the month list ("4 × 3:00 / 1:30").
 *
 * Pure. No I/O. The rest rules and the block count come from the one
 * resolver (engine-block-resolve), itself pure.
 */

import { blockCountOf, burstEverySeconds, restSeconds, workIncrement } from "./engine-block-resolve.ts";

/** What is read of a day. */
export interface StructuredDay {
  day_type: string | null;
  block_count?: number | null;
  block_1_params?: unknown;
  block_2_params?: unknown;
  block_3_params?: unknown;
  block_4_params?: unknown;
}

interface BlockParamsLite {
  rounds?: number | number[] | string;
  workDuration?: number | number[] | string;
  restDuration?: number | number[] | string;
  workProgression?: string;
  paceProgression?: string;
  baseDuration?: number | number[];
  fluxDuration?: number | number[];
  burstTiming?: string;
  burstDuration?: number;
  workDurationOptions?: number[];
  restDurationOptions?: number[];
  workDurationIncrement?: number;
  restDurationIncrement?: number;
}

export interface BlockDescription { long: string; compact: string }

export interface WorkoutStructure {
  blockCount: number;
  blocks: BlockDescription[];
  /** All blocks joined for a one-line list row, e.g. "4 × 3:00 / 1:30 · 6 × 1:00 / 1:00". */
  compact: string;
}

/** m:ss clock form — 180 → "3:00", 30 → "0:30", 1260 → "21:00". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function num(v: number | number[] | string | undefined, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'number') return v;
  if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  return fallback;
}

function describeBlock(bp: BlockParamsLite, isTimeTrial: boolean): BlockDescription | null {
  const rounds = num(bp.rounds);
  const work = num(bp.workDuration) || (bp.workDurationOptions?.[0] ?? 0);
  if (!work || !rounds) return null;
  const restDur = restSeconds(bp.restDuration, work) || (bp.restDurationOptions?.[0] ?? 0);

  if (isTimeTrial) {
    const s = `All-out effort for ${clock(work)}`;
    return { long: s, compact: s };
  }

  // Flux: base pace with a faster flux segment, alternating through the block.
  const base = num(bp.baseDuration);
  const flux = num(bp.fluxDuration);
  const every = burstEverySeconds(bp.burstTiming);
  if (bp.workProgression === 'alternating_paces' && base > 0 && flux > 0) {
    return {
      long: `${clock(work)} · ${clock(base)} base / ${clock(flux)} flux, alternating`,
      compact: `${clock(work)} · ${clock(base)} base / ${clock(flux)} flux`,
    };
  }

  // Polarized: continuous with short max bursts on a fixed interval.
  if (bp.workProgression === 'continuous_with_bursts' && every != null && bp.burstDuration) {
    return {
      long: `${clock(work)} continuous · ${bp.burstDuration}s burst every ${clock(every)}`,
      compact: `${clock(work)} · ${bp.burstDuration}s burst / ${clock(every)}`,
    };
  }

  // Flux stages: same shape as flux, flux intensity climbs each round.
  if (bp.workProgression === 'progressive_flux_intensity' && base > 0 && flux > 0) {
    return {
      long: `${clock(work)} · ${clock(base)} base / ${clock(flux)} flux, building each round`,
      compact: `${clock(work)} · ${clock(base)} base / ${clock(flux)} flux ↑`,
    };
  }

  // Single unbroken effort (endurance, threshold, atomic/towers continuous).
  const continuous = (bp.workProgression === 'continuous' && bp.paceProgression !== 'increasing') || (rounds <= 1 && restDur <= 0);
  if (continuous) {
    const s = `${clock(work * Math.max(1, rounds))} continuous`;
    return { long: s, compact: s };
  }

  // Intervals, possibly with work/rest changing each round.
  const workInc = workIncrement(bp);
  const restInc = bp.restDurationIncrement ?? 0;
  const workEnd = Math.max(0, work + (rounds - 1) * workInc);
  // The last rest played is the one before the final round: none follows it.
  const restEnd = Math.max(0, restDur + Math.max(0, rounds - 2) * restInc);
  const w = workInc ? `${clock(work)} → ${clock(workEnd)}` : clock(work);
  const r = restDur <= 0 ? '' : restInc ? `${clock(restDur)} → ${clock(restEnd)}` : clock(restDur);
  if (rounds <= 1) {
    return { long: `${w} work${r ? ` / ${r} rest` : ''}`, compact: `1 × ${w}${r ? ` / ${r}` : ''}` };
  }
  return {
    long: `${rounds} rounds · ${w} work${r ? ` / ${r} rest` : ''}`,
    compact: `${rounds} × ${w}${r ? ` / ${r}` : ''}`,
  };
}

/** The day's structure in one line, in the day screen's own words: each
 *  block's `long` line, numbered when there is more than one. The Coach is
 *  given this line, so a member and the Coach read the same words (D47). */
export function structureLine(workout: StructuredDay): string {
  const blocks = describeWorkout(workout).blocks;
  return blocks.map((b, i) => (blocks.length > 1 ? `Block ${i + 1}: ${b.long}` : b.long)).join("; ");
}

export function describeWorkout(workout: StructuredDay): WorkoutStructure {
  const raw = [workout.block_1_params, workout.block_2_params, workout.block_3_params, workout.block_4_params];
  const count = blockCountOf(workout);
  const isTimeTrial = workout.day_type === 'time_trial';
  const blocks: BlockDescription[] = [];
  for (let i = 0; i < count; i++) {
    const bp = raw[i];
    if (!bp) continue;
    const d = describeBlock(bp as unknown as BlockParamsLite, isTimeTrial);
    if (d) blocks.push(d);
  }
  return {
    blockCount: blocks.length,
    blocks,
    compact: blocks.map((b) => b.compact).join(' · '),
  };
}

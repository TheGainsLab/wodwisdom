import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { track } from '../lib/appEvents';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import type { Session } from '@supabase/supabase-js';
import Nav from '../components/Nav';
import {
  loadWorkoutForDay,
  loadTimeTrialBaselines,
  timeTrialPositionInMonth,
  loadModalityPreference,
  saveModalityPreference,
  saveWorkoutSession,
  saveTimeTrial,
  updatePerformanceMetrics,
  advanceCurrentDay,
  loadDayOverride,
  loadUserProgress,
  getWorkoutSessionByDay,
  getSessionsByDayType,
  getPerformanceMetrics,
  findPrecedingRocketRacesA,
  isPersonalBestSession,
  getProgramMapping,
  type EngineWorkout,
  type EngineWorkoutSession,
  type EngineTimeTrial,
  type EnginePerformanceMetrics,
  calculateWorkDurationMinutes,
  calculateWorkDurationSeconds,
} from '../lib/engineService';
import { buildEngineShareCardData } from '../lib/shareCard';
import ShareCardModal from '../components/competitionHistory/ShareCardModal';
import FiberSpectrum from '../components/engine/FiberSpectrum';
import { localDateString } from '../lib/localDate';
import EnginePaywall from '../components/engine/EnginePaywall';
import { useEntitlements } from '../hooks/useEntitlements';
import { ChevronLeft, ChevronRight, ChevronDown, Play, Pause, Square, Check, AlertTriangle, Share2, Lock } from 'lucide-react';
import { buildBreakdown, breakdownLines, workRowAt, type BreakdownBlock, type BreakdownRow } from '../lib/engineBreakdown';
import { describeWorkout } from '../lib/engineStructure';
import { noTimeTrialAnswer, noTrialCase } from '../../supabase/functions/_shared/engine-no-time-trial.ts';
import { heartRateProblem } from '../lib/engineHeartRate';
import { outputProblem, offTargetNote, offBaselineNote, baselineNote } from '../lib/engineOutputCheck';
import { readEngineTimer, saveEngineTimer, clearEngineTimer } from '../lib/engineTimerStore';

// ── Types & Constants ────────────────────────────────────────────────

type Stage = 'loading' | 'equipment' | 'preview' | 'ready' | 'countdown' | 'active' | 'finished' | 'logging' | 'complete';

interface BlockParams {
  rounds?: number | number[] | string;
  paceRange?: number[] | string;
  workDuration?: number | number[] | string;
  restDuration?: number | number[] | string;
  workProgression?: string;
  total_intervals?: number;
  work_to_rest_ratio?: number;
  basePace?: number[];
  burstTiming?: string;
  burstDuration?: number;
  burstIntensity?: string;
  baseDuration?: number | number[];
  fluxDuration?: number | number[];
  fluxPaceRange?: number[];
  fluxIntensity?: number;
  workDurationOptions?: number[];
  restDurationOptions?: number[];
  workDurationIncrement?: number;
  paceProgression?: string;
  paceIncrement?: number;
  restProgression?: string;
  fluxProgression?: string;
  fluxIncrement?: number;
  fluxStartIntensity?: number;
  restDurationIncrement?: number;
}

interface Segment {
  type: 'work' | 'rest' | 'block-rest';
  duration: number;
  blockIndex: number;
  roundIndex: number;
  label: string;
  intensity: string;
}

// ── Continuum Phase 2: targets from the curve (engine-day-targets) ──
// The function returns both formulas and which one this athlete is on. In
// curve mode the page shows the snapshot's per-segment paces and records the
// snapshot on the session; in legacy mode nothing below changes.
interface TargetSnapshotSegment {
  block_index?: number;
  label: string;
  round_index: number;
  duration_seconds: number;
  target_pace: number | null;
  basis: string;
  floored?: boolean;
  capped?: boolean;
}
interface TargetSnapshot {
  version: number;
  mode: 'curve' | 'legacy';
  trial: { id: string; pace: number; date: string } | null;
  machine: string;
  computed_at: string;
  blocks: TargetSnapshotSegment[][];
}
interface DayTargetsResponse {
  error?: string;
  mode?: 'curve' | 'legacy';
  flag?: boolean;
  machine_curve?: boolean;
  snapshot?: TargetSnapshot;
}

// ── Equipment taxonomy (matches mobile app) ──

interface Modality {
  value: string;
  label: string;
  category: string;
}

const CATEGORIES = ['Rowing', 'Cycling', 'Ski', 'Treadmill', 'Running'] as const;
const CATEGORY_LABELS: Record<string, string> = {
  Rowing: 'Row',
  Cycling: 'Bike',
  Ski: 'Ski',
  Treadmill: 'Treadmill',
  Running: 'Run',
};

const MODALITIES: Modality[] = [
  { value: 'c2_row_erg', label: 'C2 Rowing Erg', category: 'Rowing' },
  { value: 'rogue_row_erg', label: 'Rogue Rowing Erg', category: 'Rowing' },
  { value: 'c2_bike_erg', label: 'C2 Bike Erg', category: 'Cycling' },
  { value: 'echo_bike', label: 'Echo Bike', category: 'Cycling' },
  { value: 'assault_bike', label: 'Assault Bike', category: 'Cycling' },
  { value: 'airdyne_bike', label: 'AirDyne Bike', category: 'Cycling' },
  { value: 'other_bike', label: 'Other Bike', category: 'Cycling' },
  { value: 'outdoor_bike_ride', label: 'Outdoor Ride', category: 'Cycling' },
  { value: 'c2_ski_erg', label: 'C2 Ski Erg', category: 'Ski' },
  { value: 'assault_runner', label: 'Assault Runner Treadmill', category: 'Treadmill' },
  { value: 'trueform_treadmill', label: 'TrueForm Treadmill', category: 'Treadmill' },
  { value: 'motorized_treadmill', label: 'Motorized Treadmill', category: 'Treadmill' },
  { value: 'outdoor_run', label: 'Outdoor Run', category: 'Running' },
  { value: 'road_run', label: 'Road Run', category: 'Running' },
  { value: 'track_run', label: 'Track Run', category: 'Running' },
  { value: 'trail_run', label: 'Trail Run', category: 'Running' },
  { value: 'trueform', label: 'True Form', category: 'Running' },
  { value: 'assault_runner_run', label: 'Assault Runner', category: 'Running' },
  { value: 'other_treadmill', label: 'Other Treadmill', category: 'Running' },
];

const SCORE_UNITS = [
  { value: 'cal', label: 'Calories' },
  { value: 'watts', label: 'Watts' },
  { value: 'meters', label: 'Meters' },
  { value: 'kilometers', label: 'Kilometers' },
  { value: 'miles', label: 'Miles' },
];

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Watts is a RATE (average power), not a cumulative total. The logged score
 * (e.g. 222W) is already the pace, so it must NOT be divided by duration the
 * way cal / meters / km / miles are. All other units accumulate over time.
 */
/** Baseline summary shared by the setup line and the preview stat card.
 *  `pace` is the per-minute rate (or the raw figure for rate units like
 *  watts, which already are a pace); `extra` is the modality-specific
 *  equivalence (erg split, Echo Bike RPM) when one applies. */
function baselineSummary(bl: EngineTimeTrial, modalityValue: string | null | undefined): { total: string; pace: string; extra: string | null } {
  const units = bl.units ?? 'cal';
  const total = `${bl.total_output} ${units}`;
  if (isRateUnit(units)) {
    return { total, pace: total, extra: echoRpm(bl.total_output ?? NaN, 'watts', modalityValue) };
  }
  const rpm = bl.calculated_rpm;
  const pace = rpm ? `${rpm.toFixed(1)} ${units}/min` : '';
  const extra = rpm
    ? units === 'meters' ? ergSplit(rpm, modalityValue)
    : units === 'cal' ? echoRpm(rpm, 'cal_min', modalityValue)
    : null
    : null;
  return { total, pace, extra };
}

function isRateUnit(unit: string): boolean {
  return unit === 'watts';
}

/**
 * Effective rolling-ratio multiplier applied to the target pace.
 *
 * AI-generated days (program_type 'gen:<userId>') OWN their intensity — the AI's
 * chosen paceRange already encodes where the athlete is, so the rolling_avg_ratio
 * is NOT applied as a second multiplier (that would double-adapt). On those days
 * rolling_avg_ratio stays a read-only sensor the sequencer reads, not an actuator.
 * Catalog days keep the existing adaptive multiplier unchanged.
 */
function effectiveRollingMult(
  workout: { program_type?: string | null } | null | undefined,
  metrics: { rolling_avg_ratio?: number | null } | null | undefined,
): number {
  if (String(workout?.program_type ?? '').startsWith('gen:')) return 1;
  return metrics?.rolling_avg_ratio ?? 1;
}

function formatTime(seconds: number): string {
  if (seconds < 0) seconds = 0;
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatDuration(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}min`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/**
 * Concept2-style split pace, matched to the machine's own monitor convention:
 * rower and ski erg display /500m, the C2 BikeErg displays /1000m. Convert
 * meters-per-minute so the athlete can match the erg screen without
 * mid-workout math. Fan bikes, treadmills, and runs get no split — those
 * machines don't think in erg splits. Only meaningful for the 'meters' unit.
 */
function ergSplit(metersPerMin: number, modalityValue: string | null | undefined): string | null {
  if (!Number.isFinite(metersPerMin) || metersPerMin <= 0) return null;
  const category = MODALITIES.find((mo) => mo.value === modalityValue)?.category;
  const splitMeters =
    category === 'Rowing' || category === 'Ski' ? 500
    : modalityValue === 'c2_bike_erg' ? 1000
    : null;
  if (!splitMeters) return null;
  const sec = (splitMeters / metersPerMin) * 60;
  let m = Math.floor(sec / 60);
  let s = Math.round(sec % 60);
  if (s === 60) { m += 1; s = 0; }
  return `${m}:${String(s).padStart(2, '0')}/${splitMeters}m`;
}

/**
 * Rogue's published Echo Bike conversion curve: [cadence RPM, watts, cal/min].
 * RPM is the number the Echo monitor shows biggest, so targets in calories or
 * watts also show the ≈RPM to hold. Echo Bike ONLY — Assault/AirDyne monitors
 * calibrate differently. Outside the table (40-90 RPM) nothing is shown; the
 * curve is too steep to extrapolate honestly.
 */
const ECHO_BIKE_TABLE: Array<[number, number, number]> = [
  [40, 92, 4.6], [41, 97, 4.9], [42, 102, 5.1], [43, 107, 5.3], [44, 113, 5.6],
  [45, 119, 6.0], [46, 125, 6.2], [47, 131, 6.5], [48, 138, 6.9], [49, 145, 7.2],
  [50, 152, 7.6], [51, 160, 8.0], [52, 167, 8.3], [53, 176, 8.8], [54, 184, 9.2],
  [55, 193, 9.6], [56, 202, 10.1], [57, 212, 10.6], [58, 222, 11.1], [59, 232, 11.6],
  [60, 243, 12.1], [61, 254, 12.7], [62, 266, 13.3], [63, 278, 13.9], [64, 290, 14.5],
  [65, 303, 15.1], [66, 316, 15.8], [67, 330, 16.5], [68, 344, 17.2], [69, 358, 17.9],
  [70, 373, 18.6], [71, 389, 19.4], [72, 404, 20.2], [73, 421, 21.0], [74, 438, 21.9],
  [75, 455, 22.7], [76, 473, 23.6], [77, 491, 24.5], [78, 510, 25.5], [79, 529, 26.4],
  [80, 549, 27.4], [81, 569, 28.4], [82, 590, 29.5], [83, 612, 30.6], [84, 634, 31.7],
  [85, 656, 32.8], [86, 680, 34.0], [87, 703, 35.1], [88, 728, 36.4], [89, 753, 37.6],
  [90, 778, 38.9],
];

/** ≈RPM for an Echo Bike pace in watts or cal/min; null off-table or off-machine. */
function echoRpm(value: number, kind: 'watts' | 'cal_min', modalityValue: string | null | undefined): string | null {
  if (modalityValue !== 'echo_bike' || !Number.isFinite(value)) return null;
  const col = kind === 'watts' ? 1 : 2;
  const t = ECHO_BIKE_TABLE;
  if (value < t[0][col] || value > t[t.length - 1][col]) return null;
  for (let i = 1; i < t.length; i++) {
    if (value <= t[i][col]) {
      const frac = (value - t[i - 1][col]) / ((t[i][col] - t[i - 1][col]) || 1);
      return `\u2248${Math.round(t[i - 1][0] + frac * (t[i][0] - t[i - 1][0]))} RPM`;
    }
  }
  return null;
}

function formatGoalWithPace(goal: number, durationSeconds: number, unit: string, modalityValue?: string | null): string {
  // Rate units (watts): the goal IS the pace — show it directly, no "/min".
  if (isRateUnit(unit)) {
    const rpm = echoRpm(goal, 'watts', modalityValue);
    return `~${Math.round(goal)} ${unit}${rpm ? ` (${rpm})` : ''}`;
  }
  const durationMinutes = durationSeconds / 60;
  const perMin = durationMinutes > 0 ? Math.round(goal / durationMinutes) : null;
  const goalStr = Math.round(goal);
  if (!perMin) return `~${goalStr} ${unit}`;
  const extra = unit === 'meters'
    ? ergSplit(perMin, modalityValue)
    : unit === 'cal' ? echoRpm(goal / durationMinutes, 'cal_min', modalityValue) : null;
  // Split-first when one exists: the /500m (or /1000m) split is the number the
  // athlete actually holds on the monitor — the distance is the result.
  if (unit === 'meters' && extra) {
    return `${extra} · ~${goalStr} ${unit} (${perMin} ${unit}/min)`;
  }
  return `~${goalStr} ${unit} (${perMin} ${unit}/min${extra ? ` · ${extra}` : ''})`;
}

/**
 * Goal target for a breakdown row, responsive: one inline line on desktop
 * (formatGoalWithPace verbatim), a stacked target-over-detail pair on narrow
 * screens where the full string overflows the card. CSS (.goal-inline /
 * .goal-stacked in engine.css) picks which renders.
 */
function GoalWithPace({ goal, durationSeconds, unit, modality }: {
  goal: number; durationSeconds: number; unit: string; modality?: string | null;
}) {
  let main: string;
  let sub: string | null;
  if (isRateUnit(unit)) {
    main = `~${Math.round(goal)} ${unit}`;
    sub = echoRpm(goal, 'watts', modality);
  } else {
    const durationMinutes = durationSeconds / 60;
    const perMin = durationMinutes > 0 ? Math.round(goal / durationMinutes) : null;
    const shortUnit = unit === 'meters' ? 'm' : unit;
    const split = unit === 'meters' && perMin ? ergSplit(perMin, modality) : null;
    if (split) {
      // Split-first: the number the athlete holds on the monitor leads; the
      // distance and per-minute rate become the reference line.
      main = split;
      sub = `~${Math.round(goal)} ${shortUnit} · ${perMin} ${shortUnit}/min`;
    } else {
      main = `~${Math.round(goal)} ${shortUnit}`;
      if (!perMin) {
        sub = null;
      } else {
        const extra = unit === 'cal' ? echoRpm(goal / durationMinutes, 'cal_min', modality) : null;
        sub = `${perMin} ${shortUnit}/min${extra ? ` · ${extra}` : ''}`;
      }
    }
  }
  return (
    <>
      <span className="goal-inline">{formatGoalWithPace(goal, durationSeconds, unit, modality)}</span>
      <span className="goal-stacked">
        <span className="goal-stacked-main">{main}</span>
        {sub && <span className="goal-stacked-sub">{sub}</span>}
      </span>
    </>
  );
}

function formatPace(pace: number[] | string | undefined): string {
  if (!pace) return '';
  if (pace === 'max_effort') return 'MAX';
  if (Array.isArray(pace)) {
    const [min, max] = pace;
    if (min === max) return `${Math.round(min * 100)}%`;
    return `${Math.round(min * 100)}–${Math.round(max * 100)}%`;
  }
  return String(pace);
}

function calculateIntervalGoal(
  blockParams: BlockParams,
  segDuration: number,
  segLabel: string,
  baselineRpm: number,
  rollingAdj: number,
  isRate: boolean,
  roundPaceOverride?: number,
): number | null {
  if (baselineRpm <= 0) return null;

  let paceRange: number[] | string | undefined;
  if (segLabel === 'Flux') {
    paceRange = blockParams.fluxPaceRange ?? blockParams.paceRange;
  } else if (segLabel === 'Base') {
    paceRange = blockParams.basePace ?? blockParams.paceRange;
  } else {
    paceRange = blockParams.paceRange;
  }

  const isMaxEffort = paceRange === 'max_effort' || segLabel === 'BURST' || segLabel === 'Max Effort';
  if (isMaxEffort || !Array.isArray(paceRange) || paceRange.length < 2) return null;

  const centerPace = roundPaceOverride ?? (paceRange[0] + paceRange[1]) / 2;
  const adjustedPace = centerPace * rollingAdj;
  const targetRpm = baselineRpm * adjustedPace;

  // Rate units (watts): the goal is the target rate itself; do NOT multiply by
  // duration (that would yield a meaningless cumulative "watt-minutes").
  if (isRate) return Math.round(targetRpm * 10) / 10;

  const durationMinutes = segDuration / 60;
  return Math.round(targetRpm * durationMinutes * 10) / 10;
}

function resolveNum(v: number | number[] | string | undefined, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'number') return v;
  if (Array.isArray(v) && typeof v[0] === 'number') return v[0];
  return fallback;
}

function resolveRest(rest: number | number[] | string | undefined, workDur: number): number {
  if (rest === undefined || rest === null) return 0;
  if (typeof rest === 'number') return rest;
  if (Array.isArray(rest)) return rest[0];
  if (rest === 'equal_to_work') return workDur;
  if (rest === 'five_times_work') return workDur * 5;
  if (rest === 'half_work') return Math.round(workDur / 2);
  if (rest === 'half_to_two_thirds_work') return Math.round(workDur * 0.58);
  if (rest === 'double_work') return workDur * 2;
  if (rest === 'one_third_work') return Math.round(workDur / 3);
  if (rest === 'two_to_three_times_work') return Math.round(workDur * 2.5);
  if (rest === 'one_to_one_point_five_times_work') return Math.round(workDur * 1.25);
  if (rest === 'one_point_five_to_three_times_work') return Math.round(workDur * 2.25);
  return 0;
}

function parseBurstTiming(timing: string): number {
  const match = timing.match(/every_(\d+)_minutes/);
  return match ? parseInt(match[1]) * 60 : 300;
}

function dayTypeBadge(dayType: string): string {
  switch (dayType) {
    case 'endurance': case 'endurance_long': case 'interval': case 'max_aerobic_power': case 'hybrid_aerobic': return 'engine-badge--endurance';
    case 'threshold': case 'threshold_stepped': case 'anaerobic': case 'descending_devour': case 'ascending': return 'engine-badge--strength';
    case 'polarized': case 'flux': case 'flux_stages': case 'rocket_races_a': case 'rocket_races_b': case 'afterburner': return 'engine-badge--power';
    case 'time_trial': case 'devour': case 'ascending_devour': case 'infinity': case 'towers': case 'synthesis': case 'atomic': case 'hybrid_anaerobic': return 'engine-badge--hypertrophy';
    default: return 'engine-badge--default';
  }
}

/** "max_aerobic_power" → "Max Aerobic Power". */
function titleCase(dayType: string): string {
  return dayType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function generateSegments(workout: EngineWorkout): Segment[] {
  const segments: Segment[] = [];
  const blockParams: (Record<string, unknown> | null)[] = [
    workout.block_1_params,
    workout.block_2_params,
    workout.block_3_params,
    workout.block_4_params,
  ];
  const blockCount = workout.block_count ?? 1;

  for (let b = 0; b < blockCount; b++) {
    const raw = blockParams[b];
    if (!raw) continue;
    const bp = raw as unknown as BlockParams;

    const rounds = resolveNum(bp.rounds, 1);
    const workDur = resolveNum(bp.workDuration, 0) || (bp.workDurationOptions?.[0] ?? 0);
    const restDur = resolveRest(bp.restDuration, workDur) || (bp.restDurationOptions?.[0] ?? 0);

    if (workDur === 0) continue;

    // ── Flux (alternating paces) ──
    if (bp.workProgression === 'alternating_paces' && bp.baseDuration && bp.fluxDuration) {
      const baseDur = resolveNum(bp.baseDuration, 300);
      const fluxDur = resolveNum(bp.fluxDuration, 60);
      let remaining = workDur;
      let round = 0;
      while (remaining > 0) {
        const bSeg = Math.min(baseDur, remaining);
        segments.push({ type: 'work', duration: bSeg, blockIndex: b, roundIndex: round, label: 'Base', intensity: formatPace(bp.basePace) });
        remaining -= bSeg;
        if (remaining <= 0) break;
        const fSeg = Math.min(fluxDur, remaining);
        segments.push({ type: 'work', duration: fSeg, blockIndex: b, roundIndex: round, label: 'Flux', intensity: formatPace(bp.fluxPaceRange ?? bp.paceRange) });
        remaining -= fSeg;
        round++;
      }

    // ── Polarized (continuous with bursts) ──
    } else if (bp.workProgression === 'continuous_with_bursts' && bp.burstTiming && bp.burstDuration) {
      const burstInterval = parseBurstTiming(bp.burstTiming);
      const burstDur = bp.burstDuration;
      let remaining = workDur;
      let round = 0;
      while (remaining > 0) {
        const baseSeg = Math.min(burstInterval, remaining);
        segments.push({ type: 'work', duration: baseSeg, blockIndex: b, roundIndex: round, label: 'Base', intensity: formatPace(bp.basePace) });
        remaining -= baseSeg;
        if (remaining <= 0) break;
        const bSeg = Math.min(burstDur, remaining);
        segments.push({ type: 'work', duration: bSeg, blockIndex: b, roundIndex: round, label: 'BURST', intensity: 'MAX' });
        remaining -= bSeg;
        round++;
      }

    // ── Progressive flux intensity (Flux Stages) ──
    } else if (bp.workProgression === 'progressive_flux_intensity' && bp.baseDuration && bp.fluxDuration) {
      const baseDur = resolveNum(bp.baseDuration, 300);
      const fluxDur = resolveNum(bp.fluxDuration, 60);
      const startIntensity = bp.fluxStartIntensity ?? 0.75;
      const increment = bp.fluxIncrement ?? 0.05;
      let remaining = workDur;
      let round = 0;
      while (remaining > 0) {
        const bSeg = Math.min(baseDur, remaining);
        segments.push({ type: 'work', duration: bSeg, blockIndex: b, roundIndex: round, label: 'Base', intensity: formatPace(bp.basePace) });
        remaining -= bSeg;
        if (remaining <= 0) break;
        const fSeg = Math.min(fluxDur, remaining);
        const fluxIntensity = startIntensity + round * increment;
        segments.push({ type: 'work', duration: fSeg, blockIndex: b, roundIndex: round, label: 'Flux', intensity: `${Math.round(fluxIntensity * 100)}%` });
        remaining -= fSeg;
        round++;
      }

    // ── Continuous (Atomic, Towers — single unbroken work block) ──
    // When paceProgression is 'increasing', fall through to standard intervals path
    // so each round gets its own pace target (intervals with 0 rest).
    } else if (bp.workProgression === 'continuous' && bp.paceProgression !== 'increasing') {
      segments.push({ type: 'work', duration: workDur * rounds, blockIndex: b, roundIndex: 0, label: 'Work', intensity: formatPace(bp.paceRange) });

    // ── Standard / Increasing / Decreasing intervals ──
    } else {
      const workInc = bp.workDurationIncrement ?? 0;
      const restInc = bp.restDurationIncrement ?? 0;
      for (let r = 0; r < rounds; r++) {
        const roundWorkDur = Math.max(0, workDur + r * workInc);
        const roundRestDur = Math.max(0, restDur + r * restInc);
        const label = bp.paceRange === 'max_effort' ? 'Max Effort' : 'Work';
        segments.push({ type: 'work', duration: roundWorkDur, blockIndex: b, roundIndex: r, label, intensity: formatPace(bp.paceRange) });
        if (roundRestDur > 0 && r < rounds - 1) {
          segments.push({ type: 'rest', duration: roundRestDur, blockIndex: b, roundIndex: r, label: 'Rest', intensity: '' });
        }
      }
    }

    // Block rest between blocks
    if (b < blockCount - 1 && workout.set_rest_seconds) {
      segments.push({ type: 'block-rest', duration: workout.set_rest_seconds, blockIndex: b, roundIndex: 0, label: 'Block Rest', intensity: '' });
    }
  }

  return segments;
}

function totalSegmentDuration(segs: Segment[]): number {
  return segs.reduce((sum, s) => sum + s.duration, 0);
}

// ── Component ────────────────────────────────────────────────────────

export default function EngineTrainingDayPage({ session }: { session: Session }) {
  // SEQUENCE IDENTITY: the route param is the PROGRAM SEQUENCE position
  // (1..N — the day number the athlete sees). The catalog day behind it is
  // resolved from the mapping and used only to load workout content.
  const { dayNumber: dayParam } = useParams<{ dayNumber: string }>();
  const dayNumber = parseInt(dayParam ?? '1', 10);
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);

  // ── Core state ──
  const [stage, setStage] = useState<Stage>('loading');
  const [workout, setWorkout] = useState<EngineWorkout | null>(null);
  // The sequencer's "why today" line for generated days — quiet coach voice
  // on the preview, no AI labeling. Catalog days have none and show nothing.
  const [dayReason, setDayReason] = useState<string | null>(null);
  // True only after the load CONFIRMED the day has no content — never while
  // the fetch is in flight, so the not-found card can't flash during loading.
  const [dayNotFound, setDayNotFound] = useState(false);
  const [modality, setModality] = useState('');
  const [expandedCategory, setExpandedCategory] = useState('');
  const [selectedUnit, setSelectedUnit] = useState('');
  const [baseline, setBaseline] = useState<EngineTimeTrial | null>(null);
  const [performanceMetrics, setPerformanceMetrics] = useState<EnginePerformanceMetrics | null>(null);
  const [previousSession, setPreviousSession] = useState<boolean>(false);
  const [dayTypeHistory, setDayTypeHistory] = useState<EngineWorkoutSession[]>([]);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [breakdownExpanded, setBreakdownExpanded] = useState(false);
  const [currentDay, setCurrentDay] = useState(1);
  const [programVersion, setProgramVersion] = useState('main_5day');
  // Catalog day behind this position (content reference; null until the
  // mapping resolves).
  const [catalogDay, setCatalogDay] = useState<number | null>(null);
  // Program length in positions, for clamping advancement.
  const [programLength, setProgramLength] = useState<number | null>(null);
  // The next position's day type, for the finish screen's "Next: Day 4 · Time Trial".
  const [nextDayType, setNextDayType] = useState<string | null>(null);
  // Month fence: this day's month (from the program mapping — it owns month
  // truth, not day/20) vs the user's paid entitlement. The route param is an
  // open entry point, so the fence must live here, not just on the dashboard.
  const [dayMonth, setDayMonth] = useState<number | null>(null);
  const [monthsUnlocked, setMonthsUnlocked] = useState<number>(1);
  const [rocketADay, setRocketADay] = useState<number | null>(null);
  const [rocketASession, setRocketASession] = useState<EngineWorkoutSession | null>(null);
  // Continuum Phase 2: the targets function's answer for this day on this
  // machine. null until loaded or when it failed (→ legacy math, as today).
  const [dayTargets, setDayTargets] = useState<DayTargetsResponse | null>(null);
  // The position of this month's time-trial day. A member on a machine with
  // no baseline is sent there: a time trial is that day done again, saved as
  // one more session on it (2026-12-09). Until then a button turned today's
  // day into a time trial and saved it with no position.
  const [timeTrialPosition, setTimeTrialPosition] = useState<number | null>(null);
  const { hasFeature, hasEngineAccess } = useEntitlements(session.user.id);
  const hasAccess = hasEngineAccess;

  // ── Timer state ──
  const [segments, setSegments] = useState<Segment[]>([]);
  const [segIndex, setSegIndex] = useState(0);
  const [timeLeft, setTimeLeft] = useState(0);
  const [totalElapsed, setTotalElapsed] = useState(0);
  const [isPaused, setIsPaused] = useState(true);
  // 3-2-1-GO pre-start countdown (stage 'countdown'); not counted as elapsed.
  const [countdownVal, setCountdownVal] = useState<number | 'go'>(3);
  const segIndexRef = useRef(0);
  const segmentsRef = useRef<Segment[]>([]);
  // Wall-clock anchor (Aug '26, screen-off fix): elapsed time and the current
  // segment are DERIVED from Date.now() against these refs, never accumulated
  // from interval ticks — mobile browsers suspend timers when the screen
  // locks, which froze the old tick-counted clock. The interval below only
  // refreshes the display; a visibilitychange resync snaps it the moment the
  // screen wakes. Pausing is intentional (the Pause button) and stays frozen
  // regardless of screen state.
  const startedAtRef = useRef<number | null>(null);
  const pausedAccumRef = useRef(0);
  const pausedAtRef = useRef<number | null>(null);
  const finishedRef = useRef(false);
  const stageRef = useRef<Stage>('loading');
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  // A session running on another day (one timer at a time; see engineTimerStore).
  const [otherTimerDay, setOtherTimerDay] = useState<number | null>(null);
  const [endAsked, setEndAsked] = useState(false);

  // ── Logging state ──
  const [logOutput, setLogOutput] = useState('');
  // Optional per-interval scores (one slot per WORK segment, '' = not entered).
  // Only offered when the day has 2+ work segments — a single-interval day's
  // "interval" IS the total. When every slot is filled the total auto-derives
  // (sum for additive units, average for rate units); a manually typed total
  // always wins and turns the auto flag off.
  const [intervalScores, setIntervalScores] = useState<string[]>([]);
  const [intervalsOpen, setIntervalsOpen] = useState(false);
  const [totalIsAuto, setTotalIsAuto] = useState(false);
  const [logAvgHR, setLogAvgHR] = useState('');
  const [logPeakHR, setLogPeakHR] = useState('');
  const [hrProblem, setHrProblem] = useState<{ avg: string | null; peak: string | null }>({ avg: null, peak: null });
  // The output check: a refusal (nothing usable typed), or a question the
  // member answers by tapping save again. Both clear when the number changes.
  const [outputError, setOutputError] = useState<string | null>(null);
  const [outputQuestion, setOutputQuestion] = useState<string | null>(null);
  useEffect(() => { setOutputError(null); setOutputQuestion(null); }, [logOutput]);
  const [logRPE, setLogRPE] = useState(5);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  // Completed-session summary (vs-target + PR) + share card.
  const [completedSession, setCompletedSession] = useState<EngineWorkoutSession | null>(null);
  const [completedIsPR, setCompletedIsPR] = useState(false);
  const [showShare, setShowShare] = useState(false);

  // ── Timer engine (wall-clock derived) ──
  // Recompute elapsed + current segment from the anchor. Safe to call from
  // anywhere (reads refs only); no-ops unless a workout is live.
  const syncClock = useCallback(() => {
    if (stageRef.current !== 'active' || startedAtRef.current == null || finishedRef.current) return;
    const now = Date.now();
    const pausedMs = pausedAccumRef.current +
      (pausedAtRef.current != null ? now - pausedAtRef.current : 0);
    const elapsedSec = Math.max(0, Math.floor((now - startedAtRef.current - pausedMs) / 1000));

    const segs = segmentsRef.current;
    let acc = 0;
    let idx = 0;
    for (; idx < segs.length; idx++) {
      if (elapsedSec < acc + segs[idx].duration) break;
      acc += segs[idx].duration;
    }
    if (idx >= segs.length) {
      // Workout ran to completion (possibly while the screen was off).
      // Land on the completion interstitial, not the log form — the athlete
      // just came off a max effort; the form arrives when they ask for it.
      finishedRef.current = true;
      setTotalElapsed(acc);
      setTimeLeft(0);
      setStage('finished');
      return;
    }
    if (idx !== segIndexRef.current) {
      segIndexRef.current = idx;
      setSegIndex(idx);
    }
    setTimeLeft(acc + segs[idx].duration - elapsedSec);
    setTotalElapsed(elapsedSec);
  }, []);

  // ── Load data ──
  useEffect(() => {
    setDayNotFound(false);
    (async () => {
      try {
        // Sequence identity: dayNumber is the sequence position. Resolve the
        // program + mapping first, then load content by the catalog day the
        // mapping assigns to this position (AI override, keyed by position,
        // wins over catalog content).
        const [progress, prevSession] = await Promise.all([
          loadUserProgress(),
          getWorkoutSessionByDay(dayNumber),
        ]);
        // No program chosen yet: setup lives on the Engine dashboard. A direct
        // link to a day used to fall through to the 5-day program and let the
        // athlete train and save sessions with no program set.
        if (!progress?.engine_program_version) {
          navigate('/engine', { replace: true });
          return;
        }
        setCurrentDay(progress?.engine_current_day ?? 1);
        setMonthsUnlocked(progress?.engine_months_unlocked ?? 1);
        const version = progress.engine_program_version;
        setProgramVersion(version);
        setPreviousSession(!!prevSession);

        const mapping = await getProgramMapping(version);
        const mapRow = mapping.find((m) => m.program_sequence_order === dayNumber);
        const catDay = mapRow?.engine_workout_day_number ?? null;
        setCatalogDay(catDay);
        setDayMonth(mapRow?.month ?? null);
        setProgramLength(mapping.length > 0 ? mapping.length : null);
        // What comes next, named on the finish screen. Never holds the day up.
        setNextDayType(null);
        const nextRow = mapping.find((m) => m.program_sequence_order === dayNumber + 1);
        if (nextRow) {
          loadDayOverride(dayNumber + 1).catch(() => null)
            .then((o) => o ?? (nextRow.engine_workout_day_number != null ? loadWorkoutForDay(nextRow.engine_workout_day_number) : null))
            .then((w) => setNextDayType(w?.day_type ?? null))
            .catch(() => {});
        }
        setTimeTrialPosition(mapRow?.month != null ? await timeTrialPositionInMonth(version, mapRow.month) : null);

        const override = await loadDayOverride(dayNumber).catch(() => null);
        const wk = override ?? (catDay != null ? await loadWorkoutForDay(catDay) : null);
        setWorkout(wk ? { ...wk, sequence_position: dayNumber } : null);
        setDayReason(override?.override_reason ?? null);

        // Load workout history for this day type
        if (wk?.day_type) {
          getSessionsByDayType(wk.day_type)
            .then(sessions => setDayTypeHistory(sessions))
            .catch(() => { setDayTypeHistory([]); setLoadError('Failed to load workout history'); });
        }

        // Load preceding Rocket Races A data for Rocket Races B days
        if (wk?.day_type === 'rocket_races_b') {
          const result = await findPrecedingRocketRacesA(dayNumber, version).catch(() => { setLoadError('Failed to load Rocket Races data'); return null; });
          if (result) {
            setRocketADay(result.partADay);
            setRocketASession(result.session);
          }
        }

        // Try to load saved modality + unit preference
        const pref = await loadModalityPreference('last_selected').catch(() => { setLoadError('Failed to load preferences'); return null; });
        if (pref) {
          // secondary_unit stores the actual modality value
          if (pref.secondary_unit) setModality(pref.secondary_unit);
          if (pref.primary_unit) setSelectedUnit(pref.primary_unit);
        }

        // A session left running on this device (see engineTimerStore).
        const saved = readEngineTimer(session.user.id);
        setOtherTimerDay(saved && saved.dayNumber !== dayNumber ? saved.dayNumber : null);
        const savedSegs = wk && saved && saved.dayNumber === dayNumber && saved.workoutId === wk.id ? generateSegments(wk) : [];
        const resumable = saved != null && savedSegs.length > 0
          && savedSegs.reduce((sum, sg) => sum + sg.duration, 0) === saved.totalSeconds;
        if (saved && saved.dayNumber === dayNumber && !resumable) clearEngineTimer();

        if (wk && saved && resumable) {
          // Pick the session up where the real clock says it is.
          setModality(saved.modality);
          setSelectedUnit(saved.unit);
          setDayTargets((saved.dayTargets as DayTargetsResponse | null) ?? null);
          setSegments(savedSegs);
          segmentsRef.current = savedSegs;
          segIndexRef.current = -1;
          setIntervalScores(savedSegs.filter(sg => sg.type === 'work').map(() => ''));
          setIntervalsOpen(false);
          setTotalIsAuto(false);
          startedAtRef.current = saved.startedAt;
          pausedAccumRef.current = saved.pausedAccum;
          pausedAtRef.current = saved.pausedAt;
          finishedRef.current = false;
          setIsPaused(saved.pausedAt != null);
          setEndAsked(false);
          stageRef.current = 'active';
          setStage('active');
          syncClock(); // sets the display; moves on to 'finished' if the session has run out
        } else if (wk) {
          setStage('equipment');
          track('workout_viewed', { kind: 'engine' });
        } else {
          setStage('loading');
          setDayNotFound(true);
        }
      } catch {
        setStage('loading');
        setDayNotFound(true);
      }
    })();
  }, [dayNumber]);

  // Load baseline + metrics when modality/unit change
  useEffect(() => {
    if (!modality || !selectedUnit) {
      setBaseline(null);
      return;
    }
    (async () => {
      try {
        const bl = await loadTimeTrialBaselines(modality, selectedUnit).then(arr => arr[0] ?? null);
        setBaseline(bl);
      } catch {
        setBaseline(null);
      }
      if (workout?.day_type) {
        try {
          const metrics = await getPerformanceMetrics(workout.day_type, modality);
          setPerformanceMetrics(metrics);
        } catch {
          setPerformanceMetrics(null);
        }
      }
    })();
  }, [modality, selectedUnit, workout?.day_type]);

  // Continuum Phase 2: ask the targets function for this day on this machine.
  // Only before the session starts — from Start on, the snapshot in state is
  // the one the session is scored against (frozen).
  useEffect(() => {
    if (!workout?.id || !modality || !selectedUnit) { setDayTargets(null); return; }
    if (stage !== 'equipment' && stage !== 'preview') return;
    let active = true;
    (async () => {
      const { data, error } = await supabase.functions.invoke('engine-day-targets', { body: { workout_id: workout.id, modality, units: selectedUnit } });
      if (!active) return;
      if (error || !data || data.error) {
        console.error(JSON.stringify({ tag: 'day_targets_failed', error: error?.message ?? data?.error }));
        setDayTargets(null);
        return;
      }
      setDayTargets(data as DayTargetsResponse);
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workout?.id, modality, selectedUnit, stage === 'equipment' || stage === 'preview']);

  // Curve mode: the athlete is switched (engine_targets_v2) and the snapshot
  // loaded. Per-segment paces keyed by block, label and the segment's ordinal
  // among same-label work segments in that block — the order both the page
  // and the server enumerate segments in.
  const curveMode = dayTargets?.mode === 'curve' && !!dayTargets.snapshot;
  const curveGoalMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!curveMode || !dayTargets?.snapshot) return map;
    dayTargets.snapshot.blocks.forEach((block, arrayIdx) => {
      const counts = new Map<string, number>();
      for (const seg of block) {
        const b = seg.block_index ?? arrayIdx;
        const n = counts.get(seg.label) ?? 0;
        counts.set(seg.label, n + 1);
        if (seg.target_pace != null) map.set(`${b}|${seg.label}|${n}`, seg.target_pace);
      }
    });
    return map;
  }, [curveMode, dayTargets]);

  /** The goal for one work segment: the curve snapshot's pace when in curve
   *  mode, else today's math (calculateIntervalGoal), unchanged. */
  const goalFor = (bp: BlockParams, segDuration: number, label: string, blockIdx: number, ordinal: number, baselineRpm: number, rollingAdj: number, roundPaceOverride?: number): number | null => {
    if (curveMode) {
      const pace = curveGoalMap.get(`${blockIdx}|${label}|${ordinal}`);
      // no entry = the snapshot has no target for this segment (max effort / no trial)
      if (pace == null) return null;
      if (isRateUnit(selectedUnit)) return Math.round(pace * 10) / 10;
      return Math.round(pace * (segDuration / 60) * 10) / 10;
    }
    return calculateIntervalGoal(bp, segDuration, label, baselineRpm, rollingAdj, isRateUnit(selectedUnit), roundPaceOverride);
  };

  /** The Workout Details rows for the day as it stands (machine, unit,
   *  baseline and targets as loaded). One source for the screen and the coach. */
  const breakdownFor = (blocks: Array<{ index: number; bp: BlockParams }>): BreakdownBlock[] => {
    const baselineRpm = baseline?.calculated_rpm ?? 0;
    const rollingAdj = effectiveRollingMult(workout, performanceMetrics);
    return buildBreakdown(blocks, {
      resolveNum, resolveRest, parseBurstTiming, formatPace,
      goalFor: (bp, segDuration, label, blockIdx, ordinal, roundPaceOverride) =>
        goalFor(bp, segDuration, label, blockIdx, ordinal, baselineRpm, rollingAdj, roundPaceOverride),
      fluxStageGoal: (blockIdx, ordinal, fSeg, fluxIntensity) => {
        const curveFluxPace = curveMode ? curveGoalMap.get(`${blockIdx}|Flux|${ordinal}`) : undefined;
        return curveFluxPace != null
          ? (isRateUnit(selectedUnit) ? Math.round(curveFluxPace * 10) / 10 : Math.round(curveFluxPace * (fSeg / 60) * 10) / 10)
          : baselineRpm > 0
          ? Math.round(baselineRpm * fluxIntensity * rollingAdj * (fSeg / 60) * 10) / 10
          : null;
      },
    });
  };

  /** Those rows as text, for the AI Coach: what is on this screen, line by line. */
  const screenTargetLines = (): string[] =>
    breakdownLines(breakdownFor(getBlocks()), {
      formatDuration,
      goalText: (goal, durationSeconds) => formatGoalWithPace(goal, durationSeconds, selectedUnit, modality),
      blockRestSeconds: workout?.set_rest_seconds ?? null,
    });

  /** Open this month's time-trial day. The machine and unit just chosen are
   *  the last ones saved, so the day opens on them. */
  const openTimeTrialDay = () => {
    if (timeTrialPosition == null) return;
    track('engine_calibration_trial_started', { kind: 'engine' });
    navigate(`/engine/training/${timeTrialPosition}`);
  };

  // Sync refs
  useEffect(() => { segIndexRef.current = segIndex; }, [segIndex]);
  useEffect(() => { segmentsRef.current = segments; }, [segments]);
  useEffect(() => { stageRef.current = stage; }, [stage]);

  // Display refresh while live. The interval only repaints — correctness
  // comes from syncClock's wall-clock math, so suspended ticks cost nothing.
  useEffect(() => {
    if (stage !== 'active' || isPaused) return;
    syncClock();
    const id = setInterval(syncClock, 500);
    return () => clearInterval(id);
  }, [stage, isPaused, syncClock]);

  // Snap the clock the moment the page becomes visible again (screen wake,
  // tab return) — don't wait for the next interval tick.
  useEffect(() => {
    const onWake = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('pageshow', onWake);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('pageshow', onWake);
    };
  }, [syncClock]);

  // ── Screen wake lock ──
  // Hold the screen on from countdown through the live workout (what every
  // timer app does); re-acquire on visibility return since the OS releases
  // the lock whenever the page hides. Best-effort: unsupported browsers and
  // denials are non-fatal — the wall-clock engine keeps time regardless.
  useEffect(() => {
    if (stage !== 'countdown' && stage !== 'active') return;
    let cancelled = false;
    const acquire = async () => {
      try {
        if ('wakeLock' in navigator && document.visibilityState === 'visible') {
          const lock = await navigator.wakeLock.request('screen');
          if (cancelled) lock.release().catch(() => {});
          else wakeLockRef.current = lock;
        }
      } catch {
        // unsupported / low battery / denied — screen may dim; timer stays correct
      }
    };
    acquire();
    const onVis = () => { if (document.visibilityState === 'visible') acquire(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, [stage]);

  // ── The timer survives leaving the page ──
  // Written at Start and at every pause/resume; dropped once the member is on
  // the results form (or has saved). Restored in the load effect above.
  const persistTimer = () => {
    if (!workout || startedAtRef.current == null) return;
    saveEngineTimer({
      userId: session.user.id,
      dayNumber,
      workoutId: workout.id,
      modality,
      unit: selectedUnit,
      startedAt: startedAtRef.current,
      pausedAccum: pausedAccumRef.current,
      pausedAt: pausedAtRef.current,
      totalSeconds: segmentsRef.current.reduce((sum, sg) => sum + sg.duration, 0),
      dayTargets,
    });
  };
  useEffect(() => {
    if (stage !== 'logging' && stage !== 'complete') return;
    if (readEngineTimer(session.user.id)?.dayNumber === dayNumber) clearEngineTimer();
  }, [stage, dayNumber, session.user.id]);

  // No tab bar under the countdown or the running timer: one stray tap there
  // used to leave the session. It is back on the results form.
  useEffect(() => {
    if (stage !== 'countdown' && stage !== 'active') return;
    document.body.classList.add('engine-timer-live');
    return () => document.body.classList.remove('engine-timer-live');
  }, [stage]);

  // ── 3-2-1-GO countdown ──
  useEffect(() => {
    if (stage !== 'countdown') return;
    if (countdownVal === 'go') {
      const t = setTimeout(() => {
        // Anchor the clock at the true start — countdown time never counts.
        startedAtRef.current = Date.now();
        pausedAccumRef.current = 0;
        pausedAtRef.current = null;
        finishedRef.current = false;
        setIsPaused(false);
        persistTimer();
        setOtherTimerDay(null); // starting here replaces a session left on another day
        track('timer_started', { kind: 'engine' });
        setStage('active');
      }, 500);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => {
      setCountdownVal(v => (typeof v === 'number' && v > 1 ? v - 1 : 'go'));
    }, 1000);
    return () => clearTimeout(t);
  }, [stage, countdownVal]);

  // ── Handlers ──

  const handleSelectCategory = (category: string) => {
    const modsInCategory = MODALITIES.filter(m => m.category === category);
    if (modsInCategory.length === 1) {
      // Single-equipment category: auto-select immediately
      handleSelectModality(modsInCategory[0].value);
    } else {
      // Multi-equipment: expand to show options, clear previous modality so
      // only the newly-tapped category appears active
      setModality('');
      setSelectedUnit('');
      setExpandedCategory(category);
    }
  };

  const saveLastSelected = (mod: string, unit: string) => {
    // Save per-modality unit preference
    if (mod && unit) {
      saveModalityPreference({ modality: mod, primary_unit: unit, secondary_unit: null }).catch(() => {});
    }
    // Save last_selected: primary_unit = unit, secondary_unit = modality value
    saveModalityPreference({
      modality: 'last_selected',
      primary_unit: unit || null,
      secondary_unit: mod || null,
    }).catch(() => {});
  };

  const handleSelectModality = async (mod: string) => {
    setModality(mod);
    setExpandedCategory('');
    // Load saved unit preference for this modality
    const pref = await loadModalityPreference(mod).catch(() => null);
    if (pref?.primary_unit) {
      setSelectedUnit(pref.primary_unit);
      saveLastSelected(mod, pref.primary_unit);
    } else {
      saveLastSelected(mod, selectedUnit);
    }
  };

  const handleSelectUnit = (unit: string) => {
    setSelectedUnit(unit);
    saveLastSelected(modality, unit);
  };

  const handleContinueToPreview = () => {
    if (!modality || !selectedUnit) return;
    saveLastSelected(modality, selectedUnit);
    setStage('preview');
  };

  const hasMatchingBaseline = !!(baseline && baseline.units === selectedUnit);

  const handleStartWorkout = () => {
    if (!workout) return;
    const segs = generateSegments(workout);
    if (segs.length === 0) {
      // Edge case: go straight to logging
      setStage('logging');
      return;
    }
    setSegments(segs);
    segmentsRef.current = segs;
    setSegIndex(0);
    segIndexRef.current = 0;
    setTimeLeft(segs[0].duration);
    setTotalElapsed(0);
    setIsPaused(true);
    setIntervalScores(segs.filter(s => s.type === 'work').map(() => ''));
    setIntervalsOpen(false);
    setTotalIsAuto(false);
    setStage('ready');
  };

  // "Log without the timer" — the athlete who reads "10 rounds · 1:30 on/off"
  // and runs it off the bike's own clock. Same initialization as
  // handleStartWorkout (segments + one score slot per work interval, so the
  // logging form's interval grid and planned work/rest math are identical),
  // but the destination is the Log Results form directly. Before this, the
  // workaround was Start Workout → immediately Skip to End.
  const handleLogWithoutTimer = () => {
    if (!workout) return;
    const segs = generateSegments(workout);
    setSegments(segs);
    segmentsRef.current = segs;
    setIntervalScores(segs.filter(s => s.type === 'work').map(() => ''));
    setIntervalsOpen(false);
    setTotalIsAuto(false);
    setStage('logging');
  };

  const handleBeginCountdown = () => {
    setCountdownVal(3);
    setStage('countdown');
  };

  // Pause freezes the wall-clock anchor (paused time is subtracted from
  // elapsed), so a paused workout stays paused no matter what the screen does.
  const handleTogglePause = () => {
    if (isPaused) {
      if (pausedAtRef.current != null) {
        pausedAccumRef.current += Date.now() - pausedAtRef.current;
        pausedAtRef.current = null;
      }
      setIsPaused(false);
    } else {
      pausedAtRef.current = Date.now();
      setIsPaused(true);
    }
    persistTimer();
  };

  // Skip to End takes two taps: one tap beside Pause used to end the session
  // and open the results form. The clock keeps running while it is asked.
  const handleEndWorkout = () => {
    if (!endAsked) { setEndAsked(true); return; }
    setEndAsked(false);
    setIsPaused(true);
    setStage('logging');
  };

  const handleIntervalChange = (idx: number, value: string) => {
    const next = [...intervalScores];
    next[idx] = value;
    setIntervalScores(next);
    const parsed = next.map(v => (v.trim() === '' ? null : parseFloat(v)));
    const allFilled = next.length > 0 && parsed.every(v => v != null && Number.isFinite(v));
    if (allFilled) {
      const nums = parsed as number[];
      const sum = nums.reduce((a, b) => a + b, 0);
      const total = isRateUnit(selectedUnit) ? sum / nums.length : sum;
      setLogOutput(String(Math.round(total * 10) / 10));
      setTotalIsAuto(true);
    } else if (totalIsAuto) {
      // Un-filling a round retracts the derived total (it no longer holds).
      setLogOutput('');
      setTotalIsAuto(false);
    }
  };

  // Weighted target pace across all work segments (matches mobile app) — the
  // number the save flow records as target_pace AND the number handed to the
  // AI Coach as today's authoritative target. One implementation for both, so
  // the coach can never disagree with the app (the July '26 21-22-vs-18
  // pacing contradiction). Pre-workout callers pass generateSegments(workout)
  // since the live segment state doesn't exist until the workout starts.
  const computeTargetPace = (segs: Segment[]): number | null => {
    if (!workout) return null;
    const baselineRpm = baseline?.calculated_rpm ?? 0;
    let targetPace: number | null = null;
    if (curveMode && dayTargets?.snapshot) {
      // Curve mode: the duration-weighted mean of the snapshot's targeted segments.
      let w = 0, sum = 0;
      for (const block of dayTargets.snapshot.blocks) for (const seg of block) {
        if (seg.target_pace != null) { w += seg.duration_seconds; sum += seg.duration_seconds * seg.target_pace; }
      }
      targetPace = w > 0 ? sum / w : null;
    } else if (baselineRpm > 0) {
      const workSegs = segs.filter(s => s.type === 'work');
      if (workSegs.length > 0) {
        let totalTargetPace = 0;
        let totalTargetDuration = 0;

        for (const seg of workSegs) {
          // Find the block params for this segment's block
          const raw = [workout.block_1_params, workout.block_2_params, workout.block_3_params, workout.block_4_params][seg.blockIndex];
          const bp = raw as unknown as BlockParams | null;
          if (!bp) continue;

          const paceRange = seg.label === 'Flux'
            ? (bp.fluxPaceRange ?? bp.paceRange)
            : bp.paceRange;

          const isMaxEffort = paceRange === 'max_effort' || seg.label === 'BURST' || seg.label === 'Max Effort';

          if (!isMaxEffort && Array.isArray(paceRange) && paceRange.length >= 2) {
            let intensityMult = (paceRange[0] + paceRange[1]) / 2;
            // Apply rolling average ratio adjustment (matches mobile app).
            // AI-generated days own intensity, so the multiplier is 1 for them.
            intensityMult *= effectiveRollingMult(workout, performanceMetrics);
            const segTarget = baselineRpm * intensityMult;
            totalTargetPace += segTarget * seg.duration;
            totalTargetDuration += seg.duration;
          }
        }

        if (totalTargetDuration > 0) {
          targetPace = totalTargetPace / totalTargetDuration;
        }
      } else if (workout.base_intensity_percent) {
        // Fallback for workouts with no segments
        targetPace = baselineRpm * (workout.base_intensity_percent / 100);
      }
    }

    // Rocket Races B: override target pace with the preceding A's actual pace
    if (workout.day_type === 'rocket_races_b' && rocketASession?.actual_pace) {
      targetPace = rocketASession.actual_pace;
    }
    return targetPace;
  };

  /** The unit as the results form names it ("Meters"). */
  const outputUnitLabel = () => SCORE_UNITS.find(u => u.value === selectedUnit)?.label ?? selectedUnit;

  /** The typed output as a rate per work minute (watts are already a rate). */
  const outputRate = () => {
    const output = parseFloat(logOutput) || 0;
    if (isRateUnit(selectedUnit)) return output;
    return output / ((workout ? calculateWorkDurationMinutes(workout) : 0) || Math.max(totalElapsed / 60, 1));
  };

  /** That rate as the form shows it: "255.0 meters/min · 1:58/500m". */
  const outputPaceText = () => {
    const rate = outputRate();
    if (isRateUnit(selectedUnit)) {
      const rpm = echoRpm(rate, 'watts', modality);
      return `${Math.round(rate)} ${selectedUnit}${rpm ? ` · ${rpm}` : ''}`;
    }
    const extra = selectedUnit === 'meters' ? ergSplit(rate, modality)
      : selectedUnit === 'cal' ? echoRpm(rate, 'cal_min', modality) : null;
    return `${rate.toFixed(1)} ${selectedUnit}/min${extra ? ` · ${extra}` : ''}`;
  };

  const handleSave = async () => {
    if (!workout) return;
    const hr = { avg: heartRateProblem(logAvgHR), peak: heartRateProblem(logPeakHR) };
    setHrProblem(hr);
    const noOutput = outputProblem(logOutput, outputUnitLabel());
    setOutputError(noOutput);
    if (hr.avg || hr.peak || noOutput) return;
    // Asked once per number: the second tap on the same number saves it.
    if (!outputQuestion) {
      const target = computeTargetPace(segments);
      const question = workout.day_type === 'time_trial'
        ? baselineNote(logOutput, outputUnitLabel(), formatTime(calculateWorkDurationSeconds(workout) || totalElapsed), outputPaceText())
        : target != null && target > 0 ? offTargetNote(outputRate(), target)
        : offBaselineNote(outputRate(), baseline?.calculated_rpm ?? null);
      if (question) { setOutputQuestion(question); return; }
    }
    setSaving(true);
    try {
      const output = parseFloat(logOutput) || 0;
      const durationMin = calculateWorkDurationMinutes(workout) || Math.round(totalElapsed / 60);
      // Rate units (watts): the logged score IS the pace — don't divide by time.
      const rpm = isRateUnit(selectedUnit)
        ? output
        : (durationMin > 0 ? output / durationMin : 0);

      const targetPace = computeTargetPace(segments);

      const perfRatio = targetPace && targetPace > 0 && rpm > 0 ? rpm / targetPace : null;

      // Build rich workout_data (matches mobile app)
      const workSegs = segments.filter(s => s.type === 'work');
      const restSegs = segments.filter(s => s.type === 'rest' || s.type === 'block-rest');
      const totalWorkSeconds = workSegs.reduce((sum, s) => sum + s.duration, 0);
      const totalRestSeconds = restSegs.reduce((sum, s) => sum + s.duration, 0);
      const avgWorkRestRatio = totalRestSeconds > 0 ? totalWorkSeconds / totalRestSeconds : null;

      // Optional per-interval scores: one slot per work segment, null = not
      // entered. Only persisted when at least one round was scored, so
      // total-only sessions keep their exact historical workout_data shape.
      const parsedIntervalScores = intervalScores.map(v => (v.trim() === '' ? null : parseFloat(v)));
      const hasIntervalScores = parsedIntervalScores.some(v => v != null && Number.isFinite(v));

      // Save session. Sequence identity: sequence_position is THE position
      // trained; program_day/program_day_number keep the catalog content
      // reference (historical continuity + phase/analytics reads).
      const saved = await saveWorkoutSession({
        date: localDateString(),
        program_day: catalogDay ?? dayNumber,
        program_day_number: catalogDay ?? dayNumber,
        sequence_position: dayNumber,
        // Continuum Phase 2: the target snapshot frozen when the session started.
        targets: curveMode && dayTargets?.snapshot ? (dayTargets.snapshot as unknown as Record<string, unknown>) : null,
        day_type: workout.day_type,
        modality,
        units: selectedUnit,
        target_pace: targetPace,
        actual_pace: rpm,
        total_output: output,
        performance_ratio: perfRatio,
        calculated_rpm: rpm,
        average_heart_rate: parseInt(logAvgHR) || null,
        peak_heart_rate: parseInt(logPeakHR) || null,
        perceived_exertion: logRPE,
        workout_data: {
          intervals_completed: workSegs.length,
          total_intervals: workSegs.length,
          total_work_time: totalWorkSeconds,
          total_rest_time: totalRestSeconds,
          avg_work_rest_ratio: avgWorkRestRatio,
          ...(hasIntervalScores ? { interval_scores: parsedIntervalScores } : {}),
        },
        completed: true,
        program_version: programVersion,
      });
      setCompletedSession(saved);
      // PR = best output ever for this day-type/modality/units (time trials excluded).
      if (workout.day_type !== 'time_trial') {
        setCompletedIsPR(await isPersonalBestSession(saved).catch(() => false));
      }

      // Save time trial baseline if this is a time trial
      if (workout.day_type === 'time_trial' && output > 0) {
        await saveTimeTrial({
          modality,
          total_output: output,
          calculated_rpm: rpm,
          units: selectedUnit,
        });
      }

      // Update performance metrics.
      // Max-effort days (anaerobic) have no target, so until 2026-11-11 they
      // wrote no metrics at all and the sequencer never saw the glycolytic
      // root. They now record output relative to the modality's time-trial
      // baseline pace (the athlete's all-out output vs their aerobic
      // baseline), through the same rolling path — so they get a rolling
      // average, a trend, a count and a best pace like every other type.
      // Time trials stay excluded: they recalibrate rather than train.
      if (perfRatio != null && rpm > 0) {
        await updatePerformanceMetrics(workout.day_type, modality, perfRatio, rpm).catch(() => {});
      } else if (rpm > 0 && workout.day_type !== 'time_trial' && hasMatchingBaseline && baseline) {
        const basePace = isRateUnit(selectedUnit) ? (baseline.total_output ?? 0) : (baseline.calculated_rpm ?? 0);
        if (basePace > 0) {
          await updatePerformanceMetrics(workout.day_type, modality, rpm / basePace, rpm).catch(() => {});
        }
      }

      // Continuum Phase 2: fold this session into the athlete's curve now, so
      // tomorrow's target reflects it (the daily tick is the safety net).
      supabase.functions.invoke('engine-continuum-backfill', { body: {} }).catch(() => {});

      // Advance the pointer if the athlete trained at or past it. Sequence
      // identity: advancement is position + 1, clamped to the program length.
      if (dayNumber >= currentDay) {
        const next = programLength != null ? Math.min(dayNumber + 1, programLength) : dayNumber + 1;
        await advanceCurrentDay(next).catch(() => {});
      }

      setStage('complete');
    } catch {
      // still mark complete so user isn't stuck
      setStage('complete');
    }
    setSaving(false);
  };

  // ── Derived ──
  // Month fence: locked when this day's mapped month exceeds paid entitlement.
  const monthLocked = dayMonth != null && dayMonth > monthsUnlocked;
  const seg = segments[segIndex] ?? null;
  const segProgress = seg ? 1 - (timeLeft / seg.duration) : 0;
  const totalDur = totalSegmentDuration(segments);
  const overallProgress = totalDur > 0 ? totalElapsed / totalDur : 0;
  const isTimeTrial = workout?.day_type === 'time_trial';

  /** "Pace this". With a time trial on this machine and unit, the coach is
   *  asked. With none, there is no target to pace from, so the member gets
   *  the app's own fixed answer (engine-no-time-trial.ts): it says no time
   *  trial is recorded, encourages one, and gives the day's effort by feel.
   *  The AI is not asked (2026-12-14: two new members were paced on Day 3 as
   *  if a target existed). A time-trial day is all-out and needs no target. */
  const handlePaceThis = async () => {
    const coachState = { modality, units: selectedUnit, targetPace: workout ? computeTargetPace(generateSegments(workout)) : null, screenTargets: workout ? screenTargetLines() : null };
    const ask = () => navigate(`/engine/training/${dayNumber}/review`, { state: { autoQuestion: 'How should I pace this?', ...coachState } });
    if (!modality || !selectedUnit || isTimeTrial || hasMatchingBaseline) return ask();
    let trials: EngineTimeTrial[];
    try {
      trials = await loadTimeTrialBaselines();
    } catch {
      return ask();
    }
    const which = noTrialCase(trials, modality, selectedUnit);
    if (!which) return ask();
    const machineLabel = (value: string) => MODALITIES.find((m) => m.value === value)?.label ?? value.replace(/_/g, ' ');
    const unitLabel = (value: string) => (SCORE_UNITS.find((u) => u.value === value)?.label ?? value).toLowerCase();
    const answer = noTimeTrialAnswer({
      which,
      machine: machineLabel(modality),
      units: unitLabel(selectedUnit),
      otherMachine: which.kind === 'other_machine' ? machineLabel(which.modality) : undefined,
      otherUnits: which.kind === 'other_unit' ? unitLabel(which.units) : undefined,
      trialDay: timeTrialPosition,
      dayType: workout?.day_type ?? null,
    });
    navigate(`/engine/training/${dayNumber}/review`, { state: { paceWithoutTrial: { answer, trialDay: timeTrialPosition }, ...coachState } });
  };

  // ── Block preview data ──
  function getBlocks(): { index: number; bp: BlockParams; }[] {
    if (!workout) return [];
    const raw = [workout.block_1_params, workout.block_2_params, workout.block_3_params, workout.block_4_params];
    const result: { index: number; bp: BlockParams }[] = [];
    for (let i = 0; i < (workout.block_count ?? 1); i++) {
      if (raw[i]) result.push({ index: i, bp: raw[i] as unknown as BlockParams });
    }
    return result;
  }

  // ── Render: Equipment Selection ──

  function renderEquipment() {
    const selectedMod = MODALITIES.find(m => m.value === modality);
    const activeCategory = expandedCategory || (selectedMod?.category ?? '');

    return (
      <div className="engine-page">
        {loadError && (
          <div style={{ padding: '8px 16px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, margin: '0 0 12px', color: 'var(--text-muted)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={14} />
            {loadError}
            <button onClick={() => setLoadError('')} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>&times;</button>
          </div>
        )}
        <div className="engine-section">
          <button
            className="engine-btn engine-btn-secondary engine-btn-sm"
            onClick={() => navigate('/engine')}
          >
            <ChevronLeft size={16} /> Dashboard
          </button>

          <div className="engine-card">
            <div className="engine-section">
              {previousSession && (
                <div style={{ marginBottom: 12 }}>
                  <span className="engine-badge engine-badge--endurance">
                    <Check size={10} /> Done
                  </span>
                </div>
              )}

              {/* Workout structure — what this day IS, before any equipment is
                  picked. An athlete browsing ahead used to see only the picker
                  and a Continue button and concluded the plan was hidden. Pace
                  targets still wait for the modality (they need its baseline). */}
              {workout && (() => {
                const st = describeWorkout(workout);
                if (!st.blocks.length) return null;
                return (
                  <>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                        {calculateWorkDurationMinutes(workout)} min work{st.blockCount > 1 ? ` · ${st.blockCount} blocks` : ''}
                      </div>
                      {st.blocks.map((b, i) => (
                        <div key={i} style={{ fontSize: 14, color: 'var(--text-dim)', lineHeight: 1.6 }}>
                          {st.blocks.length > 1 && <strong style={{ color: 'var(--text)', fontWeight: 600 }}>Block {i + 1}: </strong>}
                          {b.long}
                        </div>
                      ))}
                      {!isTimeTrial && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                          Pick your equipment to see pace targets.
                        </div>
                      )}
                    </div>
                    <hr className="engine-divider" />
                  </>
                );
              })()}

              {/* Category buttons */}
              <div>
                <span className="engine-label">Select Modality</span>
                <div className="engine-category-row">
                  {CATEGORIES.map(cat => {
                    const isSelected = selectedMod?.category === cat;
                    const isExpanded = expandedCategory === cat && !isSelected;
                    return (
                      <button
                        key={cat}
                        className={'engine-category-btn' + (isSelected ? ' active' : '') + (isExpanded ? ' expanded' : '')}
                        onClick={() => handleSelectCategory(cat)}
                      >
                        {CATEGORY_LABELS[cat]}
                        {isSelected && <Check size={12} />}
                        {isExpanded && <ChevronDown size={12} />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Equipment sub-menu */}
              {activeCategory && (
                <div className="engine-equipment-submenu">
                  {MODALITIES
                    .filter(m => m.category === activeCategory)
                    .map(m => (
                      <button
                        key={m.value}
                        className={'engine-equipment-btn' + (modality === m.value ? ' active' : '')}
                        onClick={() => handleSelectModality(m.value)}
                      >
                        {m.label}
                      </button>
                    ))}
                </div>
              )}

              {/* Unit selection — visible when modality selected */}
              {modality && (
                <>
                  <hr className="engine-divider" />
                  <div>
                    <span className="engine-label">Select Units</span>
                    <div className="engine-unit-row">
                      {SCORE_UNITS.map(u => (
                        <button
                          key={u.value}
                          className={'engine-unit-btn' + (selectedUnit === u.value ? ' active' : '')}
                          onClick={() => handleSelectUnit(u.value)}
                        >
                          {u.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* Baseline note — one quiet line tied to the modality/unit
                  selection. The full figure lives on the preview beside the
                  targets it drives. */}
              {hasMatchingBaseline && baseline && (() => {
                const { total, pace, extra } = baselineSummary(baseline, modality);
                const unitLabel = SCORE_UNITS.find(u => u.value === selectedUnit)?.label;
                const figures = [total, pace !== total ? pace : null, extra].filter(Boolean).join(' · ');
                return (
                  <div style={{ fontSize: 13, color: 'var(--text-dim)', textAlign: 'center', lineHeight: 1.5 }}>
                    {isTimeTrial ? 'Current baseline' : 'Baseline'} for <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{selectedMod?.label} · {unitLabel}</strong>
                    <span style={{ display: 'block', fontFamily: "'JetBrains Mono', monospace", color: 'var(--text)' }}>{figures}</span>
                  </div>
                );
              })()}

              {/* Baseline warning */}
              {modality && selectedUnit && !hasMatchingBaseline && !isTimeTrial && (
                <div style={{
                  display: 'flex', alignItems: 'flex-start', gap: 10,
                  background: 'rgba(234,179,8,.08)', border: '1px solid rgba(234,179,8,.25)',
                  borderRadius: 10, padding: '12px 14px',
                }}>
                  <AlertTriangle size={16} color="#eab308" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                    No time trial baseline for <strong>{selectedMod?.label}</strong> with <strong>{SCORE_UNITS.find(u => u.value === selectedUnit)?.label}</strong>.
                    Complete a time trial to see pace targets.
                    {timeTrialPosition != null && (
                      <div style={{ marginTop: 8 }}>
                        <button type="button" className="engine-btn engine-btn-secondary" onClick={openTimeTrialDay} style={{ fontSize: 13, padding: '6px 12px' }}>
                          Do the time trial on this machine (Day {timeTrialPosition})
                        </button>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>Today's session stays next up for when you come back.</div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {modality && selectedUnit && isTimeTrial && !hasMatchingBaseline && (
                <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: '8px 0' }}>
                  This time trial will set your first baseline for {selectedMod?.label} in {SCORE_UNITS.find(u => u.value === selectedUnit)?.label}.
                </div>
              )}

              <button
                className="engine-btn engine-btn-primary"
                onClick={handleContinueToPreview}
                disabled={!modality || !selectedUnit}
                style={{ width: '100%' }}
              >
                See workout <ChevronRight size={18} />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Render: Preview ──

  function renderPreview() {
    const blocks = getBlocks();
    const breakdown = breakdownFor(blocks);

    return (
      <div className="engine-page">
        <div className="engine-section">
          <button
            className="engine-btn engine-btn-secondary engine-btn-sm"
            onClick={() => setStage('equipment')}
          >
            <ChevronLeft size={16} /> Back
          </button>

          <div className="engine-card">
            <div className="engine-section">
              {isTimeTrial && (
                <p className="engine-subheader">
                  All-out effort for {formatDuration(resolveNum(blocks[0]?.bp.workDuration, 600))}.
                  Your result sets pace targets for future workouts.
                </p>
              )}

              {/* "Why today" — the sequencer's one-line reason, coach voice.
                  Deliberately unlabeled (no "AI", no badge): the program simply
                  explains itself. Absent on catalog days. */}
              {dayReason && (
                <p style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: 0, textAlign: 'center', fontStyle: 'italic' }}>
                  {dayReason}
                </p>
              )}

              {/* Energy-system spectrum — above the stat cards; where today sits
                  slow→fast, from the prescription's paceRange. */}
              <FiberSpectrum dayType={workout?.day_type} />

              {/* Stats row — forced 2-up on all platforms (engine-grid stacks on
                  mobile; these values are short and read fine side-by-side). */}
              <div className={'engine-stats-row' + (hasMatchingBaseline ? ' engine-stats-row--3' : '')}>
                <div className="engine-stat">
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>
                    {workout ? calculateWorkDurationMinutes(workout) : '—'}
                  </div>
                  <div className="engine-stat-label">Work Min</div>
                </div>
                <div className="engine-stat">
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>
                    {workout?.block_count ?? 1}
                  </div>
                  <div className="engine-stat-label">Blocks</div>
                </div>
                {/* Baseline the interval targets below are computed from. */}
                {hasMatchingBaseline && baseline && (() => {
                  const { pace, extra } = baselineSummary(baseline, modality);
                  const modLabel = MODALITIES.find(m => m.value === modality)?.label ?? 'Baseline';
                  return (
                    <div className="engine-stat engine-stat--span">
                      <div className="engine-stat-value" style={{ fontSize: 22 }}>{pace || '—'}</div>
                      <div className="engine-stat-label">{modLabel} Baseline{extra ? ` · ${extra}` : ''}</div>
                    </div>
                  );
                })()}
              </div>

              {/* Plain parameters summary — states the structure in words, since the
                  Workout Breakdown below lists every round but never summarizes it. */}
              {!isTimeTrial && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, textAlign: 'center' }}>
                  {blocks.map(({ index: blockIdx, bp }) => {
                    const rounds = resolveNum(bp.rounds, 1);
                    const workDur = resolveNum(bp.workDuration, 0) || (bp.workDurationOptions?.[0] ?? 0);
                    const restDur = resolveRest(bp.restDuration, workDur) || (bp.restDurationOptions?.[0] ?? 0);
                    if (!workDur) return null;

                    // Work/rest can change each round (increasing/decreasing intervals);
                    // show a start→end range so the line stays accurate, not just round 1.
                    const workInc = bp.workDurationIncrement ?? 0;
                    const restInc = bp.restDurationIncrement ?? 0;
                    const finalWork = Math.max(0, workDur + (rounds - 1) * workInc);
                    const finalRest = Math.max(0, restDur + (rounds - 1) * restInc);
                    const workStr = workInc
                      ? `${formatDuration(workDur)} → ${formatDuration(finalWork)} work`
                      : `${formatDuration(workDur)} work`;
                    const restStr = restDur <= 0
                      ? ''
                      : restInc
                        ? ` / ${formatDuration(restDur)} → ${formatDuration(finalRest)} rest`
                        : ` / ${formatDuration(restDur)} rest`;

                    return (
                      <div key={`summary-${blockIdx}`} style={{ fontSize: 14, color: 'var(--text-dim)' }}>
                        {blocks.length > 1 && <strong style={{ color: 'var(--text)' }}>Block {blockIdx + 1}: </strong>}
                        {rounds} {rounds === 1 ? 'round' : 'rounds'} · {workStr}{restStr}
                      </div>
                    );
                  })}
                </div>
              )}

              <hr className="engine-divider" />

              {/* Workout Breakdown — collapsible segment-by-segment preview */}
              <div className="engine-collapsible-card">
              <button
                onClick={() => setBreakdownExpanded(!breakdownExpanded)}
                className="engine-breakdown-toggle"
              >
                <ChevronDown
                  size={14}
                  style={{
                    transform: breakdownExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                    transition: 'transform 0.2s',
                  }}
                />
                Workout Details
              </button>

              {breakdownExpanded && (
                <div className="engine-breakdown">
                  {/* The rows come from buildBreakdown (lib/engineBreakdown.ts), the same
                      rows the AI Coach is sent, so the coach can never quote a
                      target that differs from this screen (2026-11-26). */}
                  {breakdown.map((block, blockArrayIdx) => {
                    const renderRow = (row: BreakdownRow) => row.kind === 'rest' ? (
                      <div key={row.key} className="engine-breakdown-row engine-breakdown-row--rest">
                        <span className="engine-breakdown-label engine-breakdown-label--rest">REST</span>
                        <span className="engine-breakdown-dur">{formatDuration(row.durationSeconds)}</span>
                      </div>
                    ) : (
                      <div key={row.key} className={'engine-breakdown-row' + (row.variant ? ` engine-breakdown-row--${row.variant}` : '')}>
                        <span className={'engine-breakdown-label' + (row.variant ? ` engine-breakdown-label--${row.variant}` : '')}>{row.label}</span>
                        <span className="engine-breakdown-dur">{formatDuration(row.durationSeconds)}</span>
                        <span className={'engine-breakdown-goal' + (row.variant ? ` engine-breakdown-goal--${row.variant}` : '')}>
                          {row.goal != null ? <GoalWithPace goal={row.goal} durationSeconds={row.durationSeconds} unit={selectedUnit} modality={modality} /> : row.text}
                        </span>
                      </div>
                    );
                    // Rows of one round are wrapped together, as before.
                    const out: React.ReactNode[] = [];
                    for (let i = 0; i < block.rows.length; i++) {
                      const row = block.rows[i];
                      if (row.group == null) { out.push(renderRow(row)); continue; }
                      const members = [row];
                      while (i + 1 < block.rows.length && block.rows[i + 1].group === row.group) members.push(block.rows[++i]);
                      out.push(<div key={`g-${row.group}`}>{members.map(renderRow)}</div>);
                    }
                    return (
                      <div key={block.blockIdx}>
                        {/* Block header (only when multiple blocks) */}
                        {breakdown.length > 1 && (
                          <div className="engine-breakdown-block-header">
                            <span>Block {block.blockIdx + 1}</span>
                            {block.pace && (
                              <span className={'engine-badge ' + (block.pace === 'MAX' ? 'engine-badge--strength' : 'engine-badge--default')}>
                                {block.pace}
                              </span>
                            )}
                          </div>
                        )}
                        <div className="engine-breakdown-segments">{out}</div>
                        {/* Block rest between blocks */}
                        {workout?.set_rest_seconds && blockArrayIdx < breakdown.length - 1 && (
                          <div className="engine-breakdown-row engine-breakdown-row--block-rest">
                            <span className="engine-breakdown-label engine-breakdown-label--rest">BLOCK REST</span>
                            <span className="engine-breakdown-dur">{formatDuration(workout.set_rest_seconds)}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              </div>

              {/* Workout History — past sessions of same day type */}
              {dayTypeHistory.length > 0 && (
                <div className="engine-collapsible-card">
                  <button
                    onClick={() => setHistoryExpanded(!historyExpanded)}
                    className="engine-breakdown-toggle"
                  >
                    <ChevronDown
                      size={14}
                      style={{
                        transform: historyExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s',
                      }}
                    />
                    Workout History ({dayTypeHistory.length})
                  </button>

                  {historyExpanded && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                      {dayTypeHistory.slice(0, 10).map(s => {
                        const modLabel = MODALITIES.find(m => m.value === s.modality)?.label ?? s.modality ?? '—';
                        return (
                          <div
                            key={s.id}
                            style={{
                              background: 'var(--bg)',
                              border: '1px solid var(--border)',
                              borderRadius: 8,
                              padding: '10px 14px',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 13,
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ color: 'var(--text)', fontWeight: 500 }}>
                                {new Date(s.date + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                              </span>
                              <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                                {modLabel}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12, textAlign: 'right' }}>
                              {s.actual_pace != null && (
                                <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                                  {Number(s.actual_pace).toFixed(1)} {s.units ?? ''}/min{(s.units === 'meters' ? ergSplit(Number(s.actual_pace), modality) : s.units === 'cal' ? echoRpm(Number(s.actual_pace), 'cal_min', modality) : null) ? ` · ${s.units === 'meters' ? ergSplit(Number(s.actual_pace), modality) : echoRpm(Number(s.actual_pace), 'cal_min', modality)}` : ''}
                                </span>
                              )}
                              {s.perceived_exertion != null && (
                                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                                  RPE {s.perceived_exertion}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {dayTypeHistory.length > 10 && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', padding: 4 }}>
                          +{dayTypeHistory.length - 10} more sessions
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {workout?.day_type === 'rocket_races_b' && !rocketASession ? (
                <div className="engine-card" style={{ textAlign: 'center', padding: '20px', background: 'var(--bg-muted, #1a1a2e)' }}>
                  <p style={{ marginBottom: 12, color: 'var(--text-secondary)' }}>
                    Complete <strong>Rocket Races A (Day {rocketADay ?? '?'})</strong> first to unlock pacing for this workout.
                  </p>
                  {rocketADay && (
                    <button
                      className="engine-btn engine-btn-secondary"
                      onClick={() => navigate(`/engine/day/${rocketADay}`)}
                    >
                      Go to Rocket Races A
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <button
                    className="engine-btn engine-btn-primary"
                    onClick={handleStartWorkout}
                    style={{ width: '100%' }}
                  >
                    <Play size={18} /> Start Workout
                  </button>
                  <button
                    className="engine-btn engine-btn-secondary"
                    onClick={handleLogWithoutTimer}
                    style={{ width: '100%', marginTop: 10 }}
                  >
                    Log without the timer
                  </button>

                  <hr className="engine-divider" style={{ marginTop: 20 }} />
                  <div style={{
                    fontSize: 12, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase',
                    color: 'var(--accent)', margin: '4px 0 10px',
                  }}>
                    AI Tools
                  </div>

                  {/* Quick-action coach chips — deep-link to the AI Coach with the question
                      auto-asked and today's chosen equipment passed through. */}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="engine-btn engine-btn-secondary"
                      onClick={() => navigate(`/engine/training/${dayNumber}/review`, { state: { autoQuestion: 'Can you please suggest a warmup for today?', modality, units: selectedUnit, targetPace: workout ? computeTargetPace(generateSegments(workout)) : null, screenTargets: workout ? screenTargetLines() : null } })}
                      style={{ flex: 1, color: '#ffffff' }}
                    >
                      Warm-up
                    </button>
                    <button
                      className="engine-btn engine-btn-secondary"
                      onClick={handlePaceThis}
                      style={{ flex: 1, color: '#ffffff' }}
                    >
                      Pace this
                    </button>
                  </div>
                  <button
                    className="engine-btn engine-btn-secondary"
                    onClick={() => navigate(`/engine/training/${dayNumber}/review`, { state: { modality, units: selectedUnit, targetPace: workout ? computeTargetPace(generateSegments(workout)) : null, screenTargets: workout ? screenTargetLines() : null } })}
                    style={{ width: '100%', marginTop: 8, color: '#ffffff' }}
                  >
                    AI Coach
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Render: Ready (waiting for user to start countdown) ──

  // Completion interstitial between the final segment and the log form —
  // a breath and the total time before the app asks for anything. Also the
  // natural future home for PR flags and the share card.
  function renderFinished() {
    return (
      <div className="engine-page" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, minHeight: '60vh', textAlign: 'center' }}>
        <span
          className={'engine-badge ' + dayTypeBadge(workout?.day_type ?? '')}
          style={{ fontSize: 14, padding: '6px 16px' }}
        >
          {(workout?.day_type ?? '').replace(/_/g, ' ')}
        </span>
        <div>
          <div style={{ fontSize: 26, fontWeight: 800 }}>Session complete</div>
          <div style={{ fontSize: 14, color: 'var(--text-dim)', marginTop: 4 }}>Day {dayNumber}</div>
        </div>
        <div className="engine-timer" style={{ color: 'var(--text)' }}>{formatTime(totalElapsed)}</div>
        <button
          className="engine-btn engine-btn-primary"
          onClick={() => { track('log_started', { kind: 'engine' }); setStage('logging'); }}
        >
          Log your result →
        </button>
      </div>
    );
  }

  function renderReady() {
    return (
      <div className="engine-page" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 32, minHeight: '60vh' }}>
        <div style={{ textAlign: 'center' }}>
          <span
            className={'engine-badge ' + dayTypeBadge(workout?.day_type ?? '')}
            style={{ fontSize: 14, padding: '6px 16px' }}
          >
            {(workout?.day_type ?? '').replace(/_/g, ' ')}
          </span>
        </div>

        <div className="engine-timer" style={{ color: 'var(--text)' }}>
          {formatTime(timeLeft)}
        </div>

        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          {segments.length > 0 && segments[0].label} — Block 1
        </div>

        <div style={{ fontSize: 13, color: 'var(--text-dim)', textAlign: 'center' }}>
          Press Start for a 3-2-1 countdown.
        </div>

        <div style={{ display: 'flex', gap: 12, width: '100%', maxWidth: 320 }}>
          <button
            className="engine-btn engine-btn-secondary"
            onClick={() => setStage('preview')}
            style={{ flex: 1 }}
          >
            <ChevronLeft size={16} /> Back
          </button>
          <button
            className="engine-btn engine-btn-primary"
            onClick={handleBeginCountdown}
            style={{ flex: 2 }}
          >
            <Play size={18} /> Start
          </button>
        </div>
      </div>
    );
  }

  // ── Render: 3-2-1-GO countdown ──

  function renderCountdown() {
    return (
      <div className="engine-page" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 32, minHeight: '60vh' }}>
        <div style={{ textAlign: 'center' }}>
          <span
            className={'engine-badge ' + dayTypeBadge(workout?.day_type ?? '')}
            style={{ fontSize: 14, padding: '6px 16px' }}
          >
            {(workout?.day_type ?? '').replace(/_/g, ' ')}
          </span>
        </div>

        <div
          className="engine-timer"
          aria-live="assertive"
          style={{
            fontSize: 'clamp(96px, 30vw, 160px)',
            lineHeight: 1,
            color: countdownVal === 'go' ? 'var(--accent)' : 'var(--text)',
          }}
        >
          {countdownVal === 'go' ? 'GO' : countdownVal}
        </div>

        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          {segments.length > 0 && segments[0].label} — Block 1
        </div>
      </div>
    );
  }

  // ── Render: Active Workout ──

  function renderActive() {
    const isBurst = seg?.label === 'BURST';
    const isFlux = seg?.label === 'Flux';
    const isRest = seg?.type === 'rest' || seg?.type === 'block-rest';

    const bgColor = isBurst
      ? 'rgba(239,68,68,.1)'
      : isFlux
        ? 'rgba(168,85,247,.1)'
        : isRest
          ? 'var(--surface)'
          : 'var(--bg)';

    const timerColor = isBurst
      ? '#f87171'
      : isFlux
        ? '#c084fc'
        : isRest
          ? 'var(--text-muted)'
          : 'var(--text)';

    // Count work segments for round display
    const workSegsInBlock = segments.filter(
      s => s.blockIndex === (seg?.blockIndex ?? 0) && s.type === 'work' && s.label !== 'BURST',
    );
    const currentRoundInBlock = seg
      ? segments.slice(0, segIndex + 1).filter(
          s => s.blockIndex === seg.blockIndex && s.type === 'work' && s.label !== 'BURST',
        ).length
      : 0;

    // Calculate per-interval goal for current segment
    let currentGoal: number | null = null;
    if (seg && seg.type === 'work' && workout) {
      const raw = [workout.block_1_params, workout.block_2_params, workout.block_3_params, workout.block_4_params][seg.blockIndex];
      const bp = raw as unknown as BlockParams | null;
      const rollingAdj = effectiveRollingMult(workout, performanceMetrics);
      if (bp) {
        // The goal for this part is the one Workout Details showed for it:
        // the same row (2026-11-26). Work parts are generated in the same
        // order as the rows, so the n-th work part of the block is the n-th
        // work row. If the two ever disagree on the part's length, fall back
        // to the earlier calculation rather than show another part's goal.
        const nthWork = segments.slice(0, segIndex).filter((x) => x.type === 'work' && x.blockIndex === seg.blockIndex).length;
        const row = workRowAt(breakdownFor(getBlocks()), seg.blockIndex, nthWork);
        if (row && row.durationSeconds === seg.duration) {
          currentGoal = row.goal;
        } else {
          // ordinal among same-label work segments of this block, as the snapshot is keyed
          const ordinal = segments.slice(0, segIndex).filter((x) => x.type === 'work' && x.blockIndex === seg.blockIndex && x.label === seg.label).length;
          currentGoal = goalFor(bp, seg.duration, seg.label, seg.blockIndex, ordinal, baseline?.calculated_rpm ?? 0, rollingAdj);
        }
      }
    }

    return (
      <div className="engine-page" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        {/* Segment label */}
        <div style={{ textAlign: 'center' }}>
          <span
            className={'engine-badge ' + (
              isBurst ? 'engine-badge--strength' :
              isFlux ? 'engine-badge--hypertrophy' :
              isRest ? 'engine-badge--default' :
              'engine-badge--endurance'
            )}
            style={{ fontSize: 14, padding: '6px 16px' }}
          >
            {seg?.label ?? 'Ready'}
          </span>
        </div>

        {/* Timer */}
        <div
          className="engine-card"
          style={{ textAlign: 'center', background: bgColor, transition: 'background .3s' }}
        >
          <div className="engine-timer" style={{ color: timerColor }}>
            {formatTime(timeLeft)}
          </div>

          {currentGoal != null ? (
            <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--accent)', marginTop: 8 }}>
              Goal: ~{currentGoal % 1 === 0 ? currentGoal : currentGoal.toFixed(1)} {selectedUnit}
            </div>
          ) : seg?.intensity ? (
            <div style={{ fontSize: 16, fontWeight: 600, color: timerColor, marginTop: 8 }}>
              {seg.intensity}
            </div>
          ) : null}

          {/* Segment progress */}
          <div className="engine-progress-bar" style={{ marginTop: 16, height: 4 }}>
            <div
              className="engine-progress-fill"
              style={{
                width: `${segProgress * 100}%`,
                background: isBurst ? '#f87171' : isFlux ? '#c084fc' : undefined,
              }}
            />
          </div>
        </div>

        {/* Info row */}
        <div className="engine-grid">
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value" style={{ fontSize: 22, color: '#ffffff' }}>
              {seg ? `${seg.blockIndex + 1}/${workout?.block_count ?? 1}` : '—'}
            </div>
            <div className="engine-stat-label">Block</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value" style={{ fontSize: 22, color: '#ffffff' }}>
              {workSegsInBlock.length > 1 ? `${currentRoundInBlock}/${workSegsInBlock.length}` : '—'}
            </div>
            <div className="engine-stat-label">Round</div>
          </div>
        </div>

        {/* Overall progress */}
        <div className="engine-progress">
          <div className="engine-progress-header">
            <span className="engine-progress-label">Total</span>
            <span className="engine-progress-count">{formatTime(totalElapsed)} elapsed</span>
          </div>
          <div className="engine-progress-bar">
            <div className="engine-progress-fill" style={{ width: `${Math.min(overallProgress * 100, 100)}%` }} />
          </div>
        </div>

        {/* Controls */}
        {endAsked && (
          <div role="alert" style={{ textAlign: 'center', fontSize: 13, color: 'var(--text-dim)', marginBottom: 10 }}>
            End this session now and log your result? The clock is still running.
          </div>
        )}
        <div className="engine-workout-controls" style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
          {endAsked ? (
            <button
              className="engine-btn engine-btn-secondary"
              onClick={() => setEndAsked(false)}
              style={{ flex: 1, maxWidth: 200 }}
            >
              <Play size={18} /> Keep going
            </button>
          ) : (
            <button
              className="engine-btn engine-btn-secondary"
              onClick={handleTogglePause}
              style={{ flex: 1, maxWidth: 200 }}
            >
              {isPaused ? <><Play size={18} /> Resume</> : <><Pause size={18} /> Pause</>}
            </button>
          )}
          <button
            className="engine-btn engine-btn-secondary"
            onClick={handleEndWorkout}
            style={{ flex: 1, maxWidth: 200, borderColor: 'rgba(239,68,68,.3)', color: '#f87171' }}
          >
            <Square size={18} /> {endAsked ? 'End session' : 'Skip to End'}
          </button>
        </div>
      </div>
    );
  }

  // ── Render: Logging ──

  function renderLogging() {
    return (
      <div className="engine-page">
        <div className="engine-card">
          <div className="engine-section">
            <h2 className="engine-header">
              {isTimeTrial ? 'Record Baseline' : 'Log Results'}
            </h2>
            <p className="engine-subheader">
              {isTimeTrial
                ? 'Enter your total output. This sets your pace targets for future workouts.'
                : `Day ${dayNumber} — ${(workout?.day_type ?? '').replace(/_/g, ' ')}`
              }
            </p>

            <hr className="engine-divider" />

            {/* Output */}
            <div>
              <span className="engine-label">
                {isRateUnit(selectedUnit) ? 'Average' : 'Total Output'} ({SCORE_UNITS.find(u => u.value === selectedUnit)?.label ?? selectedUnit})
                {totalIsAuto && (
                  <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: '#2ec486', textTransform: 'none', letterSpacing: 0 }}>
                    auto from intervals — edit to override
                  </span>
                )}
              </span>
              <input
                className="engine-input"
                type="number"
                inputMode="decimal"
                placeholder="e.g. 150"
                value={logOutput}
                aria-invalid={outputError ? true : undefined}
                onChange={e => { setLogOutput(e.target.value); setTotalIsAuto(false); }}
              />
              {outputError && <div role="alert" style={{ color: 'var(--danger, #e74c3c)', fontSize: 12, marginTop: 4 }}>{outputError}</div>}
            </div>

            {/* Optional per-interval scores — only for days with 2+ work
                segments (a single-interval day's "interval" IS the total).
                Inputs derive from the live segment array, so AI-sequencer
                days render the right count and grouping automatically. */}
            {(() => {
              const workSegsLog = segments.filter(s => s.type === 'work');
              if (isTimeTrial || workSegsLog.length < 2) return null;
              const groups: { blockIndex: number; globalIdxs: number[] }[] = [];
              workSegsLog.forEach((s, i) => {
                const last = groups[groups.length - 1];
                if (!last || last.blockIndex !== s.blockIndex) groups.push({ blockIndex: s.blockIndex, globalIdxs: [i] });
                else last.globalIdxs.push(i);
              });
              const filled = intervalScores
                .map(v => (v.trim() === '' ? null : parseFloat(v)))
                .filter((v): v is number => v != null && Number.isFinite(v));
              const fadePct = filled.length >= 2 && filled[0] > 0
                ? Math.round(((filled[filled.length - 1] - filled[0]) / filled[0]) * 100)
                : null;
              return (
                <div>
                  <button
                    type="button"
                    onClick={() => setIntervalsOpen(o => !o)}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%',
                      background: 'var(--surface2)', border: `1px ${intervalsOpen ? 'solid' : 'dashed'} var(--border)`,
                      borderRadius: intervalsOpen ? '10px 10px 0 0' : 10, padding: '12px 14px',
                      color: 'var(--text-dim)', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 600,
                      cursor: 'pointer', textAlign: 'left',
                    }}
                  >
                    <span>Add interval scores <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></span>
                    <ChevronDown size={18} style={{ transform: intervalsOpen ? 'rotate(180deg)' : undefined, transition: 'transform .2s', flexShrink: 0 }} />
                  </button>
                  {intervalsOpen && (
                    <div style={{ border: '1px solid var(--border)', borderTop: 'none', borderRadius: '0 0 10px 10px', background: 'var(--surface2)', padding: 14 }}>
                      {groups.map((g, gi) => (
                        <div key={g.blockIndex}>
                          <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--accent)', margin: gi === 0 ? '0 0 8px' : '12px 0 8px' }}>
                            Block {g.blockIndex + 1}
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                            {g.globalIdxs.map(idx => (
                              <div key={idx}>
                                <span className="engine-label" style={{ fontSize: 10, textAlign: 'center', display: 'block', marginBottom: 4 }}>Rd {idx + 1}</span>
                                <input
                                  className="engine-input"
                                  type="number"
                                  inputMode="decimal"
                                  placeholder="–"
                                  value={intervalScores[idx] ?? ''}
                                  onChange={e => handleIntervalChange(idx, e.target.value)}
                                  style={{ padding: '9px 6px', textAlign: 'center', fontSize: 14 }}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                      {fadePct != null && (
                        <div style={{ fontSize: 12.5, color: 'var(--text-dim)', marginTop: 10, fontVariantNumeric: 'tabular-nums' }}>
                          First → last round: <span style={{ color: 'var(--text)', fontWeight: 600 }}>{filled[0]} → {filled[filled.length - 1]} {selectedUnit}</span> ({fadePct >= 0 ? '+' : ''}{fadePct}%)
                        </div>
                      )}
                      <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '12px 0 0', lineHeight: 1.5 }}>
                        Fill what you have — blank rounds are fine. Filling every round totals it for you.
                      </p>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Heart rate */}
            {!isTimeTrial && (
              <div className="engine-grid">
                <div>
                  <span className="engine-label">Avg Heart Rate</span>
                  <input
                    className="engine-input"
                    type="number"
                    inputMode="numeric"
                    placeholder="bpm"
                    value={logAvgHR}
                    onChange={e => { setLogAvgHR(e.target.value); setHrProblem(p => ({ ...p, avg: null })); }}
                  />
                  {hrProblem.avg && <div role="alert" style={{ color: 'var(--danger, #e74c3c)', fontSize: 12, marginTop: 4 }}>{hrProblem.avg}</div>}
                </div>
                <div>
                  <span className="engine-label">Peak Heart Rate</span>
                  <input
                    className="engine-input"
                    type="number"
                    inputMode="numeric"
                    placeholder="bpm"
                    value={logPeakHR}
                    onChange={e => { setLogPeakHR(e.target.value); setHrProblem(p => ({ ...p, peak: null })); }}
                  />
                  {hrProblem.peak && <div role="alert" style={{ color: 'var(--danger, #e74c3c)', fontSize: 12, marginTop: 4 }}>{hrProblem.peak}</div>}
                </div>
              </div>
            )}

            {/* RPE */}
            <div>
              <span className="engine-label">RPE (1–10)</span>
              <div className="engine-rpe-grid" style={{ display: 'flex', gap: 4 }}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map(n => (
                  <button
                    key={n}
                    className="engine-card"
                    onClick={() => setLogRPE(n)}
                    style={{
                      flex: 1,
                      padding: '10px 0',
                      textAlign: 'center',
                      cursor: 'pointer',
                      fontSize: 14,
                      fontWeight: 700,
                      transition: 'all .15s',
                      borderColor: logRPE === n ? 'var(--accent)' : undefined,
                      background: logRPE === n ? 'var(--accent-glow)' : undefined,
                      color: logRPE === n ? 'var(--accent)' : 'var(--text-dim)',
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            {/* Duration summary — pace is per WORK minute (the workout's defined
                work time), not the elapsed clock, so it matches the saved pace. */}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text-dim)' }}>
              <span>Work time: {formatTime((workout ? calculateWorkDurationSeconds(workout) : 0) || totalElapsed)}</span>
              {logOutput && (
                <span>Pace: {outputPaceText()}</span>
              )}
            </div>

            {outputQuestion && (
              <div role="alert" style={{ fontSize: 13, lineHeight: 1.45, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--danger, #e74c3c)', color: 'var(--text)' }}>{outputQuestion}</div>
            )}

            <button
              className="engine-btn engine-btn-primary"
              onClick={handleSave}
              disabled={saving}
              style={{ width: '100%' }}
            >
              {saving ? 'Saving...' : <><Check size={18} /> {outputQuestion ? (isTimeTrial ? 'Yes, save my baseline' : 'Save anyway') : (isTimeTrial ? 'Save Baseline' : 'Save Session')}</>}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Render: Complete ──

  function renderComplete() {
    return (
      <div className="engine-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="engine-card" style={{ maxWidth: 440, width: '100%', textAlign: 'center' }}>
          <div className="engine-section" style={{ alignItems: 'center' }}>
            <div style={{
              width: 56,
              height: 56,
              borderRadius: 14,
              background: 'rgba(34,197,94,.15)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#4ade80',
            }}>
              <Check size={28} />
            </div>

            <h2 className="engine-header">
              {isTimeTrial ? 'Baseline Saved' : 'Workout Complete'}
            </h2>
            <p className="engine-subheader">
              Day {dayNumber} — {(workout?.day_type ?? '').replace(/_/g, ' ')}
            </p>

            {/* Summary stats */}
            <div className="engine-grid" style={{ width: '100%' }}>
              {logOutput && (
                <div className="engine-stat" style={{ textAlign: 'center' }}>
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>
                    {logOutput}
                  </div>
                  <div className="engine-stat-label">{selectedUnit}</div>
                </div>
              )}
              <div className="engine-stat" style={{ textAlign: 'center' }}>
                <div className="engine-stat-value" style={{ fontSize: 22 }}>
                  {formatTime((workout ? calculateWorkDurationSeconds(workout) : 0) || totalElapsed)}
                </div>
                <div className="engine-stat-label">Work time</div>
              </div>
            </div>

            {/* How it went against the day's target (programmed days only):
                the two numbers, not just a verdict, and the PR beside it —
                a PR used to replace the comparison. With no target, say why. */}
            {!isTimeTrial && completedSession && (() => {
              const ratio = completedSession.performance_ratio;
              const target = completedSession.target_pace;
              const dtLabel = titleCase(workout?.day_type ?? 'Engine');
              const pr = completedIsPR ? <div style={{ fontSize: 14, fontWeight: 600, color: '#4ade80', marginTop: 4 }}>{dtLabel} PR</div> : null;
              if (ratio == null || target == null || !(target > 0)) {
                return (
                  <>
                    <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 4 }}>
                      {hasMatchingBaseline ? 'This day has no set target.' : 'No time trial on this machine yet, so there was no target.'}
                    </div>
                    {pr}
                  </>
                );
              }
              const color = ratio >= 1.05 ? '#4ade80' : ratio >= 0.95 ? 'var(--text)' : '#facc15';
              const minutes = (workout ? calculateWorkDurationMinutes(workout) : 0) || Math.max(totalElapsed / 60, 1);
              const targetOutput = Math.round(isRateUnit(selectedUnit) ? target : target * minutes);
              return (
                <>
                  <div style={{ fontSize: 14, fontWeight: 600, color, marginTop: 4 }}>
                    {`${Number(parseFloat(logOutput) || 0).toLocaleString()} of ${targetOutput.toLocaleString()} ${selectedUnit} · ${Math.round(ratio * 100)}% of target`}
                  </div>
                  {pr}
                </>
              );
            })()}

            <hr className="engine-divider" style={{ width: '100%' }} />

            {!isTimeTrial && completedSession && (
              <button
                className="engine-btn engine-btn-secondary"
                onClick={() => setShowShare(true)}
                style={{ width: '100%' }}
              >
                <Share2 size={16} /> Share
              </button>
            )}
            <button
              className="engine-btn engine-btn-primary"
              onClick={() => navigate('/engine')}
              style={{ width: '100%' }}
            >
              Back to Dashboard
            </button>
            {/* Named, and not offered after the program's last day. */}
            {(programLength != null ? dayNumber < programLength : !!workout) && (
              <button
                className="engine-btn engine-btn-secondary"
                onClick={() => navigate(`/engine/training/${dayNumber + 1}`)}
                style={{ width: '100%' }}
              >
                {`Next: Day ${dayNumber + 1}${nextDayType ? ` · ${titleCase(nextDayType)}` : ''}`} <ChevronRight size={16} />
              </button>
            )}
          </div>
        </div>

        {showShare && completedSession && (
          <ShareCardModal
            data={buildEngineShareCardData(completedSession, {
              dayTypeLabel: completedSession.day_type ?? 'Engine',
              isPR: completedIsPR,
            })}
            cacheId={completedSession.id}
            onClose={() => setShowShare(false)}
          />
        )}
      </div>
    );
  }

  // ── Main Render ──

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1>Day {dayNumber}</h1>
          {workout && (
            <span className={'engine-badge ' + dayTypeBadge(workout.day_type)}>
              {workout.day_type.replace(/_/g, ' ')}
            </span>
          )}
        </header>

        {/* Viewing-ahead/behind banner: browsing other days is allowed, but an
            unlabeled non-current day reads as "the app lost track of me" (an
            athlete correctly on Day 3 opened Day 4, concluded the app was
            broken, and the day-scoped coach made it worse). */}
        {hasAccess && !monthLocked && dayMonth != null && dayNumber !== currentDay && (
          <div
            style={{
              margin: '10px 16px 0',
              padding: '10px 14px',
              background: 'rgba(250,204,21,.08)',
              border: '1px solid rgba(250,204,21,.35)',
              borderRadius: 8,
              fontSize: 13,
              lineHeight: 1.5,
              color: 'var(--text)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ flex: 1, minWidth: 200 }}>
              You're viewing <strong>Day {dayNumber}</strong> — your current day is{' '}
              <strong>Day {currentDay}</strong>.
            </span>
            <button
              className="engine-btn engine-btn-secondary engine-btn-sm"
              style={{ fontSize: 13 }}
              onClick={() => navigate(`/engine/training/${currentDay}`)}
            >
              Go to Day {currentDay}
            </button>
          </div>
        )}

        {!hasAccess && stage !== 'loading' && <EnginePaywall hasFeature={hasFeature} />}
        {hasAccess && monthLocked && (
          <div className="engine-page">
            <div className="engine-empty">
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
                <Lock size={28} style={{ color: 'var(--text-muted)' }} />
              </div>
              <div className="engine-empty-title">Month {dayMonth} is locked</div>
              <div className="engine-empty-desc">
                Day {dayNumber} is part of Month {dayMonth}. You have {monthsUnlocked}{' '}
                {monthsUnlocked === 1 ? 'month' : 'months'} unlocked — the next month unlocks with your next
                monthly payment.
              </div>
              <button className="engine-btn engine-btn-primary" onClick={() => navigate('/engine')}>
                Back to Engine
              </button>
            </div>
          </div>
        )}
        {hasAccess && !monthLocked && stage === 'loading' && dayNotFound && (
          <div className="engine-page">
            <div className="engine-empty">
              <div className="engine-empty-title">Workout not found</div>
              <div className="engine-empty-desc">Day {dayNumber} doesn't exist in this program.</div>
              <button className="engine-btn engine-btn-secondary" onClick={() => navigate('/engine')}>
                <ChevronLeft size={16} /> Dashboard
              </button>
            </div>
          </div>
        )}
        {hasAccess && !monthLocked && stage === 'loading' && !dayNotFound && (
          <div className="page-loading"><div className="loading-pulse" /></div>
        )}
        {hasAccess && !monthLocked && otherTimerDay != null && (stage === 'equipment' || stage === 'preview' || stage === 'ready') && (
          <div style={{ padding: '12px 16px 0' }}>
            <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 14 }}>
              <span style={{ flex: 1 }}>You have a session running on Day {otherTimerDay}. Starting this one ends it.</span>
              <button className="engine-btn engine-btn-secondary engine-btn-sm" onClick={() => navigate(`/engine/training/${otherTimerDay}`)}>Resume it</button>
            </div>
          </div>
        )}
        {hasAccess && !monthLocked && stage === 'equipment' && renderEquipment()}
        {hasAccess && !monthLocked && stage === 'preview' && renderPreview()}
        {hasAccess && !monthLocked && stage === 'ready' && renderReady()}
        {hasAccess && !monthLocked && stage === 'countdown' && renderCountdown()}
        {hasAccess && !monthLocked && stage === 'active' && renderActive()}
        {hasAccess && !monthLocked && stage === 'finished' && renderFinished()}
        {hasAccess && !monthLocked && stage === 'logging' && renderLogging()}
        {hasAccess && !monthLocked && stage === 'complete' && renderComplete()}
      </div>
    </div>
  );
}

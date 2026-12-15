/**
 * Metcon Scoring Engine
 *
 * Calculates p50 (median) and p90 (excellent) benchmarks from structured
 * movement entries + work rates, then scores a user's result as a percentile.
 *
 * Ported from the mobile app's BTN scoring system.
 */

// ─── Types ────────────────────────────────────────────────────────────

export interface MovementWorkRate {
  canonical_name: string;
  display_name: string;
  work_rate: number | null;           // reps per minute at median pace
  weight_degradation_rate: number | null; // 0.7–1.0
  modality: string;                   // W, G, M
  /** Other spellings of the same movement ("Assault Bike" for "Air Bike"). */
  aliases?: string[] | null;
}

export interface MetconEntry {
  movement: string;
  reps?: number | null;
  /** Calorie-counted cardio (Cal Row, Cal Bike, Cal Ski). Mutually
   *  exclusive with reps / distance. Routes to upstream's typed
   *  `calories` work specifier in entryToWorkCalcMovement. */
  calories?: number | null;
  weight?: number | null;
  weight_unit?: string;
  distance?: number | null;
  distance_unit?: string | null;
}

/** One percentile anchor in the cohort distribution. Six of these — p10/p25/
 *  p50/p75/p90/p99 of the Open field — replace the earlier two-anchor (median,
 *  excellent) normalCDF estimate as the basis for percentile derivation. */
export interface CohortAnchor {
  p: number;        // 10, 25, 50, 75, 90, or 99
  watts: number;
  score: string;    // formatted MM:SS or "rounds+reps"
}

export interface BenchmarkResult {
  medianScore: string;
  excellentScore: string;
  /** Present only when compute-benchmarks edge fn produced them. Missing on
   *  the local PERFORMANCE_FACTORS fallback path — which means scoreMetcon
   *  intentionally returns no percentile there (no real cohort = no percentile;
   *  the earlier normalCDF-on-2-points trick was a model, not a measurement). */
  cohortAnchors?: CohortAnchor[];
  /** Set when the server did not score the workout and said why. 'gender':
   *  the member has no gender on file, and a score is never worked out
   *  against an assumed one (founder, 2026-12-15). */
  notScored?: 'gender';
}

export interface ScoringResult {
  percentile: number;          // 1–99
  performanceTier: string;     // Elite, Advanced, Good, Average, Below Average, Needs Improvement
  medianBenchmark: string;     // e.g. "6:30" or "8+15"
  excellentBenchmark: string;  // e.g. "4:15" or "11+3"
}

// ─── Constants ────────────────────────────────────────────────────────

const PERFORMANCE_FACTORS = {
  median: 1.00,
  excellent: 1.30,
};

const DEFAULT_WORK_RATE = 12.0; // fallback reps/min for unknown movements

// Barbell exercises that get weight degradation applied
const BARBELL_MOVEMENTS = new Set([
  'snatch', 'power_snatch', 'squat_snatch', 'hang_power_snatch', 'hang_squat_snatch',
  'clean', 'power_clean', 'squat_clean', 'hang_power_clean', 'hang_squat_clean',
  'clean_and_jerk', 'squat_clean_and_jerk',
  'deadlift', 'sumo_deadlift',
  'thruster', 'overhead_squat',
  'push_press', 'push_jerk', 'split_jerk', 'jerk',
  'shoulder_to_overhead', 'ground_to_overhead',
  'back_squat', 'front_squat',
  'press', 'strict_press', 'bench_press',
]);

// ─── Work rate lookup ─────────────────────────────────────────────────

/**
 * Look up work rate for a movement by matching display_name (case-insensitive).
 * Falls back to DEFAULT_WORK_RATE if no match found.
 */
export function findWorkRate(
  movementName: string,
  workRates: MovementWorkRate[]
): MovementWorkRate | null {
  const normalized = movementName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normalized) return null;

  for (const wr of workRates) {
    // Match on display_name (case-insensitive, stripped)
    const displayNorm = wr.display_name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (displayNorm === normalized) return wr;

    // Match on canonical_name (underscores → stripped)
    const canonNorm = wr.canonical_name.replace(/_/g, '');
    if (canonNorm === normalized) return wr;
  }

  // An alternate spelling. A workout written before the movement list was
  // cleaned up (2026-11-27) says "Assault Bike" or "Kipping Pull Up": those
  // are now spellings of "Air Bike" and "Pull Up", and must still find their
  // rate instead of falling back to the default.
  for (const wr of workRates) {
    for (const alias of wr.aliases ?? []) {
      if (typeof alias === 'string' && alias.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized) return wr;
    }
  }

  return null;
}

/**
 * Get adjusted work rate factoring in weight degradation and workout duration.
 */
function getAdjustedRate(
  entry: MetconEntry,
  workRates: MovementWorkRate[],
  estimatedDurationMin: number
): number {
  const match = findWorkRate(entry.movement, workRates);
  const baseRate = match?.work_rate ?? DEFAULT_WORK_RATE;

  // Weight degradation (barbell movements only)
  let weightMultiplier = 1.0;
  if (match && entry.weight && match.weight_degradation_rate != null) {
    const isBarbell = BARBELL_MOVEMENTS.has(match.canonical_name);
    if (isBarbell && entry.weight > 0) {
      // Simplified degradation: heavier weight = slower.
      // Without 1RM data, use weight / 165 as rough intensity proxy.
      // 165lb represents ~100% metcon intensity for a median athlete.
      const intensityProxy = Math.min(entry.weight / 165, 1.0);
      if (intensityProxy > 0.5) {
        weightMultiplier = 1.0 - ((intensityProxy - 0.5) * match.weight_degradation_rate);
      }
    }
  }

  // Time-domain pacing factor (longer workouts = slower pace)
  let repFactor = 1.0;
  if (estimatedDurationMin <= 5) repFactor = 1.0;
  else if (estimatedDurationMin <= 10) repFactor = 0.85;
  else if (estimatedDurationMin <= 15) repFactor = 0.75;
  else if (estimatedDurationMin <= 20) repFactor = 0.65;
  else repFactor = 0.55;

  return baseRate * weightMultiplier * repFactor;
}

/**
 * Convert a MetconEntry to "time in minutes" for one occurrence of that movement.
 * Handles both rep-based and distance-based movements.
 */
function entryTimeMinutes(
  entry: MetconEntry,
  workRates: MovementWorkRate[],
  estimatedDurationMin: number,
  paceFactor: number
): number {
  const match = findWorkRate(entry.movement, workRates);
  const adjustedRate = getAdjustedRate(entry, workRates, estimatedDurationMin) * paceFactor;

  if (adjustedRate <= 0) return 0;

  // Distance-based movement (e.g., 200m run, 500m row)
  if (entry.distance && entry.distance > 0) {
    const meterRate = match?.work_rate ?? 200; // default to run pace (m/min)
    // Apply time-domain pacing factor (longer workouts = slower pace)
    let repFactor = 1.0;
    if (estimatedDurationMin <= 5) repFactor = 1.0;
    else if (estimatedDurationMin <= 10) repFactor = 0.85;
    else if (estimatedDurationMin <= 15) repFactor = 0.75;
    else if (estimatedDurationMin <= 20) repFactor = 0.65;
    else repFactor = 0.55;
    const adjustedMeterRate = meterRate * paceFactor * repFactor;
    // Convert distance_unit to meters if needed
    let meters = entry.distance;
    if (entry.distance_unit === 'ft') meters = entry.distance * 0.3048;
    return meters / adjustedMeterRate;
  }

  // Rep-based movement
  const reps = entry.reps ?? 0;
  if (reps <= 0) return 0;
  return reps / adjustedRate;
}

// ─── Benchmark calculation ────────────────────────────────────────────

/**
 * Estimate the workout duration in minutes from entries at median pace.
 * Used to determine the pacing rep-factor.
 */
function estimateDuration(entries: MetconEntry[], workRates: MovementWorkRate[]): number {
  let totalMinutes = 0;
  for (const entry of entries) {
    const match = findWorkRate(entry.movement, workRates);
    const baseRate = match?.work_rate ?? DEFAULT_WORK_RATE;

    if (entry.distance && entry.distance > 0) {
      let meters = entry.distance;
      if (entry.distance_unit === 'ft') meters = entry.distance * 0.3048;
      totalMinutes += meters / (match?.work_rate ?? 267);
    } else {
      const reps = entry.reps ?? 0;
      if (reps > 0 && baseRate > 0) totalMinutes += reps / baseRate;
    }
  }
  return Math.max(totalMinutes, 1);
}

/**
 * Calculate AMRAP benchmarks: expected rounds+reps at median and excellent pace.
 */
function calculateAMRAPBenchmarks(
  entries: MetconEntry[],
  timeCap: number,
  workRates: MovementWorkRate[]
): BenchmarkResult {
  if (entries.length === 0) return { medianScore: '--', excellentScore: '--' };

  const estDur = timeCap;

  const calcRoundsReps = (paceFactor: number): string => {
    // Time per round
    let timePerRound = 0;
    for (const entry of entries) {
      timePerRound += entryTimeMinutes(entry, workRates, estDur, paceFactor);
    }
    if (timePerRound <= 0) return '0+0';

    const fullRounds = Math.floor(timeCap / timePerRound);
    const remaining = timeCap - fullRounds * timePerRound;

    // Partial reps in the next round
    let partialReps = 0;
    let timeLeft = remaining;
    for (const entry of entries) {
      const timeForEntry = entryTimeMinutes(entry, workRates, estDur, paceFactor);
      if (timeLeft >= timeForEntry) {
        partialReps += entry.reps ?? 0;
        timeLeft -= timeForEntry;
      } else {
        const rate = (entry.reps ?? 0) / (timeForEntry || 1);
        partialReps += Math.floor(rate * timeLeft);
        break;
      }
    }

    return `${fullRounds}+${partialReps}`;
  };

  return {
    medianScore: calcRoundsReps(PERFORMANCE_FACTORS.median),
    excellentScore: calcRoundsReps(PERFORMANCE_FACTORS.excellent),
  };
}

/**
 * Calculate For Time benchmarks: expected completion time at median and excellent pace.
 */
function calculateForTimeBenchmarks(
  entries: MetconEntry[],
  workRates: MovementWorkRate[],
  rounds: number = 1
): BenchmarkResult {
  if (entries.length === 0) return { medianScore: '--', excellentScore: '--' };

  const estDur = estimateDuration(entries, workRates) * rounds;

  const calcTime = (paceFactor: number): string => {
    let total = 0;
    for (const entry of entries) {
      total += entryTimeMinutes(entry, workRates, estDur, paceFactor);
    }
    return formatMinutesAsTime(total * rounds);
  };

  return {
    medianScore: calcTime(PERFORMANCE_FACTORS.median),
    excellentScore: calcTime(PERFORMANCE_FACTORS.excellent),
  };
}

/**
 * Local-only benchmark calculation using the hardcoded PERFORMANCE_FACTORS
 * multipliers and the work_rate table. The FALLBACK path — primary scoring
 * runs through `calculateBenchmarks` (async), which tries the cohort-derived
 * compute-benchmarks edge function first and only falls back to this local
 * math on network/upstream failures.
 *
 * Kept exported so synchronous initial renders can display a value while
 * the async cohort calculation is in flight.
 */
export function calculateBenchmarksLocal(
  entries: MetconEntry[],
  workoutType: string,
  blockText: string,
  workRates: MovementWorkRate[]
): BenchmarkResult {
  if (entries.length === 0) return { medianScore: '--', excellentScore: '--' };

  if (workoutType === 'amrap') {
    const timeCap = extractTimeCap(blockText);
    if (!timeCap) return { medianScore: '--', excellentScore: '--' };
    return calculateAMRAPBenchmarks(entries, timeCap, workRates);
  }

  if (workoutType === 'for_time') {
    const rounds = extractRoundCount(blockText);
    return calculateForTimeBenchmarks(entries, workRates, rounds);
  }

  // EMOM and other formats: no scoring for now
  return { medianScore: '--', excellentScore: '--' };
}

/**
 * Primary entry point — async. Tries the cohort-derived compute-benchmarks
 * edge function first; on any failure (network, upstream unavailable,
 * unknown movement, validation error), falls back to `calculateBenchmarksLocal`.
 *
 * @param entries  - Structured movement entries for the metcon
 * @param workoutType - 'amrap', 'for_time', or 'emom'
 * @param blockText - Raw block text (used to extract AMRAP time cap)
 * @param workRates - Movement work rate data — used only by the local fallback
 */
export async function calculateBenchmarks(
  entries: MetconEntry[],
  workoutType: string,
  blockText: string,
  workRates: MovementWorkRate[]
): Promise<BenchmarkResult> {
  // Lazy-import to avoid a circular dependency at module-init time.
  const { computeBenchmarksClient } = await import('./computeBenchmarksClient');
  const fromEdge = await computeBenchmarksClient(entries, workoutType, blockText);
  if (fromEdge !== null) return fromEdge;
  return calculateBenchmarksLocal(entries, workoutType, blockText, workRates);
}

// ─── Percentile calculation ───────────────────────────────────────────

/**
 * Piecewise-linear interpolation of the user's percentile within the cohort
 * distribution. Replaces the earlier normalCDF-on-2-anchors estimate.
 *
 * The anchors come from the Open stage's per-cell distribution
 * (p10/p25/p50/p75/p90/p99) so the result is interpretable as "your rank
 * within the Open field." Linear interpolation within each adjacent
 * percentile bracket; clamped to the extremes outside the [p10, p99] range.
 *
 * Returns null when fewer than 2 usable anchors are provided — the caller
 * treats that as "no percentile available" rather than substituting a
 * model-derived estimate.
 */
function interpolatePercentile(
  userScore: number,
  anchors: CohortAnchor[],
  workoutType: string
): number | null {
  const lowerIsBetter = workoutType === 'for_time';

  // Parse each anchor's formatted score to numeric. Drop unparseable / zero.
  const points = anchors
    .map(a => ({ p: a.p, score: parseScore(a.score, workoutType) }))
    .filter(pt => pt.score > 0);
  if (points.length < 2) return null;

  // Sort so index 0 = worst performer, last = best. For For-Time that means
  // score DESC (high time = slow = worse); for AMRAP, score ASC.
  points.sort((a, b) => lowerIsBetter ? b.score - a.score : a.score - b.score);

  const worst = points[0];
  const best = points[points.length - 1];

  // Outside the cohort range — clamp at the nearest anchor's percentile.
  const userBeatsBest = lowerIsBetter ? userScore <= best.score : userScore >= best.score;
  const userBelowWorst = lowerIsBetter ? userScore >= worst.score : userScore <= worst.score;
  if (userBeatsBest) return Math.max(1, Math.min(99, best.p));
  if (userBelowWorst) return Math.max(1, Math.min(99, worst.p));

  // Walk adjacent anchor pairs (worse→better). The bracket containing
  // userScore is the first pair where user is between them.
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];     // worse anchor
    const b = points[i + 1]; // better anchor
    const inBracket = lowerIsBetter
      ? (userScore <= a.score && userScore >= b.score)
      : (userScore >= a.score && userScore <= b.score);
    if (!inBracket) continue;
    if (a.score === b.score) return Math.round((a.p + b.p) / 2);
    const t = (userScore - a.score) / (b.score - a.score);
    const pct = a.p + t * (b.p - a.p);
    return Math.max(1, Math.min(99, Math.round(pct)));
  }

  return null;
}

/**
 * Determine performance tier from percentile.
 */
export function getPerformanceTier(percentile: number): string {
  if (percentile >= 90) return 'Elite';
  if (percentile >= 75) return 'Advanced';
  if (percentile >= 60) return 'Good';
  if (percentile >= 40) return 'Average';
  if (percentile >= 25) return 'Below Average';
  return 'Needs Improvement';
}

/**
 * Full scoring pipeline: user score string + benchmarks → percentile + tier.
 *
 * Real percentile only — requires the cohort anchor set from compute-benchmarks
 * (the Open p10/p25/p50/p75/p90/p99 distribution). On the local PERFORMANCE_FACTORS
 * fallback (no anchors), returns null — no fake percentile dressed up as real.
 */
export function scoreMetcon(
  userScoreStr: string,
  workoutType: string,
  benchmarks: BenchmarkResult
): { percentile: number; performanceTier: string } | null {
  if (!userScoreStr.trim()) return null;

  const userScore = parseScore(userScoreStr, workoutType);
  if (userScore === 0) return null;

  const anchors = benchmarks.cohortAnchors ?? [];
  if (anchors.length < 2) return null;

  const percentile = interpolatePercentile(userScore, anchors, workoutType);
  if (percentile === null) return null;

  return { percentile, performanceTier: getPerformanceTier(percentile) };
}

// ─── Score parsing helpers ────────────────────────────────────────────

/**
 * Parse a score string to a numeric value for comparison.
 * - For Time: "6:45" → 405 (seconds)
 * - AMRAP: "8+15" → 8015 (rounds × 1000 + reps)
 *
 * For-time scores require MM:SS or HH:MM:SS — a bare number returns 0
 * (which scoreMetcon treats as "no valid score") to prevent capped athletes
 * who entered just their reps from being ranked as elite finishers.
 */
export function parseScore(score: string, workoutType: string): number {
  const cleaned = score.trim();

  // AMRAP: "8+15" or "8 rounds + 15"
  if (workoutType === 'amrap') {
    const match = cleaned.match(/(\d+)\s*\+\s*(\d+)/);
    if (match) return parseInt(match[1]) * 1000 + parseInt(match[2]);
    // Bare number = total reps
    const n = parseFloat(cleaned);
    return isNaN(n) ? 0 : n;
  }

  // Time format: "6:45" or "1:23:45"
  if (cleaned.includes(':')) {
    const parts = cleaned.split(':').map(p => parseInt(p));
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }

  // For-time scores must be a time. Bare numbers are not a valid finish time.
  if (workoutType === 'for_time') return 0;

  return parseFloat(cleaned) || 0;
}

/**
 * Format minutes as MM:SS string.
 */
function formatMinutesAsTime(totalMinutes: number): string {
  const minutes = Math.floor(totalMinutes);
  const seconds = Math.round((totalMinutes - minutes) * 60);
  // Handle case where rounding gives 60 seconds
  if (seconds >= 60) return `${minutes + 1}:00`;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Extract AMRAP time cap from block text (e.g., "AMRAP 12" → 12).
 */
function extractTimeCap(text: string): number | null {
  const match = text.match(/AMRAP\s+(\d+)/i);
  if (match) return parseInt(match[1]);
  // Also try "As Many Rounds As Possible in N minutes"
  const match2 = text.match(/(\d+)\s*min/i);
  if (match2) return parseInt(match2[1]);
  return null;
}

/**
 * Extract round count from For Time block text.
 * e.g. "2 Rounds For Time", "3 RFT", "4 rounds of:", "5 rounds:"
 * Returns 1 if no round count found.
 */
function extractRoundCount(text: string): number {
  const match = text.match(/(\d+)\s+(?:RFT|rounds?\s+for\s+time|rounds?\s+of\b|rounds?\s*[:\n])/i);
  if (match) return parseInt(match[1]);
  return 1;
}

/**
 * Derive time_domain from benchmark data and block text.
 * - AMRAP/EMOM: use the explicit time cap
 * - For Time: parse the median benchmark time string
 * Boundaries: <8 min = short, 8-15 min = medium, >15 min = long
 */
export function deriveTimeDomain(
  workoutType: string,
  blockText: string,
  medianBenchmark: string | null
): 'short' | 'medium' | 'long' | null {
  let minutes: number | null = null;

  if (workoutType === 'amrap' || workoutType === 'emom') {
    // Use the explicit time cap
    const cap = extractTimeCap(blockText);
    if (cap) minutes = cap;
  } else if (workoutType === 'for_time' && medianBenchmark && medianBenchmark !== '--') {
    // Parse "MM:SS" median benchmark to minutes
    const seconds = parseScore(medianBenchmark, 'for_time');
    if (seconds > 0) minutes = seconds / 60;
  }

  if (minutes === null) return null;
  if (minutes < 8) return 'short';
  if (minutes <= 15) return 'medium';
  return 'long';
}

/**
 * metcon-score.ts — a logged metcon result against the benchmark written with
 * its block (stage 4b-1). Pure.
 *
 * The day page used to work this out in the browser and send the percentile
 * to be saved. The page now sends only what the member typed; the save
 * (save-workout-block) scores it here, from the WRITTEN block: its stored
 * format says which kind of result it has, and its stored benchmark carries
 * the field the result is placed in.
 *
 * Nothing is estimated. A format with no single comparable result (intervals,
 * EMOM, or no stored format) is not scored. A block with no benchmark, or a
 * benchmark with fewer than two usable anchors, is not scored. A capped
 * result has no finish time and is not scored.
 */

/** One point of the field a result is placed in. */
export interface CohortAnchor {
  /** 10, 25, 50, 75, 90 or 99. */
  p: number;
  watts?: number;
  /** "MM:SS" or "rounds+reps". */
  score: string;
}

/** The benchmark as it is stored on a written block (program_blocks_v2.expected_benchmark). */
export interface StoredBenchmark {
  median_score?: string | null;
  excellent_score?: string | null;
  cohort_anchors?: CohortAnchor[] | null;
}

export type ScoreKind = "for_time" | "amrap";

/** Which kind of result a stored format has; null when it has none that can
 *  be compared (the same reading the day page's logger uses to pick its
 *  fields: src/lib/metconLogKind.ts). */
export function scoreKindOf(format: string | null | undefined): ScoreKind | null {
  if (format === "for_time" || format === "rft") return "for_time";
  if (format === "amrap") return "amrap";
  return null;
}

/** A result as a number that can be compared: a time in seconds, or rounds
 *  and reps as rounds x 1000 + reps. 0 when it cannot be read. A time must be
 *  written as a time: a bare number is not a finish time. */
export function parseScore(score: string, kind: string): number {
  const cleaned = score.trim();
  if (kind === "amrap") {
    const match = cleaned.match(/(\d+)\s*\+\s*(\d+)/);
    if (match) return parseInt(match[1]) * 1000 + parseInt(match[2]);
    const n = parseFloat(cleaned);
    return isNaN(n) ? 0 : n;
  }
  if (cleaned.includes(":")) {
    const parts = cleaned.split(":").map((p) => parseInt(p));
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }
  if (kind === "for_time") return 0;
  return parseFloat(cleaned) || 0;
}

/** Where a result sits between the anchors, 1 to 99; null with fewer than two
 *  usable anchors. Outside the anchors it takes the nearest anchor's place. */
export function interpolatePercentile(userScore: number, anchors: readonly CohortAnchor[], kind: string): number | null {
  const lowerIsBetter = kind === "for_time";
  const points = anchors
    .map((a) => ({ p: a.p, score: parseScore(a.score, kind) }))
    .filter((pt) => pt.score > 0);
  if (points.length < 2) return null;
  // Worst first, best last.
  points.sort((a, b) => lowerIsBetter ? b.score - a.score : a.score - b.score);
  const worst = points[0];
  const best = points[points.length - 1];
  const beatsBest = lowerIsBetter ? userScore <= best.score : userScore >= best.score;
  const belowWorst = lowerIsBetter ? userScore >= worst.score : userScore <= worst.score;
  if (beatsBest) return Math.max(1, Math.min(99, best.p));
  if (belowWorst) return Math.max(1, Math.min(99, worst.p));
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const inBracket = lowerIsBetter
      ? (userScore <= a.score && userScore >= b.score)
      : (userScore >= a.score && userScore <= b.score);
    if (!inBracket) continue;
    if (a.score === b.score) return Math.round((a.p + b.p) / 2);
    const t = (userScore - a.score) / (b.score - a.score);
    return Math.max(1, Math.min(99, Math.round(a.p + t * (b.p - a.p))));
  }
  return null;
}

/** The name of the band a percentile falls in. */
export function performanceTier(percentile: number): string {
  if (percentile >= 90) return "Elite";
  if (percentile >= 75) return "Advanced";
  if (percentile >= 60) return "Good";
  if (percentile >= 40) return "Average";
  if (percentile >= 25) return "Below Average";
  return "Needs Improvement";
}

export interface MetconScore {
  percentile: number | null;
  performance_tier: string | null;
  /** The written block's benchmarks, saved beside the result. */
  median_benchmark: string | null;
  excellent_benchmark: string | null;
}

/** A logged result scored against its written block. */
export function scoreLoggedMetcon(input: {
  /** What the member typed, as it is saved. */
  result: string | null | undefined;
  capped: boolean;
  /** The written block's stored format (scheme_format.format). */
  format: string | null | undefined;
  /** The written block's stored benchmark. */
  benchmark: StoredBenchmark | null | undefined;
}): MetconScore {
  const b = input.benchmark && input.benchmark.median_score ? input.benchmark : null;
  const benchmarks = {
    median_benchmark: b && b.median_score !== "--" ? (b.median_score ?? null) : null,
    excellent_benchmark: b && b.excellent_score && b.excellent_score !== "--" ? b.excellent_score : null,
  };
  const none: MetconScore = { percentile: null, performance_tier: null, ...benchmarks };
  const kind = scoreKindOf(input.format);
  const result = (input.result ?? "").trim();
  if (input.capped || !result || !b || !kind) return none;
  const anchors = b.cohort_anchors ?? [];
  if (anchors.length < 2) return none;
  const value = parseScore(result, kind);
  if (value === 0) return none;
  const percentile = interpolatePercentile(value, anchors, kind);
  if (percentile === null) return none;
  return { percentile, performance_tier: performanceTier(percentile), ...benchmarks };
}

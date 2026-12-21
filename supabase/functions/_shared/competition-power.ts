/**
 * Power on a member's competition screens, worked out here and only shown by
 * the pages (stage 6d-4): the Power tab, the workout detail and the share card.
 *
 * Where each figure comes from:
 *  - A competed result arrives from the competition service at a standard body
 *    mass (84 kg men, 64 kg women) with the part of its work that comes from
 *    moving body mass. With the member's bodyweight on file the work is
 *    rescaled to it; the time worked does not change, so this is exact.
 *    Without a bodyweight the service's own figure is shown and labelled as at
 *    standard body mass (owner, 2026-12-18, D74). Nothing is estimated.
 *  - A logged result carries the power stored when it was logged.
 *  - "Top 1% in your age division" is shown for timed workouts only: the work
 *    is the same, only the time differs, so the figure is exact. It is not
 *    shown for rep workouts (D77).
 *  - Athletes beaten is the worldwide field size minus the rank (D73).
 *  - The time length is the label the service sends, unchanged (D78).
 */
import type { Tier4AllResultsEntry, Tier4PowerProfile } from "./fetch-tier4-bundle.ts";

export const STANDARD_MASS_KG: Record<number, number> = { 1: 84, 2: 64 };
/** The share card says "Top X% worldwide" only from this worldwide percentile (D75). */
export const SHARE_TOP_FROM_PERCENTILE = 75;

const LEVEL_ORDER = ["open", "quarterfinals", "semifinals", "regional", "games"];
export const TIME_LENGTHS = ["short", "medium", "long"] as const;

export interface LoggedPowerRow {
  competition_workout_id: string;
  worldwide_percentile: number | null;
  worldwide_rank: number | null;
  field_size: number | null;
  avg_power_watts: number | null;
  avg_w_per_kg: number | null;
  performed_at: string | null;
}

export interface CatalogPowerWorkout {
  competition_workout_id: string;
  season: number;
  stage: string;
  ordinal: number | null;
  workout_name: string;
  time_domain: { bucket: string | null } | null;
}

export type PowerBasis = "your_bodyweight" | "standard_body_mass" | "as_logged";

export interface PowerFigure {
  /** Whole watts. */
  watts: number;
  /** One decimal. */
  w_per_kg: number | null;
  basis: PowerBasis;
  /** The words every screen uses for the basis. */
  basis_words: string;
  /** The two figures as written on the share card: "1,234" and "3.0". */
  watts_text: string;
  w_per_kg_text: string | null;
}

/** A power figure with the text the share card writes. */
function written(p: Omit<PowerFigure, "watts_text" | "w_per_kg_text">): PowerFigure {
  return { ...p, watts_text: p.watts.toLocaleString("en-US"), w_per_kg_text: p.w_per_kg == null ? null : p.w_per_kg.toFixed(1) };
}

/** What the screens show about one result. */
export interface ResultRead {
  power: PowerFigure | null;
  /** W/kg of the top 1% of the member's age division, one decimal. Timed workouts only. */
  top1_age_division_w_per_kg: number | null;
  at_or_above_top1: boolean;
  /** Worldwide field size minus rank. */
  athletes_beaten: number | null;
  /** "Top X% worldwide" on the share card; null under the 75th percentile. */
  share_top_percent: number | null;
}

export interface PowerRow {
  /** `competed:<workout id>` or `logged:<workout id>`; the key into `results`. */
  key: string;
  competition_workout_id: string;
  year: number;
  stage: string;
  workout_name: string;
  logged: boolean;
  /** The service's time-length label, as sent. */
  time_length: string | null;
}

export interface PowerView {
  workouts: number;
  /** Two decimals; null with no workouts. */
  average_w_per_kg: number | null;
  /** The highest W/kg among them, two decimals; null with no workouts. */
  peak_w_per_kg: number | null;
  /** Row keys, highest W/kg first. */
  ranked: string[];
  /** Row keys in competition order: year, level, workout. */
  oldest_first: string[];
}

export interface PowerAnswer {
  /** Workouts the member has a result for. */
  total_workouts: number;
  /** Of those, workouts with a power figure. */
  with_power: number;
  bodyweight_on_file: boolean;
  rows: Record<string, PowerRow>;
  results: Record<string, ResultRead>;
  views: Record<"any" | "short" | "medium" | "long", PowerView>;
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

function beaten(fieldSize: unknown, rank: unknown): number | null {
  const n = finite(fieldSize), r = finite(rank);
  if (n == null || r == null || n <= 0 || r < 1 || r > n) return null;
  return n - r;
}

function shareTop(worldwide: unknown): number | null {
  const p = finite(worldwide);
  if (p == null || p < SHARE_TOP_FROM_PERCENTILE) return null;
  return Math.max(1, Math.round(100 - p));
}

interface Worked { read: ResultRead; wPerKg: number | null }

function competedRead(e: Tier4AllResultsEntry, memberKg: number | null): Worked {
  const r = e.result;
  const watts = finite(r.avg_power_watts);
  const standard = STANDARD_MASS_KG[e.division] ?? null;
  let power: PowerFigure | null = null;
  let wPerKg: number | null = null;
  if (watts != null) {
    const joules = finite(r.joules), body = finite(r.joules_bodyweight_component);
    if (memberKg != null && standard != null && joules != null && joules > 0 && watts > 0 && body != null) {
      const seconds = joules / watts;
      const own = (joules + body * (memberKg / standard - 1)) / seconds;
      wPerKg = own / memberKg;
      power = written({ watts: Math.round(own), w_per_kg: round(wPerKg, 1), basis: "your_bodyweight", basis_words: "at your bodyweight" });
    } else {
      wPerKg = finite(r.avg_w_per_kg);
      power = written({
        watts: Math.round(watts),
        w_per_kg: wPerKg == null ? null : round(wPerKg, 1),
        basis: "standard_body_mass",
        basis_words: standard == null ? "at standard body mass" : `at standard body mass (${standard} kg)`,
      });
    }
  }
  // Top 1% of the age division, timed workouts only: same work, less time.
  let top1: number | null = null;
  const p99 = finite(r.cohort_p99_threshold), score = finite(r.raw_score);
  if (
    wPerKg != null && r.scoring_unit === "time" && (r.cohort_p99_threshold_unit ?? "time") === "time" &&
    p99 != null && p99 > 0 && score != null && score > 0
  ) top1 = wPerKg * (score / p99);
  return {
    wPerKg,
    read: {
      power,
      top1_age_division_w_per_kg: top1 == null ? null : round(top1, 1),
      at_or_above_top1: top1 != null && wPerKg != null && wPerKg >= top1,
      athletes_beaten: beaten(r.worldwide_n, r.workout_rank),
      share_top_percent: shareTop(r.worldwide_percentile),
    },
  };
}

function loggedRead(row: LoggedPowerRow): Worked {
  const watts = finite(row.avg_power_watts), wPerKg = finite(row.avg_w_per_kg);
  return {
    wPerKg: watts == null ? null : wPerKg,
    read: {
      power: watts == null ? null : written({
        watts: Math.round(watts),
        w_per_kg: wPerKg == null ? null : round(wPerKg, 1),
        basis: "as_logged",
        basis_words: "as logged",
      }),
      top1_age_division_w_per_kg: null,
      at_or_above_top1: false,
      athletes_beaten: beaten(row.field_size, row.worldwide_rank),
      share_top_percent: shareTop(row.worldwide_percentile),
    },
  };
}

export function powerAnswer(
  competed: Tier4AllResultsEntry[],
  logged: LoggedPowerRow[],
  catalog: CatalogPowerWorkout[],
  memberKg: number | null,
): PowerAnswer {
  const results: Record<string, ResultRead> = {};
  const rows: Record<string, PowerRow> = {};
  // One row per workout: the official result when there is one, otherwise the
  // most recent logged result. Every result still gets its own read.
  const rowOf = new Map<string, { key: string; wPerKg: number | null; ordinal: number | null }>();

  for (const e of competed) {
    const key = `competed:${e.competition_workout_id}`;
    if (results[key]) continue;
    const worked = competedRead(e, memberKg);
    results[key] = worked.read;
    rows[key] = {
      key, competition_workout_id: e.competition_workout_id, year: e.year, stage: e.stage,
      workout_name: e.workout_name, logged: false, time_length: e.workout?.time_domain?.bucket ?? null,
    };
    rowOf.set(e.competition_workout_id, { key, wPerKg: worked.wPerKg, ordinal: e.ordinal ?? null });
  }
  const catalogById = new Map(catalog.map((w) => [w.competition_workout_id, w]));
  const newestFirst = [...logged].sort((a, b) => (b.performed_at ?? "").localeCompare(a.performed_at ?? ""));
  for (const row of newestFirst) {
    const key = `logged:${row.competition_workout_id}`;
    if (results[key]) continue;
    const w = catalogById.get(row.competition_workout_id);
    if (!w) continue;
    const worked = loggedRead(row);
    results[key] = worked.read;
    rows[key] = {
      key, competition_workout_id: row.competition_workout_id, year: w.season, stage: w.stage,
      workout_name: w.workout_name, logged: true, time_length: w.time_domain?.bucket ?? null,
    };
    if (!rowOf.has(row.competition_workout_id)) {
      rowOf.set(row.competition_workout_id, { key, wPerKg: worked.wPerKg, ordinal: w.ordinal ?? null });
    }
  }

  const powered = [...rowOf.values()].filter((r): r is { key: string; wPerKg: number; ordinal: number | null } => r.wPerKg != null);
  const level = (stage: string) => { const i = LEVEL_ORDER.indexOf(stage); return i < 0 ? 99 : i; };
  const view = (length: string | null): PowerView => {
    const inView = powered.filter((r) => length == null || rows[r.key].time_length === length);
    const ranked = [...inView].sort((a, b) => b.wPerKg - a.wPerKg || a.key.localeCompare(b.key));
    const oldest = [...inView].sort((a, b) =>
      rows[a.key].year - rows[b.key].year ||
      level(rows[a.key].stage) - level(rows[b.key].stage) ||
      (a.ordinal ?? 99) - (b.ordinal ?? 99) ||
      rows[a.key].workout_name.localeCompare(rows[b.key].workout_name));
    return {
      workouts: inView.length,
      average_w_per_kg: inView.length ? round(inView.reduce((s, r) => s + r.wPerKg, 0) / inView.length, 2) : null,
      peak_w_per_kg: inView.length ? round(Math.max(...inView.map((r) => r.wPerKg)), 2) : null,
      ranked: ranked.map((r) => r.key),
      oldest_first: oldest.map((r) => r.key),
    };
  };

  return {
    total_workouts: rowOf.size,
    with_power: powered.length,
    bodyweight_on_file: memberKg != null,
    rows,
    results,
    views: { any: view(null), short: view("short"), medium: view("medium"), long: view("long") },
  };
}

// ── The same figures, for every reader that is not a screen ─────────────────

/** Competition power as the Coach and the program writers read it: the
 *  figures the Power screen shows, worked out by powerAnswer above, and the
 *  service's own ranks (which are not wattages). Owner, 2026-12-20: a reader
 *  is never given a different wattage from the one the member sees. */
export interface PowerForReaders {
  /** Workouts with a power figure. */
  workouts_with_power: number;
  /** How many of those figures are on each basis, in the screen's words. */
  basis: Array<{ basis_words: string; workouts: number }>;
  /** Average and peak watts per kg, for all workouts and by time length. */
  by_time_length: Record<"any" | "short" | "medium" | "long", { workouts: number; average_w_per_kg: number | null; peak_w_per_kg: number | null }>;
  /** The workout with the highest watts per kg; null with none. */
  peak_result: { workout_name: string; year: number; stage: string; logged_by_the_athlete: boolean; watts: number; w_per_kg: number | null; basis_words: string } | null;
  /** The competition service's ranks of the athlete's power among their own
   *  gender and division, and the direction of its trend. Null when the
   *  service sent no power profile. */
  service_ranks: {
    overall_cohort_percentile: number | null;
    by_time_domain: Record<string, { n_results: number; cohort_percentile: number | null }>;
    by_modality: Record<string, { n_results: number; cohort_percentile: number | null }>;
    trend: { direction: string; from_year: number; to_year: number; confidence: string } | null;
  } | null;
}

export function powerForReaders(answer: PowerAnswer, service: Tier4PowerProfile | null): PowerForReaders {
  const keys = answer.views.any.ranked;
  const counts = new Map<string, number>();
  for (const k of keys) {
    const words = answer.results[k]?.power?.basis_words;
    if (words) counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  const slim = (v: PowerView) => ({ workouts: v.workouts, average_w_per_kg: v.average_w_per_kg, peak_w_per_kg: v.peak_w_per_kg });
  const top = keys[0];
  const topPower = top ? answer.results[top]?.power ?? null : null;
  const ranks = (cells: Record<string, { n_results: number; cohort_percentile: number | null }> | undefined) =>
    Object.fromEntries(Object.entries(cells ?? {}).map(([k, c]) => [k, { n_results: c.n_results, cohort_percentile: c.cohort_percentile }]));
  return {
    workouts_with_power: answer.with_power,
    basis: [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([basis_words, workouts]) => ({ basis_words, workouts })),
    by_time_length: { any: slim(answer.views.any), short: slim(answer.views.short), medium: slim(answer.views.medium), long: slim(answer.views.long) },
    peak_result: top && topPower
      ? {
        workout_name: answer.rows[top].workout_name, year: answer.rows[top].year, stage: answer.rows[top].stage,
        logged_by_the_athlete: answer.rows[top].logged, watts: topPower.watts, w_per_kg: topPower.w_per_kg, basis_words: topPower.basis_words,
      }
      : null,
    service_ranks: service
      ? {
        overall_cohort_percentile: service.overall?.cohort_percentile ?? null,
        by_time_domain: ranks(service.by_time_domain),
        by_modality: ranks(service.by_modality),
        trend: service.watts_trend
          ? { direction: service.watts_trend.direction, from_year: service.watts_trend.from_year, to_year: service.watts_trend.to_year, confidence: service.watts_trend.confidence }
          : null,
      }
      : null,
  };
}

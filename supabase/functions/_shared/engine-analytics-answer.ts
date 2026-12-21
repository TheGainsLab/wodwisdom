/**
 * engine-analytics-answer — the Engine analytics page, finished (stage 3c,
 * 2026-12-16). Every figure the page shows is worked out here, on the server,
 * from the member's sessions and time trials with the formulas in
 * engine-analytics.ts. The page draws what it is given: it picks a machine,
 * a day type or a metric out of this answer and adds nothing up.
 *
 * Pure: rows in, answer out. No I/O.
 */
import {
  type AnalyticsSession,
  type AnalyticsTrial,
  availableWorkRestRatios,
  calculatePace,
  comparisons,
  energySystemPaces,
  heartRate,
  inUnit,
  machineUnit,
  overview,
  personalRecords,
  workRest,
} from "./engine-analytics.ts";

export type AnswerSession = AnalyticsSession & { id?: string | null; program_day_number?: number | null };
export type AnswerTrial = AnalyticsTrial & { id?: string | null; is_current?: boolean | null };

/** A number as the page shows it: 3 decimals under 1, 2 under 10, else 1. */
export function compact(value: number | null | undefined): string {
  if (value == null || !isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 1) return value.toFixed(3);
  if (abs < 10) return value.toFixed(2);
  return value.toFixed(1);
}

/** How an average performance reads against target. */
export type Tone = "above" | "on" | "below" | "well_below";
export function toneOf(ratio: number): Tone {
  if (ratio >= 1.05) return "above";
  if (ratio >= 0.95) return "on";
  if (ratio >= 0.85) return "below";
  return "well_below";
}

/** One bar of a chart: its figure, and the figure as shown. */
export interface Bar { value: number; text: string }
export interface DatedBar extends Bar { date: string }
export interface TypedBar extends Bar { day_type: string }
export interface CountRow { key: string; count: number; bar: number }

export interface MachineAnswer {
  /** Day types the member has trained on this machine. */
  day_types: string[];
  energy: {
    aerobic: { text: string; bar: number } | null;
    glycolytic: { text: string; bar: number } | null;
    /** The time trial's own bar on the same scale. */
    baseline_bar: number;
    systems: string | null;
    peak: string | null;
    average: string | null;
    units: string | null;
  };
  /** Per day type, newest first. */
  history: Record<string, { count_text: string; output: DatedBar[]; pace: DatedBar[]; output_unit: string; pace_unit: string }>;
  targets: Record<string, { id: string; date: string; day: number | null; line: string; target: string; actual: string; target_bar: number; actual_bar: number }[]>;
  comparisons: { day_type: string; count: number; avg_output: Bar; avg_pace: Bar; units: string }[];
  records: { rows: (TypedBar & { date: string })[]; unit: string };
  trials: { title: string; rows: DatedBar[]; unit: string; baselines: { id: string; output: number; unit_line: string; pace: string | null }[] };
  /** Per metric id, largest first; a day type with nothing for the metric is left out. */
  heart_rate: Record<string, TypedBar[]>;
  work_rest: { ratios: string[]; stats: { ratio: string; count: number; avg_pace: Bar; units: string }[] };
}

export interface AnalyticsAnswer {
  tiles: { sessions: number; workouts: number; time_trials: number; avg_performance: string; avg_performance_tone: Tone | null; avg_rpe: string };
  by_modality: CountRow[];
  by_day_type: CountRow[];
  /** Machines with a workout / a time trial / a heart rate / a work:rest ratio. */
  modalities: string[];
  trial_modalities: string[];
  heart_rate_modalities: string[];
  work_rest_modalities: string[];
  /** Heart rate with no machine chosen. */
  heart_rate_all: Record<string, TypedBar[]>;
  machines: Record<string, MachineAnswer>;
}

export const HEART_RATE_METRICS = ["sessions", "avg_hr", "avg_peak_hr", "max_peak_hr", "efficiency", "training_load"] as const;

const sorted = (set: Set<string>) => Array.from(set).sort();
const newestFirst = <T extends { date: string }>(rows: T[]) => [...rows].sort((a, b) => b.date.localeCompare(a.date));
const bar = (value: number): Bar => ({ value, text: compact(value) });

function counts(rows: AnswerSession[], key: (s: AnswerSession) => string | null | undefined): CountRow[] {
  const m = new Map<string, number>();
  for (const s of rows) { const k = key(s) ?? "unknown"; m.set(k, (m.get(k) ?? 0) + 1); }
  return Array.from(m.keys()).sort().map((k) => {
    const count = m.get(k) ?? 0;
    return { key: k, count, bar: rows.length <= 0 ? 0 : Math.min((count / rows.length) * 100, 100) };
  });
}

function heartRateBars(reg: AnswerSession[], trials: AnswerTrial[], modality: string | null): Record<string, TypedBar[]> {
  const stats = heartRate(reg, trials, modality);
  const out: Record<string, TypedBar[]> = {};
  for (const metric of HEART_RATE_METRICS) {
    out[metric] = stats
      .map((h) => ({ day_type: h.day_type, ...bar((h[metric] ?? 0) || 0) }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);
  }
  return out;
}

function machineAnswer(reg: AnswerSession[], trials: AnswerTrial[], modality: string): MachineAnswer {
  const unit = machineUnit(reg, trials, modality);
  const onMachine = inUnit(reg, unit).filter((s) => s.modality === modality);
  const dayTypes = new Set<string>();
  for (const s of reg) if (s.day_type && s.modality === modality) dayTypes.add(s.day_type);

  const e = energySystemPaces(reg, trials, modality);
  const maxRatio = Math.max(e.glycolytic ?? 0, e.aerobic ?? 0, 1);
  const height = (v: number) => Math.max((v / maxRatio) * 100, 3);
  const ratio = (v: number | null) => (v === null ? null : { text: v.toFixed(2), bar: height(v) });

  const history: MachineAnswer["history"] = {};
  const targets: MachineAnswer["targets"] = {};
  for (const dt of sorted(dayTypes)) {
    const rows = newestFirst(onMachine.filter((s) => s.day_type === dt));
    history[dt] = {
      count_text: `${rows.length} session${rows.length !== 1 ? "s" : ""}`,
      output: rows.map((s) => ({ date: s.date, ...bar(s.total_output ?? 0) })),
      pace: rows.map((s) => ({ date: s.date, ...bar(calculatePace(s) ?? 0) })),
      output_unit: ` ${rows[0]?.units ?? ""}`,
      pace_unit: ` ${rows[0]?.units ?? ""}/min`,
    };
    targets[dt] = rows.filter((s) => s.target_pace && s.actual_pace).map((s, i) => {
      const target = s.target_pace ?? 0;
      const actual = s.actual_pace ?? 0;
      const maxPace = Math.max(target, actual, 1);
      return {
        id: s.id ?? String(i),
        date: s.date,
        day: s.sequence_position ?? s.program_day_number ?? null,
        line: `Pace${s.units ? ` in ${s.units}/min` : ""}${target > 0 ? ` · ${Math.round((actual / target) * 100)}% of target` : ""}`,
        target: compact(target),
        actual: compact(actual),
        target_bar: (target / maxPace) * 100,
        actual_bar: (actual / maxPace) * 100,
      };
    });
  }

  const records = personalRecords(reg, modality);
  const trialRows = newestFirst(inUnit(trials, unit).filter((t) => t.modality === modality && (t.total_output ?? 0) > 0));

  return {
    day_types: sorted(dayTypes),
    energy: {
      aerobic: ratio(e.aerobic),
      glycolytic: ratio(e.glycolytic),
      baseline_bar: height(1),
      systems: e.systems === null ? null : e.systems.toFixed(2),
      peak: e.peak === null ? null : compact(e.peak),
      average: e.peak === null ? null : compact(e.average),
      units: e.units,
    },
    history,
    targets,
    comparisons: comparisons(reg, modality).map((c) => ({ day_type: c.day_type, count: c.count, avg_output: bar(c.avg_output), avg_pace: bar(c.avg_pace), units: c.units })),
    records: {
      rows: records.map((r) => ({ day_type: r.day_type, date: r.date, ...bar(r.pace) })),
      unit: ` ${records[0]?.units ?? ""}/min`,
    },
    trials: {
      title: `Output Over Time (${trialRows.length} trial${trialRows.length !== 1 ? "s" : ""})`,
      rows: trialRows.map((t) => ({ date: t.date, ...bar(t.total_output ?? 0) })),
      unit: ` ${trialRows[0]?.units ?? ""}`,
      baselines: trials.filter((t) => t.is_current === true && t.modality === modality).map((t, i) => ({
        id: t.id ?? String(i),
        output: t.total_output ?? 0,
        unit_line: t.units ? `${t.units} in 10 min` : "10 min",
        pace: t.calculated_rpm != null ? `${compact(t.calculated_rpm)}${t.units ? ` ${t.units}/min` : " per min"}` : null,
      })),
    },
    heart_rate: heartRateBars(reg, trials, modality),
    work_rest: {
      ratios: availableWorkRestRatios(reg, modality),
      stats: workRest(reg, modality).map((w) => ({ ratio: w.ratio, count: w.count, avg_pace: bar(w.avg_pace), units: w.units })),
    },
  };
}

/** The whole analytics page for one member. `sessions`: every completed
 *  session, newest first. `trials`: every time trial, newest first. */
export function analyticsAnswer(sessions: AnswerSession[], trials: AnswerTrial[]): AnalyticsAnswer {
  const reg = sessions.filter((s) => s.day_type !== "time_trial");
  const ov = overview(sessions, trials);
  const avgRatio = ov.avg_performance ?? 0;
  const avgRpe = ov.avg_rpe ?? 0;

  const modalities = new Set<string>(), trialModalities = new Set<string>(), hrModalities = new Set<string>(), wrModalities = new Set<string>();
  for (const s of reg) {
    if (!s.modality) continue;
    modalities.add(s.modality);
    if (s.average_heart_rate || s.peak_heart_rate) hrModalities.add(s.modality);
    if (s.workout_data?.avg_work_rest_ratio) wrModalities.add(s.modality);
  }
  for (const t of trials) if (t.modality) trialModalities.add(t.modality);

  const machines: Record<string, MachineAnswer> = {};
  for (const m of new Set([...modalities, ...trialModalities])) machines[m] = machineAnswer(reg, trials, m);

  return {
    tiles: {
      sessions: sessions.length,
      workouts: reg.length,
      time_trials: trials.length,
      avg_performance: avgRatio > 0 ? `${(avgRatio * 100).toFixed(0)}%` : "—",
      avg_performance_tone: avgRatio > 0 ? toneOf(avgRatio) : null,
      avg_rpe: avgRpe > 0 ? avgRpe.toFixed(1) : "—",
    },
    by_modality: counts(reg, (s) => s.modality),
    by_day_type: counts(reg, (s) => s.day_type),
    modalities: sorted(modalities),
    trial_modalities: sorted(trialModalities),
    heart_rate_modalities: sorted(hrModalities),
    work_rest_modalities: sorted(wrModalities),
    heart_rate_all: heartRateBars(reg, trials, null),
    machines,
  };
}

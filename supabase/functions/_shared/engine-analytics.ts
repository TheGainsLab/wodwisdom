/**
 * engine-analytics — ONE calculation of the Engine analytics (founder ruling
 * 2026-11-11: "the sequencer should see everything analytics sees, and it
 * should be one calculation"). Pure functions over session + time-trial rows,
 * no I/O, no imports. Run on the server only, by engine-analytics-answer.ts
 * for the engine-analytics function, whose answer the Analytics page draws
 * (stage 3c, 2026-12-16). No AI is given these: an AI reads the member's Engine in
 * THEIR ENGINE of the member's text (engine-section.ts), 2026-12-09.
 *
 * Deliberately NOT here (founder rulings): per-interval scores, and any
 * comparison to other athletes — every number is the athlete vs themselves.
 */

export interface AnalyticsSession {
  date: string;
  day_type: string | null;
  modality: string | null;
  units: string | null;
  actual_pace: number | null;
  target_pace?: number | null;
  total_output: number | null;
  performance_ratio: number | null;
  perceived_exertion?: number | null;
  average_heart_rate?: number | null;
  peak_heart_rate?: number | null;
  workout_data?: Record<string, unknown> | null;
  /** The member's own day number in the program the session was done on. */
  sequence_position?: number | null;
  program_version?: string | null;
}

export interface AnalyticsTrial {
  modality: string;
  units: string | null;
  date: string;
  calculated_rpm: number | null;
  total_output?: number | null;
}

// ─── Row helpers (moved from the page) ──────────────────────────────────────

/** A session's total work time in seconds. The day page saves it as
 *  `total_work_time`; this file read `total_work_seconds`, which nothing
 *  writes, so until 2026-11-26 every session's work time read as missing and
 *  the heart-rate Load ignored duration (639 of 639 sessions with a heart
 *  rate). Both names are read. */
export function workSeconds(s: AnalyticsSession): number | null {
  const wd = s.workout_data ?? null;
  const v = wd?.total_work_time ?? wd?.total_work_seconds;
  return typeof v === "number" && v > 0 ? v : null;
}

/** Pace for a session: the pace saved with it. A session saved with none has
 *  none; it is not worked out afterwards from its output and time (D96, D115).
 *  No completed session lacks one (checked 2026-12-20). */
export function calculatePace(s: AnalyticsSession): number | null {
  return s.actual_pace ? s.actual_pace : null;
}

/** Work:rest decimal → the label analytics groups by. */
export function formatWorkRestRatio(decimal: number): string {
  if (decimal >= 2.7) return "3:1";
  if (decimal >= 1.7) return "2:1";
  if (decimal >= 1.3) return "3:2";
  if (decimal >= 0.9) return "1:1";
  if (decimal >= 0.6) return "2:3";
  if (decimal >= 0.4) return "1:2";
  return "1:3";
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const regular = (sessions: AnalyticsSession[]) => sessions.filter((s) => s.day_type !== "time_trial");
/** The latest time-trial pace for a machine IN A UNIT. Calories per minute
 *  and watts are different rulers: until 2026-11-26 the latest trial on the
 *  machine was used whatever its unit, so a session logged in one unit could
 *  be divided by a trial in the other. `units` null = the unit is unknown;
 *  only then is the machine's latest trial used. */
const latestTrialPace = (trials: AnalyticsTrial[], modality: string, units: string | null = null): number | null => {
  const t = trials
    .filter((x) => x.modality === modality && (units == null || x.units === units) && x.calculated_rpm && x.calculated_rpm > 0)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return t?.calculated_rpm ?? null;
};

// ─── Overview ───────────────────────────────────────────────────────────────

export interface Overview {
  sessions: number;            // all completed, time trials included
  workouts: number;            // regular (non time trial)
  time_trials: number;
  avg_performance: number | null; // mean performance_ratio over sessions that have one
  avg_rpe: number | null;
  rpe_count: number;
  by_modality: { modality: string; count: number }[];
  by_day_type: { day_type: string; count: number }[];
}

export function overview(sessions: AnalyticsSession[], trials: AnalyticsTrial[]): Overview {
  const reg = regular(sessions);
  const ratios = reg.filter((s) => s.performance_ratio != null && s.performance_ratio > 0).map((s) => s.performance_ratio as number);
  const rpes = reg.filter((s) => s.perceived_exertion != null && s.perceived_exertion > 0).map((s) => s.perceived_exertion as number);
  const count = (key: (s: AnalyticsSession) => string | null) => {
    const m = new Map<string, number>();
    for (const s of reg) { const k = key(s) ?? "unknown"; m.set(k, (m.get(k) ?? 0) + 1); }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  };
  return {
    sessions: sessions.length,
    workouts: reg.length,
    time_trials: trials.length,
    avg_performance: mean(ratios),
    avg_rpe: mean(rpes),
    rpe_count: rpes.length,
    by_modality: count((s) => s.modality).map(([modality, c]) => ({ modality, count: c })),
    by_day_type: count((s) => s.day_type).map(([day_type, c]) => ({ day_type, count: c })),
  };
}

// ─── Energy System Paces (per modality) ─────────────────────────────────────

export interface EnergySystemPaces {
  glycolytic: number | null; // mean anaerobic pace ÷ latest time-trial pace
  aerobic: number | null;    // mean max_aerobic_power pace ÷ latest time-trial pace
  systems: number | null;    // mean anaerobic pace ÷ mean max_aerobic_power pace
  peak: number | null;       // best pace across sessions and trials
  average: number | null;    // mean pace across sessions and trials
  units: string | null;
}

/** The unit a machine's figures are reported in: the unit of most of its
 *  sessions; with no sessions, its latest trial's. Null when nothing says. */
export function machineUnit(sessions: AnalyticsSession[], trials: AnalyticsTrial[], modality: string): string | null {
  const counts = new Map<string, number>();
  for (const s of regular(sessions)) if (s.modality === modality && s.units) counts.set(s.units, (counts.get(s.units) ?? 0) + 1);
  if (counts.size > 0) return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const t = trials.filter((x) => x.modality === modality && x.units).sort((a, b) => b.date.localeCompare(a.date))[0];
  return t?.units ?? null;
}

/** Keep only rows in `unit` (rows with no unit are kept). `unit` null = keep all. */
export function inUnit<T extends { units?: string | null }>(rows: T[], unit: string | null): T[] {
  return unit == null ? rows : rows.filter((r) => r.units == null || r.units === unit);
}

export function energySystemPaces(sessions: AnalyticsSession[], trials: AnalyticsTrial[], modality: string): EnergySystemPaces {
  // One unit per machine: the one most of its sessions were logged in (else
  // its latest trial's). Sessions and trials in another unit are left out, so
  // no pace is ever divided by, or averaged with, a pace in a different unit.
  const unit = machineUnit(sessions, trials, modality);
  const sameUnit = (u: string | null | undefined) => unit == null || u == null || u === unit;
  const reg = regular(sessions).filter((s) => sameUnit(s.units));
  const paces = (dt: string) => reg.filter((s) => s.day_type === dt && s.modality === modality && s.actual_pace && s.actual_pace > 0).map((s) => s.actual_pace as number);
  const anaerobicAvg = mean(paces("anaerobic"));
  const maxAerobicAvg = mean(paces("max_aerobic_power"));
  const ttPace = latestTrialPace(trials, modality, unit);
  const modSessions = reg.filter((s) => s.modality === modality && s.actual_pace && s.actual_pace > 0);
  const modTrials = trials.filter((t) => t.modality === modality && sameUnit(t.units) && t.calculated_rpm && t.calculated_rpm > 0);
  const all = [...modSessions.map((s) => s.actual_pace as number), ...modTrials.map((t) => t.calculated_rpm as number)].filter((p) => p > 0);
  return {
    glycolytic: anaerobicAvg && ttPace ? anaerobicAvg / ttPace : null,
    aerobic: maxAerobicAvg && ttPace ? maxAerobicAvg / ttPace : null,
    systems: anaerobicAvg && maxAerobicAvg ? anaerobicAvg / maxAerobicAvg : null,
    peak: all.length ? Math.max(...all) : null,
    average: mean(all),
    // The unit as saved. With none saved there is none to show: "cal" is not put in its place (D109).
    units: unit ?? modSessions[0]?.units ?? modTrials[0]?.units ?? null,
  };
}

// ─── Personal Records (per modality, best pace per day type) ────────────────

export interface PersonalRecord { day_type: string; pace: number; output: number; units: string; date: string }

/** The best pace per day type on one machine, in the machine's main unit.
 *  Same rule as the PR badge on the completion screen and share card
 *  (engineService.isPersonalBestSession: highest pace for the day type,
 *  machine and unit). Until 2026-12-12 this picked the highest-OUTPUT session
 *  and charted its pace, across units, so it could name a different session
 *  from the one that earned the badge. */
export function personalRecords(sessions: AnalyticsSession[], modality: string): PersonalRecord[] {
  const unit = machineUnit(sessions, [], modality);
  const best = new Map<string, { s: AnalyticsSession; pace: number }>();
  for (const s of regular(sessions)) {
    if (s.modality !== modality || !s.day_type) continue;
    if (unit != null && s.units != null && s.units !== unit) continue;
    const pace = calculatePace(s);
    if (pace == null || pace <= 0) continue;
    const cur = best.get(s.day_type);
    if (!cur || pace > cur.pace) best.set(s.day_type, { s, pace });
  }
  return [...best.entries()]
    .map(([day_type, { s, pace }]) => ({ day_type, pace, output: s.total_output ?? 0, units: s.units ?? unit ?? "", date: s.date }))
    .sort((a, b) => b.pace - a.pace);
}

// ─── Comparisons (per modality: per day type averages) ──────────────────────

export interface DayTypeComparison { day_type: string; count: number; avg_output: number; avg_pace: number; units: string }

export function comparisons(sessions: AnalyticsSession[], modality: string, dayTypes?: string[]): DayTypeComparison[] {
  // One unit per machine (its main unit), so outputs and paces in different
  // units are never averaged together.
  const reg = inUnit(regular(sessions), machineUnit(sessions, [], modality)).filter((s) => s.modality === modality && s.total_output);
  const types = dayTypes ?? [...new Set(reg.map((s) => s.day_type).filter((d): d is string => !!d))].sort();
  return types.map((dt) => {
    const dtSessions = reg.filter((s) => s.day_type === dt);
    if (dtSessions.length === 0) return null;
    const avgOutput = (mean(dtSessions.map((s) => s.total_output ?? 0)) ?? 0);
    const withPace = dtSessions.filter((s) => s.actual_pace && s.actual_pace > 0).map((s) => s.actual_pace as number);
    return { day_type: dt, count: dtSessions.length, avg_output: avgOutput, avg_pace: mean(withPace) ?? 0, units: dtSessions[0].units ?? "" };
  }).filter((x): x is DayTypeComparison => x !== null);
}

// ─── HR analytics (per modality: per day type) ──────────────────────────────

export interface HeartRateStats {
  day_type: string;
  sessions: number;        // sessions on this type with any HR logged
  avg_hr: number | null;
  avg_peak_hr: number | null;
  max_peak_hr: number | null;
  efficiency: number | null;    // mean of (pace ÷ avg HR) × 1000
  training_load: number | null; // mean of intensity³ × avg HR × √(work minutes)
}

/** `modality` empty/null = all machines (the page's unselected state); the baseline is then per session's own machine. */
export function heartRate(sessions: AnalyticsSession[], trials: AnalyticsTrial[], modality: string | null): HeartRateStats[] {
  // With a machine chosen, keep its main unit so Efficiency (pace ÷ HR) never
  // averages paces in different units.
  const base = modality ? inUnit(regular(sessions), machineUnit(sessions, trials, modality)) : regular(sessions);
  const reg = base.filter((s) => (!modality || s.modality === modality) && (s.average_heart_rate || s.peak_heart_rate));
  const types = [...new Set(reg.map((s) => s.day_type).filter((d): d is string => !!d))].sort();
  return types.map((dt) => {
    const dtSessions = reg.filter((s) => s.day_type === dt);
    const avgHRs = dtSessions.filter((s) => s.average_heart_rate).map((s) => s.average_heart_rate as number);
    const peakHRs = dtSessions.filter((s) => s.peak_heart_rate).map((s) => s.peak_heart_rate as number);
    const efficiencies: number[] = []; const loads: number[] = [];
    for (const s of dtSessions) {
      const pace = calculatePace(s); const avgHR = s.average_heart_rate;
      const tws = workSeconds(s);
      if (pace && avgHR && avgHR > 0) {
        efficiencies.push((pace / avgHR) * 1000);
        // Load needs the session's intensity against a time trial on its own
        // machine and unit, and its work time. With either missing the session
        // has no load: an intensity of 1 or a length of one minute is not put
        // in its place (D109). 31 of 730 sessions had no such trial, 2026-12-20.
        const baseline = latestTrialPace(trials, s.modality ?? "", s.units ?? null);
        if (baseline && baseline > 0 && tws != null) loads.push(Math.pow(pace / baseline, 3) * avgHR * Math.sqrt(tws / 60));
      }
    }
    return {
      day_type: dt, sessions: dtSessions.length,
      avg_hr: mean(avgHRs), avg_peak_hr: mean(peakHRs), max_peak_hr: peakHRs.length ? Math.max(...peakHRs) : null,
      efficiency: mean(efficiencies), training_load: mean(loads),
    };
  });
}

// ─── Work:Rest tolerance (per modality: pace by ratio bucket) ───────────────

export interface WorkRestStat { ratio: string; count: number; avg_pace: number; units: string }

export function workRest(sessions: AnalyticsSession[], modality: string, ratios?: string[]): WorkRestStat[] {
  const groups = new Map<string, AnalyticsSession[]>();
  for (const s of inUnit(regular(sessions), machineUnit(sessions, [], modality))) {
    const wr = s.workout_data?.avg_work_rest_ratio;
    if (s.modality !== modality || typeof wr !== "number" || !wr || !s.actual_pace) continue;
    const label = formatWorkRestRatio(wr);
    if (ratios && !ratios.includes(label)) continue;
    groups.set(label, [...(groups.get(label) ?? []), s]);
  }
  return [...groups.entries()]
    .map(([ratio, list]) => ({ ratio, count: list.length, avg_pace: mean(list.map((s) => s.actual_pace as number)) as number, units: list[0].units ?? "" }))
    .sort((a, b) => b.avg_pace - a.avg_pace);
}

/** The ratio labels present for a modality (the page's pill list). */
export function availableWorkRestRatios(sessions: AnalyticsSession[], modality: string): string[] {
  const set = new Set<string>();
  for (const s of regular(sessions)) {
    const wr = s.workout_data?.avg_work_rest_ratio;
    if (s.modality === modality && typeof wr === "number" && wr) set.add(formatWorkRestRatio(wr));
  }
  return [...set].sort();
}

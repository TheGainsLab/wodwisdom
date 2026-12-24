/**
 * engine-day-rows — the "Workout Details" rows of an Engine day: every part of
 * the session with its length and its target, as finished text.
 *
 * ONE place builds them (founder, 2026-12-16: every figure about a member is
 * worked out once, on the server). The day page draws these rows as they
 * arrive and the Coach is given the same rows as text, so the screen and the
 * Coach cannot differ. Until this file the day page worked the targets out
 * itself (trial x fraction x adjustment, then x minutes) and sent its own rows
 * to the Coach with the question.
 *
 * The layout is the day page's, moved here unchanged: which parts a block
 * shows, their labels, the rest rows, and how a target is written (total,
 * per-minute rate, the erg split, the Echo Bike RPM). Compared against the
 * page's own sums on 2026-12-16: 17,844 rows over every stored workout and
 * 1,671 rows over real sessions matched, apart from two page faults this
 * removes (flux-stage targets in watts were multiplied by the minutes; Rocket
 * Races B rows ignored the pace held in A).
 *
 * Pure. No reads.
 */

import { blockCountOf, burstEverySeconds, type CatalogEngineDay, restSeconds, workIncrement } from "./engine-block-resolve.ts";
import type { DayTargets, SegmentTarget } from "./engine-targets.ts";
import { ENGINE_MACHINES } from "./engine-machine-names.ts";

interface RowParams {
  rounds?: number | number[] | string;
  paceRange?: number[] | string;
  workDuration?: number | number[] | string;
  restDuration?: number | number[] | string;
  workProgression?: string;
  burstTiming?: string;
  burstDuration?: number;
  baseDuration?: number | number[];
  fluxDuration?: number | number[];
  fluxPaceRange?: number[] | string;
  workDurationOptions?: number[];
  restDurationOptions?: number[];
  workDurationIncrement?: number;
  restDurationIncrement?: number;
  paceProgression?: string;
  fluxIncrement?: number;
  fluxStartIntensity?: number;
}

export interface DayRow {
  key: string;
  kind: "work" | "rest";
  /** Colouring only. */
  variant?: "flux" | "burst";
  /** As shown in the label column: WORK, FLUX, BASE, BURST, R1…, REST. */
  label: string;
  durationSeconds: number;
  /** The target for this part: total output, or the rate for watts. Null when the row shows `text`. */
  goal: number | null;
  /** What the row shows when there is no target: "Max Effort", a percentage of the time trial, or "—". Null on rest rows. */
  text: string | null;
  /** The target written out on one line, e.g. "~76 cal (19 cal/min)". Null when there is no target. */
  goal_text: string | null;
  /** The same target in two lines for narrow screens: the number to hold, then the detail. */
  goal_main: string | null;
  goal_sub: string | null;
  /** The target as a share of the time trial it comes from: "93% of your time trial". Null when there is no target. */
  goal_share: string | null;
  /** Rows of one round share a group (the page wraps them together). */
  group?: number;
}

export interface DayRowBlock {
  blockIdx: number;
  /** The pace badge beside "Block N" ("MAX", "85%", "80–90%"), or "". */
  pace: string;
  rows: DayRow[];
}

// ── The page's helpers, unchanged ───────────────────────────────────────────

function resolveNum(v: number | number[] | string | undefined, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v === "number") return v;
  if (Array.isArray(v) && typeof v[0] === "number") return v[0];
  return fallback;
}

function formatPace(pace: number[] | string | undefined): string {
  if (!pace) return "";
  if (pace === "max_effort") return "MAX";
  if (Array.isArray(pace)) {
    const [min, max] = pace;
    if (min === max) return `${Math.round(min * 100)}%`;
    return `${Math.round(min * 100)}–${Math.round(max * 100)}%`;
  }
  return String(pace);
}

export function formatDuration(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}min`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/** Watts is a rate: the logged figure already is the pace, so a target in watts is never multiplied by the minutes. */
export function isRateUnit(unit: string | null | undefined): boolean {
  return unit === "watts";
}

/** Miles and kilometres: a whole part of a session is often under one of
 *  them, so a figure in either is written to three decimals, never rounded to
 *  a whole number or to one decimal (owner, 2026-12-21: a 3:00 part at 0.136
 *  miles/min was shown as "~0 miles", and a 0.13 miles/min time trial as 0.1). */
export function isFineUnit(unit: string | null | undefined): boolean {
  return unit === "miles" || unit === "kilometers";
}

/** A figure in miles or kilometres as written: three decimals, no trailing zeros. */
export function fineNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** A pace or an output in its unit's own precision: three decimals for miles
 *  and kilometres, one for the rest. The Coach's text uses this too. */
export function unitNumber(value: number, unit: string | null | undefined): string {
  return isFineUnit(unit) ? fineNumber(value) : String(Math.round(value * 10) / 10);
}

const RUN_MACHINES = new Set(ENGINE_MACHINES.filter((m) => m.category === "Running" || m.category === "Treadmill").map((m) => m.value));

/** The pace a runner reads: "7:21 per mile", "4:34 per km". Worked out once,
 *  here, from the same per-minute figure the target is stored as. Running
 *  machines only. A run logged in metres reads per km (2026-12-23: metres per
 *  minute is on no watch and no treadmill). Null otherwise. */
export function runPace(perMin: number, unit: string | null | undefined, modality: string | null | undefined): string | null {
  if (!modality || !RUN_MACHINES.has(modality)) return null;
  if (!isFineUnit(unit) && unit !== "meters") return null;
  if (!Number.isFinite(perMin) || perMin <= 0) return null;
  const sec = unit === "meters" ? 60000 / perMin : 60 / perMin;
  let m = Math.floor(sec / 60);
  let s = Math.round(sec % 60);
  if (s === 60) { m += 1; s = 0; }
  return `${m}:${String(s).padStart(2, "0")} per ${unit === "miles" ? "mile" : "km"}`;
}

/** Treadmills: the belt shows a speed, and a motorised one is set by it. */
const TREADMILLS = new Set(["assault_runner", "trueform_treadmill", "motorized_treadmill", "other_treadmill", "trueform", "assault_runner_run"]);

/** The speed a treadmill shows: "8.2 mph" in miles, "13.1 km/h" in kilometres
 *  or metres. Treadmills only; null otherwise. */
export function runSpeed(perMin: number, unit: string | null | undefined, modality: string | null | undefined): string | null {
  if (!modality || !TREADMILLS.has(modality)) return null;
  if (!Number.isFinite(perMin) || perMin <= 0) return null;
  const perHour = unit === "miles" || unit === "kilometers" ? perMin * 60 : unit === "meters" ? (perMin * 60) / 1000 : null;
  if (perHour == null) return null;
  return `${(Math.round(perHour * 10) / 10).toFixed(1)} ${unit === "miles" ? "mph" : "km/h"}`;
}

/** What a runner reads for a pace: the pace, and on a treadmill its speed. */
export function runReading(perMin: number, unit: string | null | undefined, modality: string | null | undefined): string | null {
  const pace = runPace(perMin, unit, modality);
  if (!pace) return null;
  const speed = runSpeed(perMin, unit, modality);
  return speed ? `${pace} · ${speed}` : pace;
}

/** Concept2 monitors show calories per hour. */
const C2_MACHINES = new Set(["c2_row_erg", "c2_bike_erg", "c2_ski_erg"]);

/** Calories per hour as a Concept2 monitor shows them: "1200 cal/hr". Concept2 machines only. */
export function calPerHour(calPerMin: number, modality: string | null | undefined): string | null {
  if (!modality || !C2_MACHINES.has(modality) || !Number.isFinite(calPerMin) || calPerMin <= 0) return null;
  return `${Math.round(calPerMin * 60)} cal/hr`;
}

/** Machines whose monitor shows a /500m split. */
const SPLIT_500 = new Set(["c2_row_erg", "rogue_row_erg", "c2_ski_erg"]);

/** The split the machine's own monitor shows: rower and ski erg /500m, the C2 BikeErg /1000m. Metres only. */
function ergSplit(metersPerMin: number, modality: string | null | undefined): string | null {
  if (!Number.isFinite(metersPerMin) || metersPerMin <= 0) return null;
  const splitMeters = modality && SPLIT_500.has(modality) ? 500 : modality === "c2_bike_erg" ? 1000 : null;
  if (!splitMeters) return null;
  const sec = (splitMeters / metersPerMin) * 60;
  let m = Math.floor(sec / 60);
  let s = Math.round(sec % 60);
  if (s === 60) { m += 1; s = 0; }
  return `${m}:${String(s).padStart(2, "0")}/${splitMeters}m`;
}

/** Rogue's published Echo Bike conversion: [cadence RPM, watts, cal/min]. Echo Bike only; nothing outside 40-90 RPM. */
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

function echoRpm(value: number, kind: "watts" | "cal_min", modality: string | null | undefined): string | null {
  if (modality !== "echo_bike" || !Number.isFinite(value)) return null;
  const col = kind === "watts" ? 1 : 2;
  const t = ECHO_BIKE_TABLE;
  if (value < t[0][col] || value > t[t.length - 1][col]) return null;
  for (let i = 1; i < t.length; i++) {
    if (value <= t[i][col]) {
      const frac = (value - t[i - 1][col]) / ((t[i][col] - t[i - 1][col]) || 1);
      return `≈${Math.round(t[i - 1][0] + frac * (t[i][0] - t[i - 1][0]))} RPM`;
    }
  }
  return null;
}

/** A target as the row shows it: on one line, and as a number-over-detail pair for narrow screens. */
export function goalDisplay(
  goal: number, durationSeconds: number, unit: string, modality: string | null | undefined,
  /** The part's target per minute as worked out, where the caller has it: the
   *  per-minute figure and the runner's pace are then read from it, not from
   *  the rounded amount. */
  targetPerMin: number | null = null,
): { text: string; main: string; sub: string | null } {
  if (isRateUnit(unit)) {
    const rpm = echoRpm(goal, "watts", modality);
    return { text: `~${Math.round(goal)} ${unit}${rpm ? ` (${rpm})` : ""}`, main: `~${Math.round(goal)} ${unit}`, sub: rpm };
  }
  const minutes = durationSeconds / 60;
  if (isFineUnit(unit)) {
    const rate = targetPerMin != null && targetPerMin > 0 ? targetPerMin : minutes > 0 ? goal / minutes : null;
    const amount = `~${fineNumber(goal)} ${unit}`;
    if (rate == null) return { text: amount, main: amount, sub: null };
    const perMinText = `${fineNumber(rate)} ${unit}/min`;
    const pace = runPace(rate, unit, modality);
    const speed = runSpeed(rate, unit, modality);
    // Pace-first when there is one, as a rower's split is: it is the number a
    // runner holds. On a treadmill the speed follows it: the number the belt is set to.
    return pace
      ? { text: `${[pace, speed].filter(Boolean).join(" · ")} · ${amount} (${perMinText})`, main: pace, sub: speed ? `${speed} · ${amount}` : `${amount} · ${perMinText}` }
      : { text: `${amount} (${perMinText})`, main: amount, sub: perMinText };
  }
  const perMin = minutes > 0 ? Math.round(goal / minutes) : null;
  const goalStr = Math.round(goal);
  const shortUnit = unit === "meters" ? "m" : unit;
  if (!perMin) return { text: `~${goalStr} ${unit}`, main: `~${goalStr} ${shortUnit}`, sub: null };
  const split = unit === "meters" ? ergSplit(perMin, modality) : null;
  // Read from the target as worked out where the caller has it, not from the rounded amount.
  const rate = targetPerMin != null && targetPerMin > 0 ? targetPerMin : goal / minutes;
  // The Echo Bike's RPM, or a Concept2 monitor's calories per hour.
  const rpm = unit === "cal" ? (echoRpm(goal / minutes, "cal_min", modality) ?? calPerHour(rate, modality)) : null;
  // A run in metres: the pace per km leads, with a treadmill's speed.
  const runPaceText = unit === "meters" ? runPace(rate, unit, modality) : null;
  if (runPaceText) {
    const speed = runSpeed(rate, unit, modality);
    return {
      text: `${[runPaceText, speed].filter(Boolean).join(" · ")} · ~${goalStr} ${unit} (${perMin} ${unit}/min)`,
      main: runPaceText,
      sub: speed ? `${speed} · ~${goalStr} ${shortUnit}` : `~${goalStr} ${shortUnit} · ${perMin} ${shortUnit}/min`,
    };
  }
  // Split-first when one exists: the split is the number the athlete holds on the monitor.
  if (split) {
    return { text: `${split} · ~${goalStr} ${unit} (${perMin} ${unit}/min)`, main: split, sub: `~${goalStr} ${shortUnit} · ${perMin} ${shortUnit}/min` };
  }
  const extra = split ?? rpm;
  return {
    text: `~${goalStr} ${unit} (${perMin} ${unit}/min${extra ? ` · ${extra}` : ""})`,
    main: `~${goalStr} ${shortUnit}`,
    sub: `${perMin} ${shortUnit}/min${rpm ? ` · ${rpm}` : ""}`,
  };
}

/** A pace as the results form and the baseline line show it: "255.0 meters/min · 1:58/500m", "301 watts · ≈66 RPM". */
export function paceDisplay(rate: number, unit: string, modality: string | null | undefined): string {
  if (isRateUnit(unit)) {
    const rpm = echoRpm(rate, "watts", modality);
    return `${Math.round(rate)} ${unit}${rpm ? ` · ${rpm}` : ""}`;
  }
  if (isFineUnit(unit)) {
    const pace = runReading(rate, unit, modality);
    return `${fineNumber(rate)} ${unit}/min${pace ? ` · ${pace}` : ""}`;
  }
  const extra = unit === "meters" ? (ergSplit(rate, modality) ?? runReading(rate, unit, modality)) : unit === "cal" ? (echoRpm(rate, "cal_min", modality) ?? calPerHour(rate, modality)) : null;
  return `${rate.toFixed(1)} ${unit}/min${extra ? ` · ${extra}` : ""}`;
}

/** A time trial as the day screen states it beside the targets it drives. */
export interface BaselineLine {
  /** "2550 meters" */
  total: string;
  /** "255.0 meters/min"; for watts the figure itself, "301 watts". */
  pace: string;
  /** The machine's own reading of that pace: "1:58/500m", "≈66 RPM". Null when the machine has none. */
  extra: string | null;
  /** All of it on one line: "2550 meters · 255.0 meters/min · 1:58/500m". */
  figures: string;
}

/** The baseline line for one current time trial. Null when the trial has no pace stored. */
export function baselineLine(trial: { total_output: number | null; calculated_rpm: number | null; units: string | null }, modality: string | null | undefined): BaselineLine | null {
  // The trial's own unit: nothing stands in for one that is not stored.
  if (!trial.units || trial.total_output == null) return null;
  const total = `${trial.total_output} ${trial.units}`;
  if (isRateUnit(trial.units)) {
    const extra = echoRpm(Number(trial.total_output), "watts", modality);
    return { total, pace: total, extra, figures: [total, extra].filter(Boolean).join(" · ") };
  }
  const rate = trial.calculated_rpm != null ? Number(trial.calculated_rpm) : null;
  if (rate == null || !(rate > 0)) return null;
  const pace = `${isFineUnit(trial.units) ? fineNumber(rate) : rate.toFixed(1)} ${trial.units}/min`;
  const extra = trial.units === "meters" ? (ergSplit(rate, modality) ?? runReading(rate, trial.units, modality))
    : trial.units === "cal" ? (echoRpm(rate, "cal_min", modality) ?? calPerHour(rate, modality))
    : runReading(rate, trial.units, modality);
  return { total, pace, extra, figures: [total, pace, extra].filter(Boolean).join(" · ") };
}

/** The goal the live timer shows during each part the timer plays, in the
 *  timer's order: the goal "Workout Details" shows for that part. Work parts
 *  run in the same order as the rows, so the n-th work part of a block is its
 *  n-th work row. Where the two disagree on the part's length no goal is
 *  shown rather than another part's. Null on rests and on parts with no target. */
export function partGoals(parts: Array<{ type: string; block_index: number; duration_seconds: number }>, rows: DayRowBlock[], units: string): Array<string | null> {
  const seen = new Map<number, number>();
  return parts.map((p) => {
    if (p.type !== "work") return null;
    const nth = seen.get(p.block_index) ?? 0;
    seen.set(p.block_index, nth + 1);
    const row = rows.find((b) => b.blockIdx === p.block_index)?.rows.filter((r) => r.kind === "work")[nth] ?? null;
    if (!row || row.durationSeconds !== p.duration_seconds || row.goal == null) return null;
    return `Goal: ~${isFineUnit(units) ? fineNumber(row.goal) : Number.isInteger(row.goal) ? row.goal : row.goal.toFixed(1)} ${units}`;
  });
}

// ── The rows ────────────────────────────────────────────────────────────────

/** The machine the rows are for, and the target pace of each work part. */
/** A target as a share of the time trial it comes from, as the row shows it. */
export function shareOfTrial(perMin: number | null, trialPace: number | null): string | null {
  if (perMin == null || trialPace == null || !(perMin > 0) || !(trialPace > 0)) return null;
  return `${Math.round((perMin / trialPace) * 100)}% of your time trial`;
}

export interface RowMachine {
  modality: string;
  units: string;
  /** `${block}|${label}|${n}`: the n-th part with that label in the block (Work, Base, Flux), units per minute. */
  paceOf: Map<string, number>;
  /** The time trial the targets come from, units per minute: each target is shown as a share of it. */
  trialPace?: number | null;
}

/** The pace of every targeted work part of a day, keyed the way the rows ask for it. */
export function paceMap(targets: DayTargets, mode: "curve" | "legacy"): Map<string, number> {
  const map = new Map<string, number>();
  for (const b of targets.blocks) {
    const counts = new Map<string, number>();
    for (const s of b.segments) {
      const n = counts.get(s.label) ?? 0;
      counts.set(s.label, n + 1);
      const t: SegmentTarget = s[mode];
      if (t.target_pace != null) map.set(`${b.block_index}|${s.label}|${n}`, t.target_pace);
    }
  }
  return map;
}

/**
 * The rows of a day. With no machine they carry the layout only (lengths,
 * labels, the percentage or "Max Effort" text); with one, each targeted part
 * carries its target.
 */
export function dayRows(day: CatalogEngineDay, machine: RowMachine | null): DayRowBlock[] {
  const raw = [day.block_1_params, day.block_2_params, day.block_3_params, day.block_4_params];
  const blocks: Array<{ index: number; bp: RowParams }> = [];
  for (let i = 0; i < blockCountOf(day); i++) if (raw[i]) blocks.push({ index: i, bp: raw[i] as RowParams });

  return blocks.map(({ index: blockIdx, bp }) => {
    // The stored numbers; the rest through the one rule table (engine-block-resolve). No number stands in for a missing one.
    const rounds = resolveNum(bp.rounds);
    const workDur = resolveNum(bp.workDuration) || (bp.workDurationOptions?.[0] ?? 0);
    const restDur = restSeconds(bp.restDuration, workDur) || (bp.restDurationOptions?.[0] ?? 0);
    const baseDur = resolveNum(bp.baseDuration);
    const fluxDur = resolveNum(bp.fluxDuration);
    const burstEvery = burstEverySeconds(bp.burstTiming);
    const pace = formatPace(bp.paceRange);
    const rows: DayRow[] = [];

    const work = (key: string, label: string, seconds: number, paceLabel: string | null, ordinal: number, text: string, extra: Partial<DayRow> = {}): DayRow => {
      const p = machine && paceLabel ? machine.paceOf.get(`${blockIdx}|${paceLabel}|${ordinal}`) : undefined;
      const goal = p == null ? null : isRateUnit(machine!.units) ? Math.round(p * 10) / 10 : isFineUnit(machine!.units) ? Math.round(p * (seconds / 60) * 1000) / 1000 : Math.round(p * (seconds / 60) * 10) / 10;
      const shown = goal == null ? null : goalDisplay(goal, seconds, machine!.units, machine!.modality, p ?? null);
      return { key, kind: "work", label, durationSeconds: seconds, goal, text, goal_text: shown?.text ?? null, goal_main: shown?.main ?? null, goal_sub: shown?.sub ?? null, goal_share: shareOfTrial(p ?? null, machine?.trialPace ?? null), ...extra };
    };
    const rest = (key: string, seconds: number, group?: number): DayRow =>
      ({ key, kind: "rest", label: "REST", durationSeconds: seconds, goal: null, text: null, goal_text: null, goal_main: null, goal_sub: null, goal_share: null, ...(group != null ? { group } : {}) });

    if (bp.workProgression === "alternating_paces" && baseDur > 0 && fluxDur > 0) {
      // Flux: alternating WORK and FLUX parts.
      let remaining = workDur;
      let i = 0;
      while (remaining > 0) {
        const bSeg = Math.min(baseDur, remaining);
        rows.push(work(`b-${i}`, "WORK", bSeg, "Base", i, pace || "—"));
        remaining -= bSeg;
        if (remaining <= 0) break;
        const fSeg = Math.min(fluxDur, remaining);
        rows.push(work(`f-${i}`, "FLUX", fSeg, "Flux", i, formatPace(bp.fluxPaceRange ?? bp.paceRange) || "—", { variant: "flux" }));
        remaining -= fSeg;
        i++;
      }
      if (restDur > 0) rows.push(rest("rest", restDur));
    } else if (bp.workProgression === "continuous_with_bursts" && burstEvery != null && bp.burstDuration) {
      // Polarized: BASE parts with max-effort BURSTs.
      const burstInterval = burstEvery;
      let remaining = workDur;
      let i = 0;
      while (remaining > 0) {
        const baseSeg = Math.min(burstInterval, remaining);
        rows.push(work(`base-${i}`, "BASE", baseSeg, "Base", i, pace || "—"));
        remaining -= baseSeg;
        if (remaining <= 0) break;
        const bSeg = Math.min(bp.burstDuration, remaining);
        rows.push(work(`burst-${i}`, "BURST", bSeg, null, i, "Max Effort", { variant: "burst" }));
        remaining -= bSeg;
        i++;
      }
      if (restDur > 0) rows.push(rest("rest", restDur));
    } else if (bp.workProgression === "progressive_flux_intensity" && baseDur > 0 && fluxDur > 0) {
      // Flux Stages: each FLUX part steps up. With no start or step stored there is no percentage to show.
      const start = typeof bp.fluxStartIntensity === "number" ? bp.fluxStartIntensity : null;
      const step = typeof bp.fluxIncrement === "number" ? bp.fluxIncrement : null;
      let remaining = workDur;
      let i = 0;
      while (remaining > 0) {
        const bSeg = Math.min(baseDur, remaining);
        rows.push(work(`b-${i}`, "WORK", bSeg, "Base", i, pace || "—"));
        remaining -= bSeg;
        if (remaining <= 0) break;
        const fSeg = Math.min(fluxDur, remaining);
        rows.push(work(`f-${i}`, "FLUX", fSeg, "Flux", i, start != null && step != null ? `${Math.round((start + i * step) * 100)}%` : "—", { variant: "flux" }));
        remaining -= fSeg;
        i++;
      }
    } else if (bp.workProgression === "continuous" && bp.paceProgression !== "increasing") {
      // Continuous: one unbroken work part.
      const isMax = bp.paceRange === "max_effort";
      rows.push(work("work", "WORK", workDur * rounds, isMax ? null : "Work", 0, isMax ? "Max Effort" : (pace || "—")));
    } else {
      // Intervals: one row per round, rest between rounds.
      const workInc = workIncrement(bp);
      const restInc = bp.restDurationIncrement ?? 0;
      const isMax = bp.paceRange === "max_effort";
      for (let r = 0; r < rounds; r++) {
        const roundWork = Math.max(0, workDur + r * workInc);
        const roundRest = Math.max(0, restDur + r * restInc);
        // A max-effort round is labelled "Max Effort" in the targets and never has a pace.
        rows.push(work(`r-${r}`, `R${r + 1}`, roundWork, isMax ? null : "Work", r, isMax ? "Max Effort" : (pace || "—"), { group: r }));
        if (roundRest > 0 && r < rounds - 1) rows.push(rest(`rest-${r}`, roundRest, r));
      }
    }
    return { blockIdx, pace, rows };
  });
}

/** The same rows as text for the Coach, one line per part, in screen order. Rest rows show the work-to-rest shape. */
export function rowLines(blocks: DayRowBlock[], blockRestSeconds: number | null | undefined): string[] {
  const lines: string[] = [];
  const many = blocks.length > 1;
  blocks.forEach((block, i) => {
    for (const row of block.rows) {
      const where = many ? `Block ${block.blockIdx + 1} ` : "";
      if (row.kind === "rest") lines.push(`${where}REST ${formatDuration(row.durationSeconds)}`);
      else lines.push(`${where}${row.label} ${formatDuration(row.durationSeconds)}: ${row.goal_text ?? row.text ?? "—"}`);
    }
    if (blockRestSeconds && i < blocks.length - 1) lines.push(`BLOCK REST ${formatDuration(blockRestSeconds)}`);
  });
  return lines;
}

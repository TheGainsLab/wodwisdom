/**
 * engine-day-layout — an Engine day laid out for the day screen: the parts the
 * timer plays, the lengths and totals, and the lines that describe it.
 *
 * Owner, 2026-12-19 (C1): the server sends the day fully laid out; the browser
 * runs the clock and collects what the member types. The page used to expand
 * the day itself (its own rest rules, its own defaults for a missing length,
 * its own work-time sum). Everything here is read off the one resolver
 * (engine-block-resolve) and the one structure wording (engine-structure).
 *
 * Pure. No I/O.
 */

import { blockCountOf, type CatalogEngineDay, resolveSegments, restSeconds, sessionSeconds, workIncrement } from "./engine-block-resolve.ts";
import { describeWorkout } from "./engine-structure.ts";
import { sessionLengthText } from "./engine-day-text.ts";

/** One part the timer plays, in the shape the day page holds. */
export interface TimerPart {
  type: "work" | "rest" | "block-rest";
  duration: number;
  blockIndex: number;
  roundIndex: number;
  label: string;
  intensity: string;
}

/** The owner's words for a rest (2026-12-24). */
export const REST_LINE = "Rest is rest: stop moving, or move very slowly.";

export interface LayoutLine { label: string | null; text: string }

export interface DayLayout {
  parts: TimerPart[];
  /** Work plus every rest: what the timer runs. */
  total_seconds: number;
  /** The work parts only. */
  work_seconds: number;
  work_minutes: number;
  block_count: number;
  /** "24 min work · 2 blocks" */
  header: string;
  /** One line per block, as the equipment screen shows them. */
  structure: LayoutLine[];
  /** One line per block for the preview: "4 rounds · 3min work / 90s rest". */
  summary: LayoutLine[];
  /** Time trial only: "All-out effort for 10min." Null when the length is not stored. */
  time_trial_line: string | null;
  /** "28 minutes in total (work plus rest)". Null when the day has no rest: the work minutes already say it. */
  length_line: string | null;
  /** What a rest is for (owner, 2026-12-24). Null when the day has no rest. */
  rest_line: string | null;
}

/** 180 → "3min", 90 → "1m 30s", 45 → "45s": the preview's wording. */
export function lengthWords(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}min`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

interface SummaryParams {
  rounds?: unknown; workDuration?: unknown; restDuration?: number | number[] | string;
  workDurationOptions?: number[]; restDurationOptions?: number[];
  workDurationIncrement?: number; restDurationIncrement?: number; workProgression?: string;
}

const stored = (v: unknown): number => typeof v === "number" ? v : Array.isArray(v) && typeof v[0] === "number" ? v[0] : 0;

function summaryLine(bp: SummaryParams): string | null {
  const rounds = stored(bp.rounds);
  const work = stored(bp.workDuration) || (bp.workDurationOptions?.[0] ?? 0);
  // No number stands in for a missing one: a block with no rounds or no work has no line.
  if (!work || !rounds) return null;
  const rest = restSeconds(bp.restDuration, work) || (bp.restDurationOptions?.[0] ?? 0);
  const workInc = workIncrement(bp);
  const restInc = bp.restDurationIncrement ?? 0;
  const lastWork = Math.max(0, work + (rounds - 1) * workInc);
  // The last rest played is the one before the final round: none follows it.
  const lastRest = Math.max(0, rest + Math.max(0, rounds - 2) * restInc);
  const workText = workInc ? `${lengthWords(work)} → ${lengthWords(lastWork)} work` : `${lengthWords(work)} work`;
  const restText = rest <= 0 ? "" : restInc ? ` / ${lengthWords(rest)} → ${lengthWords(lastRest)} rest` : ` / ${lengthWords(rest)} rest`;
  return `${rounds} ${rounds === 1 ? "round" : "rounds"} · ${workText}${restText}`;
}

export function dayLayout(day: CatalogEngineDay): DayLayout {
  const segments = resolveSegments(day);
  const parts: TimerPart[] = segments.map((s) => ({
    type: s.type, duration: s.duration_seconds, blockIndex: s.block_index, roundIndex: s.round_index, label: s.label, intensity: s.intensity,
  }));
  const workSeconds = segments.filter((s) => s.type === "work").reduce((sum, s) => sum + s.duration_seconds, 0);
  const workMinutes = Math.round(workSeconds / 60);
  const totalSeconds = sessionSeconds(segments);
  const hasRest = totalSeconds > workSeconds;
  const st = describeWorkout(day);
  const many = st.blocks.length > 1;
  const raw = [day.block_1_params, day.block_2_params, day.block_3_params, day.block_4_params];
  const count = blockCountOf(day);
  const summary: Array<{ index: number; text: string }> = [];
  for (let i = 0; i < count; i++) {
    const text = raw[i] ? summaryLine(raw[i] as SummaryParams) : null;
    if (text) summary.push({ index: i, text });
  }
  const trialWork = day.day_type === "time_trial" && raw[0] ? stored((raw[0] as SummaryParams).workDuration) : 0;
  return {
    parts,
    total_seconds: totalSeconds,
    work_seconds: workSeconds,
    work_minutes: workMinutes,
    block_count: count,
    header: `${workMinutes} min work${st.blockCount > 1 ? ` · ${st.blockCount} blocks` : ""}`,
    structure: st.blocks.map((b, i) => ({ label: many ? `Block ${i + 1}` : null, text: b.long })),
    summary: summary.map((s) => ({ label: summary.length > 1 ? `Block ${s.index + 1}` : null, text: s.text })),
    time_trial_line: trialWork > 0 ? `All-out effort for ${lengthWords(trialWork)}.` : null,
    length_line: hasRest ? `${sessionLengthText(totalSeconds)} in total (work plus rest)` : null,
    rest_line: hasRest ? REST_LINE : null,
  };
}

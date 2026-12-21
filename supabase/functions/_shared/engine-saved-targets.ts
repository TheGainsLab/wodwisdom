/**
 * engine-saved-targets — the targets a finished Engine session was shown,
 * part by part, read from what was saved with the session
 * (engine_workout_sessions.targets, written by engine-session-save).
 *
 * D111 (owner, 2026-12-19): every saved session keeps the part-by-part
 * targets as shown; a past session is read from them and never worked out
 * again. A session saved before that holds only its one average target
 * (target_pace); nothing is rebuilt for it.
 *
 * Pure. No I/O.
 */

interface SavedPart { target_pace?: number | null; label?: string }

import { unitNumber } from "./engine-day-rows.ts";

/** Whether part-by-part targets were saved with the session. */
export function hasSavedTargets(targets: unknown): boolean {
  const blocks = (targets as { blocks?: unknown } | null)?.blocks;
  return Array.isArray(blocks) && blocks.some((b) => Array.isArray(b) && b.length > 0);
}

/**
 * "Work 4 × 250, 2 × 262.5" — the saved targets in the order they were shown,
 * equal neighbours counted together. "" when none were saved, when no part
 * had a target, or when every targeted part had the same one (the session's
 * one target already says it). `units` is the session's unit: miles and
 * kilometres are written to three decimals (engine-day-rows.ts).
 */
export function savedTargetsText(targets: unknown, units: string | null = null): string {
  if (!hasSavedTargets(targets)) return "";
  const blocks = (targets as { blocks: SavedPart[][] }).blocks.filter((b) => Array.isArray(b));
  const distinct = new Set<string>();
  const perBlock: string[] = [];
  for (const block of blocks) {
    const runs: Array<{ label: string; pace: string; count: number }> = [];
    for (const part of block) {
      if (typeof part?.target_pace !== "number" || !(part.target_pace > 0)) continue;
      const label = typeof part.label === "string" && part.label ? part.label : "Part";
      const pace = unitNumber(part.target_pace, units);
      distinct.add(pace);
      const last = runs[runs.length - 1];
      if (last && last.label === label && last.pace === pace) last.count += 1;
      else runs.push({ label, pace, count: 1 });
    }
    if (runs.length) perBlock.push(runs.map((r) => `${r.label} ${r.count} × ${r.pace}`).join(", "));
  }
  if (distinct.size <= 1) return "";
  return perBlock.length > 1 ? perBlock.map((t, i) => `block ${i + 1}: ${t}`).join("; ") : perBlock[0];
}

// Reassemble a v3 program day (program_blocks_v2 + program_movements_v2) into
// a readable prose block of text for LLM context. v3 programs leave
// program_workouts.workout_text NULL — the structure lives in the typed
// tables — so any surface that needs the workout as text (AI Coach chat,
// future surfaces) must rebuild it from the structured rows at request time.
// Reading live means the text always reflects the latest edits.
//
// Format mirrors workout-review's inline v3 fallback so coaching prose is
// consistent across surfaces.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pullDayBlocks } from "./member-record.ts";

const BLOCK_DISPLAY: Record<string, string> = {
  "warm-up": "Warm-up",
  mobility: "Mobility",
  skills: "Skills",
  strength: "Strength",
  accessory: "Accessory",
  metcon: "Metcon",
  cardio: "Cardio",
  "active-recovery": "Recovery",
  "cool-down": "Cool down",
  other: "Other",
};

export interface MovementRow {
  block_id: string;
  movement: string;
  sets: number | null;
  reps: number | null;
  rep_scheme: number[] | null;
  calories: number | null;
  cal_scheme?: number[] | null;
  max_effort?: boolean | null;
  weight: number | null;
  weight_unit: string | null;
  rpe: number | null;
  time_seconds: number | null;
  distance: number | null;
  distance_scheme?: number[] | null;
  distance_unit: string | null;
  scaling_note: string | null;
  /** The percentage of the athlete's max behind a strength weight. */
  target_pct_1rm?: number | null;
  sort_order: number;
}

/** Every column formatMovement reads. ONE list, used by every query here: the
 *  day chat's query used to leave out cal_scheme, max_effort and
 *  distance_scheme, so a "21-15-9 cal" or "max effort" line read wrong. */
export const MOVEMENT_COLUMNS =
  "block_id, movement, sets, reps, rep_scheme, calories, cal_scheme, max_effort, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, sort_order";
export const BLOCK_COLUMNS =
  "id, program_workout_id, block_type, block_label, block_scheme, time_cap_seconds, stimulus_note, block_intent, sort_order";

/** Varying scheme → "21-15-9"; uniform → "3×250"; null when unusable. */
function schemeLabel(scheme: number[] | null | undefined): string | null {
  if (!Array.isArray(scheme) || scheme.length === 0) return null;
  const valid = scheme.filter((n) => typeof n === "number" && n > 0);
  if (valid.length === 0) return null;
  if (valid.length === 1) return String(valid[0]);
  return valid.every((n) => n === valid[0]) ? `${valid.length}×${valid[0]}` : valid.join("-");
}

function formatMovement(m: MovementRow): string {
  const parts: string[] = [];
  const arr: number[] | null = Array.isArray(m.rep_scheme) ? m.rep_scheme : null;
  const calLabel = schemeLabel(m.cal_scheme);
  if (m.max_effort === true) {
    // "As many as possible in the remaining window" — the clock caps it.
    parts.push("max effort in remaining time");
  } else if (calLabel != null) {
    parts.push(`${calLabel} cal`);
  } else if (m.calories != null && m.calories > 0) {
    // Per-round calories; sets carries the rounds ("4×15 cal").
    parts.push(m.sets != null && m.sets > 1 ? `${m.sets}×${m.calories} cal` : `${m.calories} cal`);
  } else if (arr && arr.length > 1 && !arr.every((n) => n === arr[0])) {
    parts.push(`${arr.join("-")} reps`);
  } else if (arr && arr.length > 1) {
    parts.push(`${arr.length}×${arr[0]}`);
  } else if (m.sets != null && m.reps != null) {
    parts.push(`${m.sets}×${m.reps}`);
  } else if (m.sets != null) {
    parts.push(`${m.sets} sets`);
  } else if (m.reps != null) {
    parts.push(`${m.reps} reps`);
  }
  if (m.weight != null) parts.push(`${m.weight}${m.weight_unit ?? "lbs"}`);
  if (typeof m.target_pct_1rm === "number" && m.target_pct_1rm > 0) parts.push(`${m.target_pct_1rm}% of max`);
  if (m.rpe != null) parts.push(`RPE ${m.rpe}`);
  if (m.time_seconds != null) parts.push(`${m.time_seconds}s`);
  const distLabel = schemeLabel(m.distance_scheme);
  if (distLabel != null) parts.push(`${distLabel}${m.distance_unit ?? ""}`);
  else if (m.distance != null) parts.push(`${m.sets != null && m.sets > 1 && m.calories == null && m.reps == null && m.rep_scheme == null ? `${m.sets}×` : ""}${m.distance}${m.distance_unit ?? ""}`);
  const scheme = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
  const scaling = m.scaling_note ? ` (${m.scaling_note})` : "";
  return `${m.movement}${scheme}${scaling}`;
}

export interface BlockRow {
  id: string;
  program_workout_id?: string;
  block_type: string;
  block_label: string | null;
  block_scheme: string | null;
  time_cap_seconds: number | null;
  /** The purpose line the athlete sees on the card. */
  stimulus_note?: string | null;
  /** What the plan said this block is for (save-program-v3 buildBlockIntent). */
  block_intent?: Record<string, unknown> | null;
}

/** What the plan said a block is for, on one line. "" when it said nothing.
 *  Reads only what the planner and composer stated; nothing is inferred. */
export function planLine(b: BlockRow): string {
  const bi = (b.block_intent ?? {}) as Record<string, unknown>;
  const bits: string[] = [];
  const skills = Array.isArray(bi.skills) ? (bi.skills as unknown[]).filter((x) => typeof x === "string") : [];
  if (skills.length) bits.push(`skills: ${skills.join(" + ")}`);
  const focus = typeof bi.focus === "string" ? bi.focus.trim() : "";
  // A metcon's plan is its time domain. A month planned before 2026-11-27
  // stored a longer line ("long · build, sustained · aerobic_capacity"): only
  // its first part, the time domain, is passed on.
  if (focus) bits.push(b.block_type === "metcon" ? `time domain: ${focus.split("·")[0].trim()}` : focus);
  const scheme = typeof bi.scheme === "string" ? bi.scheme.trim() : "";
  if (scheme) bits.push(scheme);
  // The minutes the plan gave this block (a metcon has none: its length is
  // its time domain). Absent on a day planned without a session length.
  const minutes = typeof bi.target_minutes === "number" && bi.target_minutes > 0 ? bi.target_minutes : null;
  if (minutes != null) bits.push(`planned ${minutes} min`);
  return bits.join(" · ");
}

/** One block as text: its name, header, what the plan said it is for, the
 *  purpose line the athlete sees, then its movements. Pure. */
export function formatBlock(b: BlockRow, movements: MovementRow[]): string {
  const lines: string[] = [];
  lines.push(BLOCK_DISPLAY[b.block_type] ?? b.block_type);
  const header: string[] = [];
  if (b.block_label) header.push(b.block_label);
  if (b.block_scheme) header.push(b.block_scheme);
  if (b.time_cap_seconds) header.push(`cap ${Math.round(b.time_cap_seconds / 60)} min`);
  if (header.length) lines.push(header.join(" — "));
  const plan = planLine(b);
  if (plan) lines.push(`Plan: ${plan}`);
  // The purpose line is what the athlete reads under the workout. The coach
  // was not given it and could contradict what is printed on their screen.
  const purpose = (b.stimulus_note ?? "").trim();
  if (purpose) lines.push(`Purpose (shown to the athlete): ${purpose}`);
  // block_notes is the writer's working, not shown to the athlete or the coach.
  for (const m of movements) lines.push(formatMovement(m));
  return lines.join("\n");
}

/**
 * Build a prose representation of a v3 program day from its structured rows.
 * Returns null when the workout has no v3 blocks (caller should fall back to
 * program_workouts.workout_text for v1/v2).
 */
export async function reassembleV3WorkoutText(
  supa: SupabaseClient,
  workoutId: string,
): Promise<string | null> {
  const days = await reassembleV3Days(supa, [workoutId]);
  return days.get(workoutId) ?? null;
}

/** Pure: each day's text from its saved blocks and their movements (both in
 *  sort order). Days with no v3 blocks are absent. */
export function v3DaysFromRows(blocks: BlockRow[], movements: MovementRow[]): Map<string, string> {
  const out = new Map<string, string>();
  if (blocks.length === 0) return out;
  const movsByBlock = new Map<string, MovementRow[]>();
  for (const m of movements) {
    const arr = movsByBlock.get(m.block_id) ?? [];
    arr.push(m);
    movsByBlock.set(m.block_id, arr);
  }
  const sectionsByDay = new Map<string, string[]>();
  for (const b of blocks) {
    const arr = sectionsByDay.get(b.program_workout_id!) ?? [];
    arr.push(formatBlock(b, movsByBlock.get(b.id) ?? []));
    sectionsByDay.set(b.program_workout_id!, arr);
  }
  for (const [id, sections] of sectionsByDay) out.set(id, sections.join("\n\n"));
  return out;
}

/** The same, for many days. The rows are read by member-record.ts; a read
 *  that fails reads as no days. */
export async function reassembleV3Days(
  supa: SupabaseClient,
  workoutIds: string[],
): Promise<Map<string, string>> {
  if (workoutIds.length === 0) return new Map();
  try {
    const rows = await pullDayBlocks(supa, workoutIds, BLOCK_COLUMNS, MOVEMENT_COLUMNS);
    return v3DaysFromRows(rows.blocks as BlockRow[], rows.movements as MovementRow[]);
  } catch {
    return new Map();
  }
}

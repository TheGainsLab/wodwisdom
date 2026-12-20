// Reassemble a v3 program day (program_blocks_v2 + program_movements_v2) into
// a readable prose block of text for LLM context. v3 programs leave
// program_workouts.workout_text NULL — the structure lives in the typed
// tables — so any surface that needs the workout as text (AI Coach chat,
// future surfaces) must rebuild it from the structured rows at request time.
// Reading live means the text always reflects the latest edits.
//
// Format mirrors workout-review's inline v3 fallback so coaching prose is
// consistent across surfaces.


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
  /** The profile lift that percentage is of, saved since 2026-12-20 (D98). */
  load_lift?: string | null;
  /** The machine a cardio movement is done on, when one was set. */
  cardio_modality?: string | null;
  sort_order: number;
}

/** Every column formatMovement reads. ONE list, used by every query here: the
 *  day chat's query used to leave out cal_scheme, max_effort and
 *  distance_scheme, so a "21-15-9 cal" or "max effort" line read wrong. */
// ONE list each (2026-12-07): every column any AI reader uses, the coach's
// text and the program writers' alike. The member record reads the program's
// blocks and movements with these and nothing else reads them for an AI.
export const MOVEMENT_COLUMNS =
  "block_id, movement, sets, reps, rep_scheme, calories, cal_scheme, max_effort, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, load_lift, cardio_modality, counts_toward, sort_order";
export const BLOCK_COLUMNS =
  "id, program_workout_id, block_type, block_label, block_scheme, scheme_format, time_cap_seconds, stimulus_note, block_intent, block_notes, cardio_modality, sort_order";

/** Varying scheme → "21-15-9"; uniform → "3×250"; null when unusable. */
function schemeLabel(scheme: number[] | null | undefined): string | null {
  if (!Array.isArray(scheme) || scheme.length === 0) return null;
  const valid = scheme.filter((n) => typeof n === "number" && n > 0);
  if (valid.length === 0) return null;
  if (valid.length === 1) return String(valid[0]);
  return valid.every((n) => n === valid[0]) ? `${valid.length}×${valid[0]}` : valid.join("-");
}

/** One movement on one line, as every reader of a written day is shown it.
 *  Every value saved on the row is on the line (2026-12-09): the program
 *  writers read this text and nothing else about a written day. */
export function formatMovement(m: MovementRow): string {
  const parts: string[] = [];
  const arr: number[] | null = Array.isArray(m.rep_scheme) ? m.rep_scheme : null;
  const calScheme: number[] | null = Array.isArray(m.cal_scheme) && m.cal_scheme.length > 0 ? m.cal_scheme : null;
  const calLabel = schemeLabel(m.cal_scheme);
  // Which of the row's set count and reps the first part already says.
  let setsSaid = false;
  let repsSaid = false;
  if (m.max_effort === true) {
    // "As many as possible in the remaining window" — the clock caps it.
    parts.push("max effort in remaining time");
  } else if (calLabel != null) {
    parts.push(`${calLabel} cal`);
    setsSaid = calScheme!.length === m.sets;
  } else if (m.calories != null) {
    // Per-round calories; sets carries the rounds ("4×15 cal").
    parts.push(m.sets != null ? `${m.sets}×${m.calories} cal` : `${m.calories} cal`);
    setsSaid = true;
  } else if (arr && arr.length > 1 && !arr.every((n) => n === arr[0])) {
    parts.push(`${arr.join("-")} reps`);
    setsSaid = arr.length === m.sets;
    repsSaid = true;
  } else if (arr && arr.length > 1) {
    parts.push(`${arr.length}×${arr[0]}`);
    setsSaid = arr.length === m.sets;
    repsSaid = true;
  } else if (m.sets != null && m.reps != null) {
    parts.push(`${m.sets}×${m.reps}`);
    setsSaid = true;
    repsSaid = true;
  } else if (m.sets != null) {
    parts.push(`${m.sets} sets`);
    setsSaid = true;
  } else if (m.reps != null) {
    parts.push(`${m.reps} reps`);
    repsSaid = true;
  }
  if (m.sets != null && !setsSaid) parts.push(`${m.sets} sets`);
  if (!repsSaid && arr && arr.length > 0) parts.push(`${arr.join("-")} reps`);
  else if (!repsSaid && m.reps != null) parts.push(`${m.reps} reps`);
  // The unit is the one saved on the row. None is written when none was saved
  // (until 2026-12-09 this line wrote "lbs" for a weight with no unit).
  if (m.weight != null) parts.push(`${m.weight}${m.weight_unit ?? ""}`);
  else if (m.weight_unit != null) parts.push(`weight unit ${m.weight_unit}`);
  // Which lift's max, when it is saved: an accessory or a metcon barbell is a
  // percentage of ANOTHER lift's max, and "of max" alone would not say whose.
  if (typeof m.target_pct_1rm === "number" && m.target_pct_1rm > 0) parts.push(`${m.target_pct_1rm}% of ${m.load_lift ? `${m.load_lift.replace(/_/g, " ")} max` : "max"}`);
  if (m.rpe != null) parts.push(`RPE ${m.rpe}`);
  if (m.time_seconds != null) parts.push(`${m.time_seconds}s`);
  const distLabel = schemeLabel(m.distance_scheme);
  if (distLabel != null) parts.push(`${distLabel}${m.distance_unit ?? ""}`);
  else if (m.distance != null) parts.push(`${m.sets != null && m.sets > 1 && m.calories == null && m.reps == null && m.rep_scheme == null ? `${m.sets}×` : ""}${m.distance}${m.distance_unit ?? ""}`);
  else if (m.distance_unit != null) parts.push(`distance unit ${m.distance_unit}`);
  if (m.cardio_modality != null) parts.push(`machine: ${m.cardio_modality}`);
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
  /** The writer's own working note on the block. Not shown to the athlete. */
  block_notes?: string | null;
  /** The machine a cardio block is done on, when one was set. */
  cardio_modality?: string | null;
}

/** A saved value as plain words: every key that holds something, in the
 *  order saved, with its value. Nothing is left out and nothing is added. */
function plainWords(v: unknown): string {
  if (Array.isArray(v)) return v.map(plainWords).join(v.some((x) => x != null && typeof x === "object") ? " | " : ", ");
  if (v != null && typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x != null)
      .map(([k, x]) => `${k.replace(/_/g, " ")}${x != null && typeof x === "object" ? ":" : ""} ${plainWords(x)}`)
      .join("; ");
  }
  return String(v);
}

/** A time cap as written: whole minutes, and the seconds over when there are any. */
function capText(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `cap ${min} min${sec ? ` ${sec} s` : ""}`;
}

/** The minutes the plan gave a block; null when it gave none. */
export function plannedMinutes(b: BlockRow): number | null {
  const bi = (b.block_intent ?? {}) as Record<string, unknown>;
  return typeof bi.target_minutes === "number" && bi.target_minutes > 0 ? bi.target_minutes : null;
}

/** A day's planned minutes added up here, so no reader adds them (owner,
 *  2026-12-18). Only blocks the plan gave minutes to are in it: a metcon has
 *  none, its length is its time domain, and a range is not turned into one
 *  number. "" when no block of the day has planned minutes. */
export function plannedTotalLine(blocks: BlockRow[]): string {
  const timed = blocks.map(plannedMinutes).filter((m): m is number => m != null);
  if (timed.length === 0) return "";
  const total = timed.reduce((a, b) => a + b, 0);
  const without = blocks.length - timed.length;
  return `PLANNED TOTAL: ${total} min across the ${timed.length} block${timed.length === 1 ? "" : "s"} the plan gave minutes to` +
    (without > 0 ? `; ${without} block${without === 1 ? " has" : "s have"} no planned minutes and ${without === 1 ? "is" : "are"} not in it.` : ".");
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
  const minutes = plannedMinutes(b);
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
  if (b.time_cap_seconds) header.push(capText(b.time_cap_seconds));
  if (header.length) lines.push(header.join(" — "));
  const plan = planLine(b);
  if (plan) lines.push(`Plan: ${plan}`);
  // The purpose line is what the athlete reads under the workout. The coach
  // was not given it and could contradict what is printed on their screen.
  const purpose = (b.stimulus_note ?? "").trim();
  if (purpose) lines.push(`Purpose (shown to the athlete): ${purpose}`);
  if (b.cardio_modality != null) lines.push(`Machine: ${b.cardio_modality}`);
  // The writer's working note. The athlete is not shown it. A metcon's note
  // is the same words as its purpose line (place-metcons.ts): those are
  // written once, above.
  const note = (b.block_notes ?? "").trim();
  if (note && note !== purpose) lines.push(`Writer's working note (not shown to the athlete): ${note}`);
  for (const m of movements) lines.push(formatMovement(m));
  return lines.join("\n");
}

/** Pure: one block as one line: its name, its heading, then its movements,
 *  in the same words formatBlock writes them. No purpose line and no note. */
export function blockAsOneLine(b: BlockRow, movements: MovementRow[]): string {
  const header: string[] = [];
  if (b.block_label) header.push(b.block_label);
  if (b.block_scheme) header.push(b.block_scheme);
  if (b.time_cap_seconds) header.push(capText(b.time_cap_seconds));
  const body = [...(header.length ? [header.join(" — ")] : []), ...movements.map(formatMovement)].join("; ");
  return `${BLOCK_DISPLAY[b.block_type] ?? b.block_type}${body ? `: ${body}` : ""}`.replace(/\s+/g, " ");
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
  const blocksByDay = new Map<string, BlockRow[]>();
  for (const b of blocks) {
    const arr = sectionsByDay.get(b.program_workout_id!) ?? [];
    arr.push(formatBlock(b, movsByBlock.get(b.id) ?? []));
    sectionsByDay.set(b.program_workout_id!, arr);
    blocksByDay.set(b.program_workout_id!, [...(blocksByDay.get(b.program_workout_id!) ?? []), b]);
  }
  for (const [id, sections] of sectionsByDay) {
    const total = plannedTotalLine(blocksByDay.get(id) ?? []);
    out.set(id, [...sections, ...(total ? [total] : [])].join("\n\n"));
  }
  return out;
}


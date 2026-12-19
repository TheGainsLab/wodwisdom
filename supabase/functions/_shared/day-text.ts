/**
 * day-text.ts — a written program day as plain text, and a written block's
 * label and text, as they are stored with a log. Pure.
 *
 * THE RULE (owner, 2026-12-16): the page shows and collects; it works nothing
 * out. Until this file the day page built the day's text in the browser and
 * sent it with every save, with each block's label, scheme and time cap, and
 * the save stored what it was sent. The save now reads the written day and
 * builds these itself (save-workout-block).
 *
 * Decision (owner, 2026-12-16): the stored text keeps the wording members
 * see today. It is not the text written for the AI (v3-workout-prose.ts),
 * which carries the writer's working notes.
 *
 * One difference from the page: a written weight with no unit of its own was
 * printed as "lbs" by the page. Here it takes the member's unit (owner,
 * 2026-12-16: the unit is what the profile says).
 */

export interface DayTextMovement {
  movement: string;
  sets?: number | null;
  reps?: number | null;
  rep_scheme?: number[] | null;
  cal_scheme?: number[] | null;
  calories?: number | null;
  max_effort?: boolean | null;
  weight?: number | null;
  weight_unit?: string | null;
  rpe?: number | null;
  time_seconds?: number | null;
  distance?: number | null;
  distance_scheme?: number[] | null;
  distance_unit?: string | null;
  scaling_note?: string | null;
}
export interface DayTextBlock {
  block_type: string | null;
  block_label?: string | null;
  block_scheme?: string | null;
  time_cap_seconds?: number | null;
  /** In page order. */
  movements: readonly DayTextMovement[];
}

/** The name a block type goes by on the page. */
const BLOCK_DISPLAY: Record<string, string> = {
  "warm-up": "Warm-up",
  "mobility": "Mobility",
  "skills": "Skills",
  "strength": "Strength",
  "accessory": "Accessory",
  "metcon": "Metcon",
  "cardio": "Cardio",
  "active-recovery": "Recovery",
  "cool-down": "Cool down",
  "other": "Other",
};

/** 2400 → "40 min", 90 → "1:30", 30 → "30s". */
function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Varying scheme → "21-15-9"; uniform → "3×250"; null when unusable. */
function schemeLabel(scheme: number[] | null | undefined): string | null {
  if (!Array.isArray(scheme) || scheme.length === 0) return null;
  const valid = scheme.filter((n) => typeof n === "number" && n > 0);
  if (valid.length === 0) return null;
  if (valid.length === 1) return String(valid[0]);
  return valid.every((n) => n === valid[0]) ? `${valid.length}×${valid[0]}` : valid.join("-");
}

function formatRepPrescription(m: DayTextMovement): string | null {
  if (m.max_effort === true) return "Max effort";
  const calLabel = schemeLabel(m.cal_scheme);
  if (calLabel != null) return `${calLabel} cal`;
  if (m.calories != null && m.calories > 0) {
    return m.sets != null && m.sets > 1 ? `${m.sets}×${m.calories} cal` : `${m.calories} cal`;
  }
  const arr = Array.isArray(m.rep_scheme) ? m.rep_scheme : null;
  if (arr && arr.length > 1) {
    const allEqual = arr.every((n) => n === arr[0]);
    if (!allEqual) return `${arr.join("-")} reps`;
    if (m.sets != null && m.sets === arr.length) return `${m.sets}×${arr[0]}`;
    return `${arr.length}×${arr[0]}`;
  }
  if (m.sets != null && m.reps != null) return `${m.sets}×${m.reps}`;
  if (m.sets != null) return `${m.sets} ${m.sets === 1 ? "set" : "sets"}`;
  if (m.reps != null) return `${m.reps} ${m.reps === 1 ? "rep" : "reps"}`;
  return null;
}

function formatDistance(m: DayTextMovement): string {
  const scheme = schemeLabel(m.distance_scheme);
  if (scheme != null) return `${scheme}${m.distance_unit ?? ""}`;
  const rounds = m.sets != null && m.sets > 1 ? `${m.sets}×` : "";
  return `${rounds}${m.distance}${m.distance_unit ?? ""}`;
}

/** One written movement as the stored text has it: "Back Squat — 5×5 · 225lbs". */
export function movementLine(m: DayTextMovement, units: "lbs" | "kg"): string {
  const parts: string[] = [];
  // A distance movement's work is its distance; reps mean nothing there.
  const hasDistance = m.distance != null || (Array.isArray(m.distance_scheme) && m.distance_scheme.length > 0);
  if (!hasDistance) {
    const repStr = formatRepPrescription(m);
    if (repStr) parts.push(repStr);
  }
  if (m.weight != null) parts.push(`${m.weight}${m.weight_unit ?? units}`);
  if (m.rpe != null) parts.push(`RPE ${m.rpe}`);
  if (m.time_seconds != null) parts.push(formatDuration(m.time_seconds));
  if (hasDistance) parts.push(formatDistance(m));
  const scheme = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
  const scaling = m.scaling_note ? ` (${m.scaling_note})` : "";
  return `${m.movement}${scheme}${scaling}`;
}

/** A block's header as the stored text has it: its label, its scheme, its cap. */
export function blockHeaderParts(b: Pick<DayTextBlock, "block_label" | "block_scheme" | "time_cap_seconds">): string[] {
  const header: string[] = [];
  if (b.block_label) header.push(b.block_label);
  if (b.block_scheme) header.push(b.block_scheme);
  // The cap is left out when the scheme already states the length (AMRAP/EMOM).
  if (b.time_cap_seconds && !/\b(amrap|emom)\b/i.test(b.block_scheme ?? "")) header.push(`cap ${Math.round(b.time_cap_seconds / 60)} min`);
  return header;
}

/** The written day as plain text: one section per block, in page order.
 *  `units` is the member's unit, for a written weight that has none. */
export function dayText(blocks: readonly DayTextBlock[], units: "lbs" | "kg"): string {
  const sections: string[] = [];
  for (const b of blocks) {
    const type = b.block_type ?? "other";
    const header = blockHeaderParts(b);
    const lines = [`${BLOCK_DISPLAY[type] ?? type}:${header.length ? " " + header.join(" — ") : ""}`];
    for (const m of b.movements) lines.push(`  ${movementLine(m, units)}`);
    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n");
}

/** The label a saved block carries: the written one, or the kind's name where
 *  none is written (what the page's logger sent). */
export function writtenBlockLabel(b: Pick<DayTextBlock, "block_type" | "block_label">): string | null {
  const own = b.block_label?.trim();
  if (own) return own;
  const type = b.block_type ?? "";
  return ({ strength: "Strength", skills: "Skills", accessory: "Accessory", metcon: "Metcon", cardio: "Cardio" } as Record<string, string>)[type] ?? null;
}

/** The text a saved block carries: its written scheme, else its label. */
export function writtenBlockText(b: Pick<DayTextBlock, "block_label" | "block_scheme">): string {
  return (b.block_scheme || b.block_label || "").trim();
}

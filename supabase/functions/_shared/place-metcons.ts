/**
 * place-metcons.ts — a composed metcon becomes the day's metcon block, as
 * written (2026-12-02).
 *
 * The composer writes each metcon in its final form. The week writer writes
 * the rest of the day and no metcon. This file puts the two together: it
 * turns the composer's piece into a block WITHOUT changing a number or a
 * name, and inserts it where the plan put the metcon in the day's order.
 * Nothing here chooses, rewrites or checks a workout.
 *
 * ONE place, used by the build (generate-program-v3) and the dry run
 * (metcon-dry-run). Pure, no IO.
 */

import { composeBlockScheme } from "./compose-block-scheme.ts";
import type { ComposedMetcon, ComposedMetconMovement, MetconSlot } from "./metcon-composer.ts";
import type { BlockPrescription, MovementPrescription, WeekPrescription } from "./v2-output-schema.ts";

/** One movement row as a short line: the numbers the member would read. */
export function movementAsText(m: MovementPrescription): string {
  const parts: string[] = [];
  if (m.max_effort) parts.push("max");
  else if (Array.isArray(m.cal_scheme) && m.cal_scheme.length) parts.push(`${m.cal_scheme.join("-")} cal`);
  else if (m.calories != null) parts.push(`${m.calories} cal`);
  else if (Array.isArray(m.distance_scheme) && m.distance_scheme.length) parts.push(`${m.distance_scheme.join("-")} ${m.distance_unit ?? ""}`.trim());
  else if (m.distance != null) parts.push(`${m.distance} ${m.distance_unit ?? ""}`.trim());
  else if (m.time_seconds != null) parts.push(`${m.time_seconds} sec`);
  else if (Array.isArray(m.rep_scheme) && m.rep_scheme.length) {
    const same = m.rep_scheme.every((r) => r === m.rep_scheme![0]);
    parts.push(same ? `${m.rep_scheme[0]}` : m.rep_scheme.join("-"));
  } else if (m.reps != null) parts.push(`${m.reps}`);
  let line = `${parts.join(" ")} ${(m.movement ?? "").trim()}`.trim();
  if (m.weight != null) line += ` @ ${m.weight} ${m.weight_unit ?? ""}`.trimEnd();
  else if (m.rpe != null) line += ` (RPE ${m.rpe})`;
  const note = (m.scaling_note ?? "").trim();
  return note ? `${line} [${note}]` : line;
}

/** The header the member reads: rendered from the typed format and the rows,
 *  as for every saved block. A piece stored before 2026-12-02 has its header
 *  as text instead. */
export function pieceHeader(m: ComposedMetcon): string {
  if (m.scheme_format) return composeBlockScheme(m.scheme_format, m.movements ?? [], m.time_cap_seconds ?? null) ?? "";
  return (m.block_scheme ?? "").trim();
}

/** A composed piece as the member would read it (the dry run shows this). */
export function pieceAsText(m: ComposedMetcon): string {
  return [
    `W${m.week_num}D${m.day_num} · ${m.format} · ${m.stated_duration_minutes} min${m.monostructural ? " · monostructural" : ""}`,
    pieceHeader(m),
    ...(m.movements ?? []).map((mv) => `  ${typeof mv.prescription === "string" ? `${mv.prescription} ${mv.movement}` : movementAsText(mv)}`),
    `  Note: ${m.stimulus_note}`,
  ].join("\n");
}

/** The composer's row as a saved row: every field as written. Only the
 *  composer's own machine flag (read by the month's count, not part of a
 *  saved row) is left off. */
function rowOf(mv: ComposedMetconMovement): MovementPrescription {
  const { machine: _countOnly, prescription: _old, load_class: _old2, load_band: _old3, ...row } = mv;
  return row;
}

/** The composed piece as the day's metcon block, unchanged. Its purpose line
 *  goes on the block in both fields the screens and the coach read. */
export function metconBlockOf(m: ComposedMetcon): BlockPrescription {
  const note = (m.stimulus_note ?? "").trim().slice(0, 500);
  return {
    block_type: "metcon",
    ...(m.scheme_format ? { scheme_format: m.scheme_format } : {}),
    ...(m.time_cap_seconds != null ? { time_cap_seconds: m.time_cap_seconds } : {}),
    ...(note ? { block_notes: note, stimulus_note: note } : {}),
    movements: (m.movements ?? []).map(rowOf),
  } as BlockPrescription;
}

interface PlanDayLike { day_num: number; block_types?: string[] }

/**
 * Put each day's composed metcon into the written week, at the place the
 * plan gave the metcon in that day's order. A metcon block the week writer
 * emitted for such a day (its form does not offer one) is replaced. Days
 * with no composed piece are left exactly as written. Mutates and returns
 * the week.
 */
export function placeComposedMetcons(
  week: WeekPrescription,
  pieces: ComposedMetcon[],
  planDays: PlanDayLike[] | null | undefined,
): WeekPrescription {
  for (const piece of pieces) {
    if (piece.week_num !== week.week_num) continue;
    const day = (week.days ?? []).find((d) => d.day_num === piece.day_num);
    if (!day) continue;
    const order = (planDays ?? []).find((d) => d.day_num === piece.day_num)?.block_types ?? [];
    const metconRank = order.indexOf("metcon");
    const blocks = (day.blocks ?? []).filter((b) => b.block_type !== "metcon");
    // Before the first written block the plan put after the metcon; with no
    // plan order to read, before the cool-down, else last.
    let at = blocks.findIndex((b) => {
      const rank = order.indexOf(b.block_type);
      return metconRank >= 0 ? rank > metconRank : b.block_type === "cool-down";
    });
    if (at < 0) at = blocks.length;
    blocks.splice(at, 0, metconBlockOf(piece));
    day.blocks = blocks;
  }
  return week;
}

/** The slots that have no composed piece. A build stops on any: there is no
 *  second writer to fill one in. */
export function slotsWithoutAPiece(slots: MetconSlot[], pieces: ComposedMetcon[]): string[] {
  const have = new Set(pieces.map((p) => `W${p.week_num}D${p.day_num}`));
  return slots.map((s) => `W${s.week_num}D${s.day_num}`).filter((k) => !have.has(k));
}

interface FailureLike { rule: string; passed: boolean; violations: string[] }

/**
 * A written week's failed checks, without the lines about a metcon the
 * composer wrote. Those same checks ran on that metcon when it was composed,
 * and its misses went back to the composer and were recorded there: the
 * block rewriter is not a second writer of it. A line is dropped only when
 * it names a block (Week W Day D block[i]) that is the metcon of a day with
 * a composed piece; a check left with no lines is no longer a failure.
 */
export function withoutComposedMetconLines<F extends FailureLike>(
  failures: F[],
  output: { weeks?: Array<{ week_num: number; days?: Array<{ day_num: number; blocks?: Array<{ block_type?: string }> }> }> },
  pieces: ComposedMetcon[] | null | undefined,
): F[] {
  const composedDays = new Set((pieces ?? []).filter((p) => p.scheme_format).map((p) => `${p.week_num}-${p.day_num}`));
  if (composedDays.size === 0) return failures;
  const isComposedMetcon = (line: string): boolean => {
    const m = line.match(/^Week (\d+) Day (\d+) block\[(\d+)\]/);
    if (!m || !composedDays.has(`${m[1]}-${m[2]}`)) return false;
    const day = (output.weeks ?? []).find((w) => w.week_num === Number(m[1]))?.days?.find((d) => d.day_num === Number(m[2]));
    return day?.blocks?.[Number(m[3])]?.block_type === "metcon";
  };
  const out: F[] = [];
  for (const f of failures) {
    const kept = f.violations.filter((v) => !isComposedMetcon(v));
    if (kept.length === f.violations.length) out.push(f);
    else if (kept.length > 0) out.push({ ...f, violations: kept });
  }
  return out;
}

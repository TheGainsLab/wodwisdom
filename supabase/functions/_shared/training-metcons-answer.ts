/**
 * The Training Log's Metcons tab, worked out once (stage 4d-1).
 *
 * For every metcon the member logged: how many, how many as written (Rx),
 * the watts per kilo and its average, the power-against-duration bars, the
 * rollup by time domain, and the history list with every score.
 *
 * No percentile, performance grid, skill cost or heat map: a program metcon
 * is not given a percentile (owner, 2026-12-17: benchmarks are the
 * competition service's job; a member's own score and power are what the
 * app keeps). Percentiles stored by older versions are not read.
 *
 * Rules (owner, 2026-12-17):
 *   - every session is read;
 *   - a metcon counts when something was done in it (a result, an Rx tap or
 *     an effort number: day-trained-rule.ts). A saved block with none of
 *     these is not a completed metcon;
 *   - a metcon counts on the date the block was done;
 *   - watts per kilo is the stored figure, worked out at the save from the
 *     bodyweight on file then;
 *   - duration is the stored work time, and for a result saved before work
 *     time was stored, joules over watts;
 *   - a movement line marked not done is left out;
 *   - a figure worked out on the default bodyweight is marked (stage 4d-2);
 *     none is since 2026-12-20: with no bodyweight on file no power is stored;
 *   - a metcon with no power carries the line that says why.
 * Scaled results stay in every figure, with the Rx count shown beside the
 * total. A capped result counts as completed.
 *
 * Pure: no database.
 */

import { blockHasWork, TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";

export type MetconDomain = "short" | "medium" | "long";
const DOMAINS: readonly MetconDomain[] = ["short", "medium", "long"];

export interface MetconLog { id: string; workout_date: string; status: string | null }
export interface MetconBlock {
  id: string; log_id: string; block_label: string | null; block_text: string | null; score: string | null;
  rx: boolean | null; rpe: number | null; capped: boolean | null; time_domain: string | null;
  avg_power_watts: number | string | null; avg_w_per_kg: number | string | null; joules: number | string | null;
  work_seconds: number | string | null; notes: string | null; performed_date: string | null; sort_order: number | null;
  body_mass_was_default?: boolean | null;
  /** Why no power was stored at the save (metcon-workcalc.ts); null when
   *  power was stored, or the save predates the reason being kept. */
  power_skip_reason?: string | null;
}
/** One logged movement line of a metcon (a line marked not done is not read). */
export interface MetconLine { id: string; block_id: string | null; movement: string | null; faults_observed: string[] | null; sort_order: number | null }

export interface MetconItem {
  id: string;
  date: string;
  label: string | null;
  text: string;
  score: string | null;
  rx: boolean;
  capped: boolean;
  time_domain: string | null;
  /** Watts per kilo as stored at the save. */
  wkg: number | null;
  /** True when that figure used the service's default bodyweight (84 kg
   *  men, 64 kg women) because none was on file at the save. */
  default_bodyweight: boolean;
  /** With no power: the one line that tells the member why, from the reason
   *  stored at the save. Null with power, or with no reason stored. */
  power_note: string | null;
  work_seconds: number | null;
  notes: string | null;
  faults: Array<{ movement: string; faults: string[] }>;
}

export interface MetconsAnswer {
  completed: number;
  rx: number;
  with_power: number;
  avg_wkg: number | null;
  /** The highest W/kg among the bars; null with none. */
  peak_wkg: number | null;
  /** Shortest first. */
  bars: Array<{ id: string; duration_seconds: number; wkg: number; bucket: string | null }>;
  buckets: Array<{ bucket: MetconDomain; n: number; nWithPower: number; avgWkg: number | null }>;
  /** Newest first. */
  history: MetconItem[];
}

/** The member's line for each stored reason a metcon has no power (owner,
 *  2026-12-20: no power is stored without a bodyweight on file, and none
 *  where code cannot read the workout's saved format; the member is told
 *  why). One wording, used by every consumer. */
const FORMAT_NOTE = "No power: this workout's format is not one power is worked out for.";
const POWER_NOTES: Record<string, string> = {
  no_bodyweight: "No power: add your bodyweight to your profile.",
  no_gender: "No power: add your gender to your profile.",
  capped: "No power: the workout was capped.",
  no_saved_format: FORMAT_NOTE,
  format_not_covered: FORMAT_NOTE,
  not_read: FORMAT_NOTE,
  unsure: FORMAT_NOTE,
};
const OTHER_NOTE = "No power: it could not be worked out for this workout.";
export function powerNote(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return POWER_NOTES[reason] ?? OTHER_NOTE;
}

/** The line above the member's metcons when their profile lacks what power
 *  needs; null when both are on file. */
export function powerNotice(profile: { bodyweight: boolean; gender: boolean }): string | null {
  if (!profile.bodyweight && !profile.gender) return "Add your bodyweight and gender to your profile: power is not worked out without them.";
  if (!profile.bodyweight) return "Add your bodyweight to your profile: power is not worked out without it.";
  if (!profile.gender) return "Add your gender to your profile: power is not worked out without it.";
  return null;
}

const num = (v: number | string | null | undefined): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const positive = (v: number | string | null | undefined): number | null => {
  const n = num(v);
  return n != null && n > 0 ? n : null;
};
const mean = (xs: number[]): number | null => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function metconsAnswer(input: {
  logs: readonly MetconLog[];
  blocks: readonly MetconBlock[];
  lines: readonly MetconLine[];
}): MetconsAnswer {
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const logById = new Map(input.logs.filter((l) => statuses.includes(l.status ?? "")).map((l) => [l.id, l]));

  const linesOf = new Map<string, MetconLine[]>();
  for (const l of input.lines) {
    if (!l.block_id) continue;
    const list = linesOf.get(l.block_id) ?? [];
    list.push(l);
    linesOf.set(l.block_id, list);
  }

  const done: Array<{ item: MetconItem; block: MetconBlock }> = [];
  for (const b of input.blocks) {
    const log = logById.get(b.log_id);
    if (!log) continue;
    if (!blockHasWork({ block_type: "metcon", score: b.score, sets_logged: 0, rx: b.rx, rpe: b.rpe })) continue;
    const lines = (linesOf.get(b.id) ?? []).slice().sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0) || byText(x.id, y.id));
    done.push({
      block: b,
      item: {
        id: b.id,
        date: b.performed_date || log.workout_date,
        label: b.block_label,
        text: b.block_text ?? "",
        score: b.score,
        rx: b.rx === true,
        capped: b.capped === true,
        time_domain: b.time_domain,
        wkg: positive(b.avg_w_per_kg),
        default_bodyweight: b.body_mass_was_default === true,
        power_note: positive(b.avg_w_per_kg) == null ? powerNote(b.power_skip_reason) : null,
        work_seconds: positive(b.work_seconds),
        notes: b.notes,
        faults: lines.filter((l) => l.movement && l.faults_observed && l.faults_observed.length > 0)
          .map((l) => ({ movement: l.movement as string, faults: l.faults_observed as string[] })),
      },
    });
  }
  // Newest first; the same date: the later block of the day first, then by id.
  done.sort((a, b) => byText(b.item.date, a.item.date) || (b.block.sort_order ?? 0) - (a.block.sort_order ?? 0) || byText(b.item.id, a.item.id));

  const withPower = done.filter((d) => d.item.wkg != null);

  const bars: MetconsAnswer["bars"] = [];
  for (const d of withPower) {
    const watts = positive(d.block.avg_power_watts);
    const joules = positive(d.block.joules);
    const seconds = d.item.work_seconds ?? (watts != null && joules != null ? joules / watts : null);
    if (seconds == null || !(seconds > 0)) continue;
    bars.push({ id: d.item.id, duration_seconds: seconds, wkg: d.item.wkg as number, bucket: d.item.time_domain });
  }
  bars.sort((a, b) => a.duration_seconds - b.duration_seconds || byText(a.id, b.id));

  const buckets = DOMAINS.map((bucket) => {
    const inBucket = done.filter((d) => d.item.time_domain === bucket);
    const w = inBucket.map((d) => d.item.wkg).filter((x): x is number => x != null);
    return { bucket, n: inBucket.length, nWithPower: w.length, avgWkg: mean(w) };
  });

  return {
    completed: done.length,
    rx: done.filter((d) => d.item.rx).length,
    with_power: withPower.length,
    avg_wkg: mean(withPower.map((d) => d.item.wkg as number)),
    peak_wkg: bars.length > 0 ? Math.max(...bars.map((b) => b.wkg)) : null,
    bars,
    buckets,
    history: done.map((d) => d.item),
  };
}

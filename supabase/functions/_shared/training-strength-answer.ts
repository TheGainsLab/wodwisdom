/**
 * The Training Log's Strength tab, worked out once (stage 4c-3).
 *
 * For a look-back window (30, 90 or 180 days from the member's own date, or
 * everything): the volume and top-set bars across the lift cards, and for
 * each card its days, sets, reps, best set, last date trained, the top set
 * and the estimated one-rep max per day, and the ledger of what was logged.
 *
 * The page used to work all of this out in the browser from the newest 200
 * logs. What is the same: the ten cards, which sets count (strength blocks),
 * days, sets, reps, volume, best set, the ledger's lines. What changed
 * (owner, 2026-12-17):
 *   - every session is read, not the newest 200;
 *   - a set counts on the date its block was done, as on the calendar;
 *   - a set marked not done is not logged work and is left out;
 *   - only sessions that count as training are read (in progress or done);
 *   - the card is read from the set's stored label alone; the older keyword
 *     sorter is gone (every strength set has a label);
 *   - a PR is measured against everything the member has logged on that
 *     card, not against the window, and the first weighted set is not one;
 *   - the estimated one-rep max is the server's one rule
 *     (one-rep-max.ts), not a second formula.
 *
 * Pure: no database.
 */

import { LB_PER_KG } from "./units.ts";
import { TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";
import { liftCountedToward } from "./counts-toward.ts";
import { oneRepMaxEstimate } from "./one-rep-max.ts";
import { shiftDate } from "./training-overview-answer.ts";

const LBS_PER_KG = LB_PER_KG;

export type LiftWindow = "d30" | "d90" | "d180" | "all";
export const LIFT_WINDOWS: readonly LiftWindow[] = ["d30", "d90", "d180", "all"];
const WINDOW_DAYS: Record<LiftWindow, number | null> = { d30: 30, d90: 90, d180: 180, all: null };

/** The lift cards, in the order shown. `profileKey` is the lift on the
 *  profile whose one-rep max the card shows (none for Other Strength). */
export const LIFT_CARDS: ReadonlyArray<{ key: string; name: string; profileKey: string | null }> = [
  { key: "back_squat", name: "Back Squat", profileKey: "back_squat" },
  { key: "deadlift", name: "Deadlift", profileKey: "deadlift" },
  { key: "bench_press", name: "Bench Press", profileKey: "bench_press" },
  { key: "press", name: "Press", profileKey: "press" },
  { key: "front_squat", name: "Front Squat", profileKey: "front_squat" },
  { key: "overhead_squat", name: "Overhead Squat", profileKey: "overhead_squat" },
  { key: "push_press", name: "Push Press", profileKey: "push_press" },
  { key: "snatch", name: "Snatch", profileKey: "snatch" },
  { key: "clean_and_jerk", name: "Clean & Jerk", profileKey: "clean_and_jerk" },
  { key: "other", name: "Other Strength", profileKey: null },
];

/** Profile lift → the card that shows it. The Olympic variations share the
 *  Snatch and Clean & Jerk cards. */
export const LIFT_CARD_OF: Record<string, string> = {
  back_squat: "back_squat",
  front_squat: "front_squat",
  overhead_squat: "overhead_squat",
  deadlift: "deadlift",
  bench_press: "bench_press",
  press: "press",
  push_press: "push_press",
  snatch: "snatch",
  power_snatch: "snatch",
  clean: "clean_and_jerk",
  power_clean: "clean_and_jerk",
  clean_and_jerk: "clean_and_jerk",
  jerk: "clean_and_jerk",
  push_jerk: "clean_and_jerk",
};

/** The card a set belongs on: read from its stored label. A set with no lift
 *  label is Other Strength. */
export function liftCardOf(countsToward: unknown): string {
  const lift = liftCountedToward(countsToward);
  return (lift && LIFT_CARD_OF[lift]) || "other";
}

export interface LiftLog { id: string; workout_date: string; status: string | null }
export interface LiftBlock { id: string; log_id: string; performed_date: string | null; rpe: number | null }
/** One logged set as stored. */
export interface LiftSet {
  id: string;
  log_id: string;
  block_id: string | null;
  movement: string;
  sets: number | null;
  reps: number | null;
  weight: number | null;
  weight_unit: string | null;
  rpe: number | null;
  set_number: number | null;
  reps_completed: number | null;
  hold_seconds: number | null;
  quality: string | null;
  faults_observed: string[] | null;
  sort_order: number | null;
  counts_toward: string | null;
  /** Shown on the Skills ledger. */
  variation?: string | null;
  scaling_note?: string | null;
}

/** One set in the ledger: what the page shows and what its edit box needs. */
export interface LedgerSet {
  id: string;
  log_id: string;
  date: string;
  movement: string;
  weight: number | null;
  weight_unit: string;
  reps: number | null;
  sets: number | null;
  rpe: number | null;
  set_number: number | null;
  reps_completed: number | null;
  hold_seconds: number | null;
  quality: string | null;
  /** Heavier than anything logged on this card before it. */
  pr: boolean;
}
/** One ledger line: a movement on a date. */
export interface LedgerLine {
  date: string;
  movement: string;
  /** "4×4 · 16 reps". */
  summary: string;
  /** The highest effort number given on its sets, or null. */
  effort: number | null;
  faults: string[];
  sets: LedgerSet[];
}
export interface ChartPoint { date: string; bar: number }
export interface StrengthCard {
  key: string;
  name: string;
  /** Dates in the window with a set on this card. */
  days: number;
  sets: number;
  reps: number;
  /** The one-rep max on the profile, in the profile's unit. */
  one_rm: { label: string; value: number; unit: string } | null;
  /** The heaviest set in the window, in the unit it was logged in. */
  best: { weight: number; unit: string; reps: number | null; date: string; pct_of_one_rm: number | null } | null;
  last_trained: string | null;
  /** The estimated one-rep max per day, oldest first, for the small trend
   *  line. Null with fewer than two days, and on Other Strength. */
  trend: number[] | null;
  /** The heaviest set of each day. Null with fewer than two days, and on
   *  Other Strength. */
  top_sets: Array<ChartPoint & { weight: number; unit: string }> | null;
  /** The estimated one-rep max of each day, in the member's unit. */
  est_one_rm: { best: number; latest: number; unit: string; points: Array<ChartPoint & { value: number; is_best: boolean }> } | null;
  /** Newest first. */
  ledger: LedgerLine[];
}
export interface StrengthAnswer {
  window: LiftWindow;
  /** The member's unit as the tab prints it: "lb" or "kg". */
  unit: string;
  /** Weight moved per card (weight × reps), most first. */
  volume: Array<{ key: string; name: string; value: number; unit: string; share: number }>;
  /** Heaviest set per card, heaviest first. */
  top_set: Array<{ key: string; name: string; weight: number; unit: string; share: number }>;
  /** The cards with anything logged in the window, in card order. */
  cards: StrengthCard[];
}

const toLbs = (weight: number, unit: string | null): number => (unit === "kg" ? weight * LBS_PER_KG : weight);
/** A percentage to one decimal place. */
const share = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
/** A chart bar is never shorter than 4%. */
const bar = (part: number, whole: number): number => Math.max(share(part, whole), 4);

interface Dated { set: LiftSet; day: string; blockRpe: number | null }

function ledgerSummary(sets: LiftSet[]): string {
  const counts = sets.map((e) => (e.sets != null && e.sets > 0 ? e.sets : 1));
  const done = sets.map((e) => e.reps_completed ?? e.reps);
  const totSets = counts.reduce((a, b) => a + b, 0);
  const totReps = sets.reduce((sum, _e, i) => sum + counts[i] * (done[i] ?? 0), 0);
  const totHold = sets.reduce((sum, e, i) => sum + counts[i] * (e.hold_seconds ?? 0), 0);
  const uniform = totReps > 0 && done.every((v) => v != null && v === done[0]) ? done[0] : null;
  if (totReps > 0) {
    if (totSets === 1) return `${totReps} reps`;
    return uniform != null ? `${totSets}×${uniform} · ${totReps} reps` : `${totSets} sets · ${totReps} reps`;
  }
  if (totHold > 0) return totSets === 1 ? `${totHold}s hold` : `${totSets} sets · ${totHold}s total`;
  return `${totSets} set${totSets !== 1 ? "s" : ""}`;
}

export function strengthAnswer(input: {
  logs: readonly LiftLog[];
  /** The member's saved strength blocks. */
  blocks: readonly LiftBlock[];
  /** The logged sets of those blocks; a set marked not done left out. */
  sets: readonly LiftSet[];
  /** The one-rep maxes on the profile, in the profile's unit. */
  lifts: Readonly<Record<string, number>>;
  /** The profile's unit. */
  unit: "kg" | "lb";
  window: LiftWindow;
  /** The member's own date today. */
  today: string;
}): StrengthAnswer {
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const logById = new Map(input.logs.filter((l) => statuses.includes(l.status ?? "")).map((l) => [l.id, l]));
  const blockById = new Map(input.blocks.map((b) => [b.id, b]));
  const days = WINDOW_DAYS[input.window];
  const from = days == null ? "" : shiftDate(input.today, -days);
  const toMemberUnit = (lbs: number) => Math.round(input.unit === "kg" ? lbs / LBS_PER_KG : lbs);

  // Every set of a strength block in a session that counts, with the date its
  // block was done on, by card: oldest first.
  const byCard = new Map<string, Dated[]>();
  for (const s of input.sets) {
    const block = s.block_id ? blockById.get(s.block_id) : undefined;
    const log = block ? logById.get(block.log_id) : undefined;
    if (!block || !log) continue;
    const card = liftCardOf(s.counts_toward);
    const list = byCard.get(card) ?? [];
    list.push({ set: s, day: block.performed_date || log.workout_date, blockRpe: block.rpe });
    byCard.set(card, list);
  }
  const oldestFirst = (a: Dated, b: Dated) =>
    a.day.localeCompare(b.day) || (a.set.sort_order ?? 0) - (b.set.sort_order ?? 0) || a.set.id.localeCompare(b.set.id);

  const cards: StrengthCard[] = [];
  const volume: Array<{ key: string; name: string; lbs: number }> = [];
  const top: Array<{ key: string; name: string; weight: number; unit: string; lbs: number }> = [];

  for (const cfg of LIFT_CARDS) {
    const all = (byCard.get(cfg.key) ?? []).sort(oldestFirst);
    // A PR is heavier than every weighted set before it on this card, all
    // time. The first weighted set has nothing before it and is not one.
    const prIds = new Set<string>();
    let runMax = 0;
    for (const d of all) {
      const w = d.set.weight;
      if (w == null || !(w > 0)) continue;
      const lbs = toLbs(w, d.set.weight_unit);
      if (lbs > runMax) {
        if (runMax > 0) prIds.add(d.set.id);
        runMax = lbs;
      }
    }

    const inWindow = all.filter((d) => d.day >= from);
    if (inWindow.length === 0) continue;

    let sets = 0;
    let reps = 0;
    let tonnage = 0;
    let best: { weight: number; unit: string; lbs: number; reps: number | null; date: string } | null = null;
    const topOfDay = new Map<string, { weight: number; unit: string; lbs: number }>();
    const estOfDay = new Map<string, number>();
    for (const d of inWindow) {
      const e = d.set;
      if (e.weight == null || !(e.weight > 0)) continue;
      // A row can stand for several sets ("5x3" saved once).
      const n = e.sets != null && e.sets > 0 ? e.sets : 1;
      const unit = e.weight_unit ?? "lbs";
      const lbs = toLbs(e.weight, e.weight_unit);
      sets += n;
      if (!best || lbs > best.lbs) best = { weight: e.weight, unit, lbs, reps: e.reps ?? null, date: d.day };
      const dayTop = topOfDay.get(d.day);
      if (!dayTop || lbs > dayTop.lbs) topOfDay.set(d.day, { weight: e.weight, unit, lbs });
      if (e.reps != null && e.reps > 0) {
        tonnage += lbs * e.reps * n;
        reps += e.reps * n;
        // Effort moved from the set to the block; the set's own number wins
        // where an older log has one (as in training-summary.ts).
        const est = oneRepMaxEstimate(lbs, e.reps, e.rpe ?? d.blockRpe);
        if (est > (estOfDay.get(d.day) ?? 0)) estOfDay.set(d.day, est);
      }
    }

    const oneRm = cfg.profileKey ? input.lifts[cfg.profileKey] : undefined;
    const oneRmLbs = oneRm != null && oneRm > 0 ? toLbs(oneRm, input.unit) : 0;
    const charted = cfg.key !== "other";
    const tops = [...topOfDay].map(([date, v]) => ({ date, ...v })).sort((a, b) => a.date.localeCompare(b.date));
    const ests = [...estOfDay].map(([date, lbs]) => ({ date, lbs })).sort((a, b) => a.date.localeCompare(b.date));
    const maxTop = tops.reduce((m, s) => Math.max(m, s.lbs), 0);
    const maxEst = ests.reduce((m, s) => Math.max(m, s.lbs), 0);

    // The ledger: newest first, one line per date and movement.
    const newestFirst = inWindow.slice().sort((a, b) => oldestFirst(b, a));
    const groups: Array<{ date: string; movement: string; sets: Dated[] }> = [];
    for (const d of newestFirst) {
      const last = groups[groups.length - 1];
      if (last && last.date === d.day && last.movement === d.set.movement) last.sets.push(d);
      else groups.push({ date: d.day, movement: d.set.movement, sets: [d] });
    }
    const ledger: LedgerLine[] = groups.map((g) => {
      const effort = g.sets.reduce((m, d) => (d.set.rpe != null && d.set.rpe > m ? d.set.rpe : m), 0);
      return {
        date: g.date,
        movement: g.movement,
        summary: ledgerSummary(g.sets.map((d) => d.set)),
        effort: effort > 0 ? effort : null,
        faults: [...new Set(g.sets.flatMap((d) => d.set.faults_observed ?? []))],
        sets: g.sets.map((d) => ({
          id: d.set.id, log_id: d.set.log_id, date: d.day, movement: d.set.movement,
          weight: d.set.weight, weight_unit: d.set.weight_unit ?? "lbs", reps: d.set.reps, sets: d.set.sets, rpe: d.set.rpe,
          set_number: d.set.set_number, reps_completed: d.set.reps_completed, hold_seconds: d.set.hold_seconds, quality: d.set.quality,
          pr: prIds.has(d.set.id),
        })),
      };
    });

    cards.push({
      key: cfg.key,
      name: cfg.name,
      days: new Set(inWindow.map((d) => d.day)).size,
      sets,
      reps,
      one_rm: oneRm != null && oneRm > 0
        ? { label: cfg.key === "snatch" ? "Snatch 1RM" : cfg.key === "clean_and_jerk" ? "Clean & Jerk 1RM" : "1RM", value: oneRm, unit: input.unit }
        : null,
      best: best
        ? { weight: best.weight, unit: best.unit, reps: best.reps, date: best.date, pct_of_one_rm: oneRmLbs > 0 ? Math.round((best.lbs / oneRmLbs) * 100) : null }
        : null,
      last_trained: newestFirst[0].day,
      trend: charted && ests.length >= 2 ? ests.map((s) => s.lbs) : null,
      top_sets: charted && tops.length >= 2 ? tops.map((s) => ({ date: s.date, weight: s.weight, unit: s.unit, bar: bar(s.lbs, maxTop) })) : null,
      est_one_rm: charted && ests.length >= 2
        ? {
          best: toMemberUnit(maxEst),
          latest: toMemberUnit(ests[ests.length - 1].lbs),
          unit: input.unit,
          points: ests.map((s) => ({ date: s.date, value: toMemberUnit(s.lbs), bar: bar(s.lbs, maxEst), is_best: s.lbs >= maxEst })),
        }
        : null,
      ledger,
    });
    if (tonnage > 0) volume.push({ key: cfg.key, name: cfg.name, lbs: tonnage });
    if (best) top.push({ key: cfg.key, name: cfg.name, weight: best.weight, unit: best.unit, lbs: best.lbs });
  }

  volume.sort((a, b) => b.lbs - a.lbs);
  top.sort((a, b) => b.lbs - a.lbs);
  const maxVolume = volume.reduce((m, v) => Math.max(m, v.lbs), 0);
  const maxTopSet = top.reduce((m, v) => Math.max(m, v.lbs), 0);
  return {
    window: input.window,
    unit: input.unit,
    volume: volume.map((v) => ({ key: v.key, name: v.name, value: toMemberUnit(v.lbs), unit: input.unit, share: share(v.lbs, maxVolume) })),
    top_set: top.map((t) => ({ key: t.key, name: t.name, weight: t.weight, unit: t.unit, share: share(t.lbs, maxTopSet) })),
    cards,
  };
}

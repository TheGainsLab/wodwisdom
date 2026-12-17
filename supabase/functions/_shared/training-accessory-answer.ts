/**
 * The Training Log's Accessory tab, worked out once (stage 4c-3, part 2).
 *
 * For a look-back window (30, 90 or 180 days from the member's own date, or
 * everything): one card per movement, by its stored name, with its days,
 * sets, reps, best weighted set, last date, a trend of the heaviest weight
 * per day, and the ledger of what was logged.
 *
 * The page used to work this out in the browser from the newest 200 logs.
 * What is the same: one card per stored movement name, which sets count
 * (accessory blocks), sets and reps (weightless work counts), the best set,
 * the ledger's lines. What changed (owner, 2026-12-17), as on Strength:
 *   - every session is read, not the newest 200;
 *   - a set counts on the date its block was done, as on the calendar;
 *   - a set marked not done is not logged work and is left out;
 *   - only sessions that count as training are read (in progress or done);
 *   - a PR is measured against everything the member has logged of that
 *     movement, not against the window. The first weighted set is not one,
 *     as before.
 *
 * Pure: no database.
 */

import { LB_PER_KG } from "./units.ts";
import { TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";
import { shiftDate } from "./training-overview-answer.ts";
import type { LedgerSet, LiftBlock, LiftLog, LiftSet, LiftWindow } from "./training-strength-answer.ts";

const LBS_PER_KG = LB_PER_KG;
const WINDOW_DAYS: Record<LiftWindow, number | null> = { d30: 30, d90: 90, d180: 180, all: null };
const toLbs = (weight: number, unit: string | null): number => (unit === "kg" ? weight * LBS_PER_KG : weight);

/** One ledger line: the movement on a date. */
export interface AccessoryLine {
  date: string;
  /** "3×10 · 30 reps · 40lbs", "2 sets · 18 reps · top 25kg", "30s hold". */
  summary: string;
  /** The highest effort number given on its sets, or null. */
  effort: number | null;
  sets: LedgerSet[];
}
export interface AccessoryCard {
  /** The movement's stored name: the card's key. */
  movement: string;
  days: number;
  sets: number;
  reps: number;
  /** The heaviest set in the window, in the unit it was logged in. */
  best: { weight: number; unit: string; reps: number | null } | null;
  last_date: string;
  /** The heaviest weight of each day, oldest first, for the small trend
   *  line. Null with fewer than two weighted days. */
  trend: number[] | null;
  /** Newest first. */
  ledger: AccessoryLine[];
}
export interface AccessoryAnswer {
  window: LiftWindow;
  /** The cards with anything logged in the window: last trained first. */
  cards: AccessoryCard[];
  /** The same cards' movements, heaviest best set first. */
  by_weight: string[];
}

interface Dated { set: LiftSet; day: string }

function lineSummary(sets: LiftSet[]): string {
  const counts = sets.map((e) => (e.sets != null && e.sets > 0 ? e.sets : 1));
  const done = sets.map((e) => e.reps_completed ?? e.reps);
  const totSets = counts.reduce((a, b) => a + b, 0);
  const totReps = sets.reduce((sum, _e, i) => sum + counts[i] * (done[i] ?? 0), 0);
  const totHold = sets.reduce((sum, e, i) => sum + counts[i] * (e.hold_seconds ?? 0), 0);
  const uniform = totReps > 0 && done.every((v) => v != null && v === done[0]) ? done[0] : null;
  const volume = totReps > 0
    ? (totSets === 1 ? `1 set · ${totReps} reps` : uniform != null ? `${totSets}×${uniform} · ${totReps} reps` : `${totSets} sets · ${totReps} reps`)
    : totHold > 0
    ? (totSets === 1 ? `${totHold}s hold` : `${totSets} sets · ${totHold}s total`)
    : `${totSets} set${totSets !== 1 ? "s" : ""}`;
  const weighted = sets.filter((e) => e.weight != null && e.weight > 0);
  let top: LiftSet | null = null;
  for (const e of weighted) if (top == null || toLbs(e.weight as number, e.weight_unit) > toLbs(top.weight as number, top.weight_unit)) top = e;
  if (!top) return volume;
  const sameWeight = weighted.length === sets.length && weighted.every((e) => e.weight === weighted[0].weight && e.weight_unit === weighted[0].weight_unit);
  return `${volume} · ${sameWeight ? "" : "top "}${top.weight}${top.weight_unit ?? ""}`;
}

export function accessoryAnswer(input: {
  logs: readonly LiftLog[];
  /** The member's saved accessory blocks. */
  blocks: readonly LiftBlock[];
  /** The logged sets of those blocks; a set marked not done left out. */
  sets: readonly LiftSet[];
  window: LiftWindow;
  /** The member's own date today. */
  today: string;
}): AccessoryAnswer {
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const logById = new Map(input.logs.filter((l) => statuses.includes(l.status ?? "")).map((l) => [l.id, l]));
  const blockById = new Map(input.blocks.map((b) => [b.id, b]));
  const days = WINDOW_DAYS[input.window];
  const from = days == null ? "" : shiftDate(input.today, -days);

  const byMovement = new Map<string, Dated[]>();
  for (const s of input.sets) {
    const block = s.block_id ? blockById.get(s.block_id) : undefined;
    const log = block ? logById.get(block.log_id) : undefined;
    if (!block || !log) continue;
    const list = byMovement.get(s.movement) ?? [];
    list.push({ set: s, day: block.performed_date || log.workout_date });
    byMovement.set(s.movement, list);
  }
  const oldestFirst = (a: Dated, b: Dated) =>
    a.day.localeCompare(b.day) || (a.set.sort_order ?? 0) - (b.set.sort_order ?? 0) || a.set.id.localeCompare(b.set.id);

  const built: Array<{ card: AccessoryCard; bestLbs: number }> = [];
  for (const [movement, list] of byMovement) {
    const all = list.sort(oldestFirst);
    // A PR beats every weighted set before it, all time. The first weighted
    // set has nothing to beat and is not one.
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
    let bestLbs = 0;
    let best: AccessoryCard["best"] = null;
    const topOfDay = new Map<string, number>();
    for (const d of inWindow) {
      const e = d.set;
      // A row can carry several sets ("3 sets 155lbs x8").
      const n = e.sets != null && e.sets > 0 ? e.sets : 1;
      sets += n;
      reps += n * ((e.reps_completed ?? e.reps) ?? 0);
      if (e.weight == null || !(e.weight > 0)) continue;
      const lbs = toLbs(e.weight, e.weight_unit);
      if (lbs > bestLbs) {
        bestLbs = lbs;
        best = { weight: e.weight, unit: e.weight_unit ?? "", reps: e.reps_completed ?? e.reps ?? null };
      }
      if (lbs > (topOfDay.get(d.day) ?? 0)) topOfDay.set(d.day, lbs);
    }

    const newestFirst = inWindow.slice().sort((a, b) => oldestFirst(b, a));
    const groups: Array<{ date: string; sets: Dated[] }> = [];
    for (const d of newestFirst) {
      const last = groups[groups.length - 1];
      if (last && last.date === d.day) last.sets.push(d);
      else groups.push({ date: d.day, sets: [d] });
    }
    const trend = [...topOfDay].sort((a, b) => a[0].localeCompare(b[0])).map(([, lbs]) => lbs);
    built.push({
      bestLbs,
      card: {
        movement,
        days: new Set(inWindow.map((d) => d.day)).size,
        sets,
        reps,
        best,
        last_date: newestFirst[0].day,
        trend: trend.length >= 2 ? trend : null,
        ledger: groups.map((g) => {
          const effort = g.sets.reduce((m, d) => (d.set.rpe != null && d.set.rpe > m ? d.set.rpe : m), 0);
          return {
            date: g.date,
            summary: lineSummary(g.sets.map((d) => d.set)),
            effort: effort > 0 ? effort : null,
            sets: g.sets.map((d) => ({
              id: d.set.id, log_id: d.set.log_id, date: d.day, movement: d.set.movement,
              weight: d.set.weight, weight_unit: d.set.weight_unit ?? "", reps: d.set.reps, sets: d.set.sets, rpe: d.set.rpe,
              set_number: d.set.set_number, reps_completed: d.set.reps_completed, hold_seconds: d.set.hold_seconds, quality: d.set.quality,
              pr: prIds.has(d.set.id),
            })),
          };
        }),
      },
    });
  }

  // Equal dates or weights: by the movement's stored name, character by
  // character, so the order is fixed and does not depend on a locale.
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const byDate = built.slice().sort((a, b) => b.card.last_date.localeCompare(a.card.last_date) || byName(a.card.movement, b.card.movement));
  const byWeight = built.slice().sort((a, b) => b.bestLbs - a.bestLbs || byName(a.card.movement, b.card.movement));
  return { window: input.window, cards: byDate.map((b) => b.card), by_weight: byWeight.map((b) => b.card.movement) };
}

/**
 * The Training Log's Skills and Cardio tabs, worked out once (stage 4c-4).
 *
 * Skills, for a look-back window (30, 90 or 180 days from the member's own
 * date, or everything): the reps and hold-time bars across the skill cards,
 * and for each card its days, sets, volume, best set or longest hold, last
 * date, the member's own ratings from the profile, the volume per day, and
 * the ledger of what was logged.
 *
 * Cardio: the member's saved cardio blocks by machine, with the best average
 * watts and the newest eight.
 *
 * The page used to work these out in the browser from the newest 200 logs.
 * What is the same: the skill cards, which sets count (skills blocks), sets,
 * volume, best, the ledger's lines; the cardio list. What changed (owner,
 * 2026-12-17), as on Strength and Accessory:
 *   - every session is read, not the newest 200;
 *   - a set or block counts on the date the block was done;
 *   - a set marked not done is not logged work and is left out;
 *   - only sessions that count as training are read (in progress or done);
 *   - the card is read from the set's stored label alone; the keyword sorter
 *     is gone (every skills set has a label), and with it the Box Jump card,
 *     which no label leads to.
 *
 * Pure: no database.
 */

import { TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";
import { skillCountedToward } from "./counts-toward.ts";
import { shiftDate } from "./training-overview-answer.ts";
import type { LedgerSet, LiftBlock, LiftLog, LiftSet, LiftWindow } from "./training-strength-answer.ts";

const WINDOW_DAYS: Record<LiftWindow, number | null> = { d30: 30, d90: 90, d180: 180, all: null };

type Metric = "reps" | "seconds" | "none";
/** The skill cards, in the order shown. `variants` are the profile skills
 *  whose ratings the card shows. */
export const SKILL_CARDS: ReadonlyArray<{ key: string; name: string; metric: Metric; variants: ReadonlyArray<{ profileKey: string; label: string }> }> = [
  { key: "strict_pull_up", name: "Strict Pull-Up", metric: "reps", variants: [{ profileKey: "strict_pull_ups", label: "Strict" }] },
  { key: "pull_up", name: "Pull-Up", metric: "reps", variants: [
    { profileKey: "kipping_pull_ups", label: "Kipping" },
    { profileKey: "butterfly_pull_ups", label: "Butterfly" },
    { profileKey: "chest_to_bar_pull_ups", label: "Chest-to-Bar" },
  ] },
  { key: "muscle_up", name: "Muscle-Up", metric: "reps", variants: [
    { profileKey: "bar_muscle_ups", label: "Bar" },
    { profileKey: "muscle_ups", label: "Ring (kipping)" },
    { profileKey: "strict_ring_muscle_ups", label: "Ring (strict)" },
  ] },
  { key: "hspu", name: "HSPU", metric: "reps", variants: [
    { profileKey: "wall_facing_hspu", label: "Wall-facing" },
    { profileKey: "hspu", label: "Kipping" },
    { profileKey: "strict_hspu", label: "Strict" },
    { profileKey: "deficit_hspu", label: "Deficit" },
  ] },
  { key: "handstand", name: "Handstand Hold/Walk", metric: "seconds", variants: [{ profileKey: "handstand_walk", label: "Handstand walk" }] },
  { key: "toes_to_bar", name: "Toes-to-Bar", metric: "reps", variants: [{ profileKey: "toes_to_bar", label: "Toes-to-Bar" }] },
  { key: "double_under", name: "Double Under", metric: "reps", variants: [{ profileKey: "double_unders", label: "Double Unders" }] },
  { key: "rope_climb", name: "Rope Climb", metric: "reps", variants: [
    { profileKey: "rope_climbs", label: "Rope Climb" },
    { profileKey: "legless_rope_climbs", label: "Legless" },
  ] },
  { key: "ring_dip", name: "Ring Dip", metric: "reps", variants: [{ profileKey: "ring_dips", label: "Ring Dips" }] },
  { key: "l_sit", name: "L-Sit", metric: "seconds", variants: [{ profileKey: "l_sit", label: "L-Sit" }] },
  { key: "pistol", name: "Pistol Squat", metric: "reps", variants: [{ profileKey: "pistols", label: "Pistol Squats" }] },
  { key: "other_skills", name: "Other Skills", metric: "none", variants: [] },
];

/** Profile skill → the card that shows it. GHD sit-ups have no card of their
 *  own: they show under Other Skills. */
export const SKILL_CARD_OF: Record<string, string> = Object.fromEntries(
  SKILL_CARDS.flatMap((c) => c.variants.map((v) => [v.profileKey, c.key])),
);

/** The card a set belongs on: read from its stored label. A set with no
 *  skill label is Other Skills. */
export function skillCardOf(countsToward: unknown): string {
  const skill = skillCountedToward(countsToward);
  return (skill && SKILL_CARD_OF[skill]) || "other_skills";
}

/** One set in the Skills ledger. */
export type SkillSet = LedgerSet & {
  /** "3×9 · 27 reps", "30s hold", "2 sets"; null when nothing was counted. */
  text: string | null;
  variation: string | null;
  scaling_note: string | null;
  faults: string[];
};
export interface SkillLine {
  date: string;
  movement: string;
  summary: string;
  effort: number | null;
  faults: string[];
  sets: SkillSet[];
}
export interface SkillCard {
  key: string;
  name: string;
  days: number;
  sets: number;
  /** "120 reps" or "95s total"; null when nothing was counted. */
  volume: string | null;
  /** The most reps in a set, or the longest hold in seconds. */
  best: { kind: "reps" | "hold"; value: number } | null;
  last_trained: string;
  /** The member's own ratings on the profile for this card's skills. */
  ratings: Array<{ label: string; level: string }>;
  /** Volume per day, oldest first: null with fewer than two days. */
  trend: number[] | null;
  chart: { title: string; points: Array<{ date: string; label: string; bar: number }> } | null;
  /** Newest first. */
  ledger: SkillLine[];
}
export interface SkillBar { key: string; name: string; label: string; share: number }
export interface SkillsAnswer {
  window: LiftWindow;
  /** Reps per card, most first; and hold time per card. Different units never
   *  share a chart. */
  reps: SkillBar[];
  holds: SkillBar[];
  /** The cards with anything logged in the window, in card order. */
  cards: SkillCard[];
}

const share = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const setsOf = (e: LiftSet): number => (e.sets != null && e.sets > 0 ? e.sets : 1);
/** Reps done: the block logger writes `reps`; the older flow wrote
 *  `reps_completed`. */
const repsOf = (e: LiftSet): number | null => e.reps_completed ?? e.reps;

function setText(e: LiftSet): string | null {
  const reps = repsOf(e);
  const n = e.sets != null && e.sets > 0 ? e.sets : null;
  if (reps != null && reps > 0) return n != null && n > 1 ? `${n}×${reps} · ${n * reps} reps` : `${reps} reps`;
  if (e.hold_seconds != null && e.hold_seconds > 0) return n != null && n > 1 ? `${n}×${e.hold_seconds}s · ${n * e.hold_seconds}s total` : `${e.hold_seconds}s hold`;
  return n != null ? `${n} set${n !== 1 ? "s" : ""}` : null;
}

function lineSummary(sets: LiftSet[]): string {
  const counts = sets.map(setsOf);
  const done = sets.map(repsOf);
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

interface Dated { set: LiftSet; day: string }

export function skillsAnswer(input: {
  logs: readonly LiftLog[];
  /** The member's saved skills blocks. */
  blocks: readonly LiftBlock[];
  /** The logged sets of those blocks; a set marked not done left out. */
  sets: readonly LiftSet[];
  /** The member's own ratings on the profile, by profile skill. */
  ratings: Readonly<Record<string, string>>;
  window: LiftWindow;
  /** The member's own date today. */
  today: string;
}): SkillsAnswer {
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const logById = new Map(input.logs.filter((l) => statuses.includes(l.status ?? "")).map((l) => [l.id, l]));
  const blockById = new Map(input.blocks.map((b) => [b.id, b]));
  const days = WINDOW_DAYS[input.window];
  const from = days == null ? "" : shiftDate(input.today, -days);

  const byCard = new Map<string, Dated[]>();
  for (const s of input.sets) {
    const block = s.block_id ? blockById.get(s.block_id) : undefined;
    const log = block ? logById.get(block.log_id) : undefined;
    if (!block || !log) continue;
    const day = block.performed_date || log.workout_date;
    if (day < from) continue;
    const card = skillCardOf(s.counts_toward);
    const list = byCard.get(card) ?? [];
    list.push({ set: s, day });
    byCard.set(card, list);
  }
  const newestFirst = (a: Dated, b: Dated) =>
    b.day.localeCompare(a.day) || (b.set.sort_order ?? 0) - (a.set.sort_order ?? 0) || b.set.id.localeCompare(a.set.id);

  const cards: SkillCard[] = [];
  const reps: Array<{ key: string; name: string; value: number; label: string }> = [];
  const holds: typeof reps = [];
  for (const cfg of SKILL_CARDS) {
    const list = (byCard.get(cfg.key) ?? []).sort(newestFirst);
    if (list.length === 0) continue;
    let sets = 0;
    let totReps = 0;
    let totHold = 0;
    let bestReps = 0;
    let bestHold = 0;
    const perDay = new Map<string, number>();
    for (const d of list) {
      const n = setsOf(d.set);
      const r = repsOf(d.set) ?? 0;
      const hold = d.set.hold_seconds ?? 0;
      sets += n;
      totReps += n * r;
      totHold += n * hold;
      if (r > bestReps) bestReps = r;
      if (hold > bestHold) bestHold = hold;
      // The day's whole volume, not its best set: for skills, practice
      // added up is the trend that matters.
      const dayValue = cfg.metric === "seconds" ? n * hold : n * r;
      if (dayValue > 0) perDay.set(d.day, (perDay.get(d.day) ?? 0) + dayValue);
    }
    const points = [...perDay].map(([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));
    const maxPoint = points.reduce((m, p) => Math.max(m, p.value), 0);
    const charted = cfg.metric !== "none" && points.length >= 2;
    const unit = cfg.metric === "seconds" ? "s" : " reps";

    const groups: Array<{ date: string; movement: string; sets: Dated[] }> = [];
    for (const d of list) {
      const last = groups[groups.length - 1];
      if (last && last.date === d.day && last.movement === d.set.movement) last.sets.push(d);
      else groups.push({ date: d.day, movement: d.set.movement, sets: [d] });
    }

    cards.push({
      key: cfg.key,
      name: cfg.name,
      days: new Set(list.map((d) => d.day)).size,
      sets,
      volume: cfg.metric === "reps" && totReps > 0 ? `${totReps} reps` : cfg.metric === "seconds" && totHold > 0 ? `${totHold}s total` : null,
      best: cfg.metric === "reps" && bestReps > 0 ? { kind: "reps", value: bestReps } : cfg.metric === "seconds" && bestHold > 0 ? { kind: "hold", value: bestHold } : null,
      last_trained: list[0].day,
      ratings: cfg.variants.map((v) => ({ label: v.label, level: input.ratings[v.profileKey] ?? "" })).filter((v) => v.level.length > 0),
      trend: charted ? points.map((p) => p.value) : null,
      chart: charted
        ? {
          title: cfg.metric === "seconds" ? "Hold time per session" : "Reps per session",
          points: points.map((p) => ({ date: p.date, label: `${p.value}${unit}`, bar: Math.max(share(p.value, maxPoint), 4) })),
        }
        : null,
      ledger: groups.map((g) => {
        const effort = g.sets.reduce((m, d) => (d.set.rpe != null && d.set.rpe > m ? d.set.rpe : m), 0);
        return {
          date: g.date,
          movement: g.movement,
          summary: lineSummary(g.sets.map((d) => d.set)),
          effort: effort > 0 ? effort : null,
          faults: [...new Set(g.sets.flatMap((d) => d.set.faults_observed ?? []))],
          sets: g.sets.map((d) => ({
            id: d.set.id, log_id: d.set.log_id, date: d.day, movement: d.set.movement,
            weight: d.set.weight, weight_unit: d.set.weight_unit ?? "", reps: d.set.reps, sets: d.set.sets, rpe: d.set.rpe,
            set_number: d.set.set_number, reps_completed: d.set.reps_completed, hold_seconds: d.set.hold_seconds, quality: d.set.quality,
            pr: false,
            text: setText(d.set),
            variation: d.set.variation ?? null,
            scaling_note: d.set.scaling_note ?? null,
            faults: d.set.faults_observed ?? [],
          })),
        };
      }),
    });
    // A card with sets but nothing counted still shows, with its sets.
    if (cfg.metric === "seconds") holds.push({ key: cfg.key, name: cfg.name, value: totHold, label: totHold > 0 ? `${totHold}s` : `${sets} sets` });
    else reps.push({ key: cfg.key, name: cfg.name, value: totReps, label: totReps > 0 ? String(totReps) : `${sets} sets` });
  }

  const bars = (items: typeof reps): SkillBar[] => {
    const sorted = items.slice().sort((a, b) => b.value - a.value);
    const max = sorted.reduce((m, v) => Math.max(m, v.value), 0);
    return sorted.map((v) => ({ key: v.key, name: v.name, label: v.label, share: share(v.value, max) }));
  };
  return { window: input.window, reps: bars(reps), holds: bars(holds), cards };
}

// ── Cardio ───────────────────────────────────────────────────────────────────

export interface CardioBlock {
  id: string;
  log_id: string;
  performed_date: string | null;
  cardio_modality: string | null;
  avg_power_watts: number | string | null;
  avg_w_per_kg: number | string | null;
  joules: number | string | null;
  work_seconds: number | string | null;
  time_domain: string | null;
}
export interface CardioRow {
  date: string;
  /** "250 W · 3.10 W/kg", or "—" with no power stored. */
  power: string;
  /** "M:SS". */
  duration: string | null;
  time_domain: string | null;
  /** "12 kJ". */
  work: string | null;
}
export interface CardioCard {
  /** The stored machine, or "unknown". */
  modality: string;
  /** Best average watts, rounded; null with none stored. */
  best_watts: number | null;
  sessions: number;
  /** The newest eight. */
  rows: CardioRow[];
  /** How many more there are. */
  more: number;
}
export interface CardioAnswer { cards: CardioCard[] }

const num = (v: number | string | null): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function cardioAnswer(input: { logs: readonly LiftLog[]; blocks: readonly CardioBlock[] }): CardioAnswer {
  const statuses = TRAINED_LOG_STATUSES as readonly string[];
  const logById = new Map(input.logs.filter((l) => statuses.includes(l.status ?? "")).map((l) => [l.id, l]));
  const byModality = new Map<string, Array<{ block: CardioBlock; day: string }>>();
  for (const b of input.blocks) {
    const log = logById.get(b.log_id);
    if (!log) continue;
    const key = b.cardio_modality || "unknown";
    const list = byModality.get(key) ?? [];
    list.push({ block: b, day: b.performed_date || log.workout_date });
    byModality.set(key, list);
  }
  const built = [...byModality].map(([modality, list]) => {
    const newest = list.slice().sort((a, b) => b.day.localeCompare(a.day) || b.block.id.localeCompare(a.block.id));
    const best = list.reduce((m, r) => Math.max(m, num(r.block.avg_power_watts) ?? 0), 0);
    const rows = newest.slice(0, 8).map(({ block, day }) => {
      const w = num(block.avg_power_watts);
      const wkg = num(block.avg_w_per_kg);
      const j = num(block.joules);
      const dur = num(block.work_seconds);
      return {
        date: day,
        power: `${w != null ? `${Math.round(w)} W` : "—"}${wkg != null ? ` · ${wkg.toFixed(2)} W/kg` : ""}`,
        duration: dur != null ? `${Math.floor(dur / 60)}:${String(Math.round(dur % 60)).padStart(2, "0")}` : null,
        time_domain: block.time_domain,
        work: j != null ? (j >= 1000 ? `${Math.round(j / 1000)} kJ` : `${Math.round(j)} J`) : null,
      };
    });
    return { best, card: { modality, best_watts: best > 0 ? Math.round(best) : null, sessions: list.length, rows, more: Math.max(list.length - 8, 0) } };
  });
  // Best watts first; equal: by the machine's stored name.
  built.sort((a, b) => b.best - a.best || (a.card.modality < b.card.modality ? -1 : a.card.modality > b.card.modality ? 1 : 0));
  return { cards: built.map((b) => b.card) };
}

/**
 * The Training Log's Metcons tab, worked out once (stage 4d-1).
 *
 * For every metcon the member logged: how many, how many as written (Rx),
 * the watts per kilo and its average, the power-against-duration bars, the
 * rollup by time domain, the performance grid and skill cost, the heat map
 * of movement by time domain, and the history list.
 *
 * The page used to work these out in the browser from the newest 200 logs,
 * and the heat map came from two database functions. What is the same: the
 * time domain is the stored one, the percentile is the stored one, the grid
 * and skill-cost rules (performance-grid.ts). What changed (owner,
 * 2026-12-17):
 *   - every session is read, not the newest 200;
 *   - a metcon counts when something was done in it (a result, an Rx tap or
 *     an effort number: day-trained-rule.ts). A saved block with none of
 *     these is not a completed metcon;
 *   - a metcon counts on the date the block was done;
 *   - watts per kilo is the stored figure, worked out at the save from the
 *     bodyweight on file then. It is no longer divided again by today's
 *     bodyweight;
 *   - duration is the stored work time, and for a result saved before work
 *     time was stored, joules over watts;
 *   - a heat-map cell counts each metcon once. It used to count movement
 *     lines, so a movement written twice in one metcon counted twice;
 *   - a movement line marked not done is left out;
 *   - a figure worked out on the default bodyweight is marked (stage 4d-2).
 * Scaled results stay in every figure, with the Rx count shown beside the
 * total. A capped result counts as completed.
 *
 * Pure: no database.
 */

import { blockHasWork, TRAINED_LOG_STATUSES } from "./day-trained-rule.ts";
import {
  computeGrid, computeSkillCost, type GridRowData, type GridSourceRow, hasBarbellMovementNames, type SkillCostRow, skillsInMovementNames,
} from "./performance-grid.ts";

export type MetconDomain = "short" | "medium" | "long";
const DOMAINS: readonly MetconDomain[] = ["short", "medium", "long"];

export interface MetconLog { id: string; workout_date: string; status: string | null }
export interface MetconBlock {
  id: string; log_id: string; block_label: string | null; block_text: string | null; score: string | null;
  rx: boolean | null; rpe: number | null; capped: boolean | null; percentile: number | string | null; time_domain: string | null;
  avg_power_watts: number | string | null; avg_w_per_kg: number | string | null; joules: number | string | null;
  work_seconds: number | string | null; notes: string | null; performed_date: string | null; sort_order: number | null;
  body_mass_was_default?: boolean | null;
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
  percentile: number | null;
  /** Watts per kilo as stored at the save. */
  wkg: number | null;
  /** True when that figure used the service's default bodyweight (84 kg
   *  men, 64 kg women) because none was on file at the save. */
  default_bodyweight: boolean;
  work_seconds: number | null;
  notes: string | null;
  faults: Array<{ movement: string; faults: string[] }>;
}

export interface MetconsAnswer {
  completed: number;
  rx: number;
  with_power: number;
  avg_wkg: number | null;
  /** Shortest first. */
  bars: Array<{ id: string; duration_seconds: number; wkg: number; bucket: string | null }>;
  buckets: Array<{ bucket: MetconDomain; n: number; nWithPower: number; avgWkg: number | null }>;
  scored: number;
  grid: GridRowData[];
  /** Each skill's cost, with the results it is worked out from. */
  skills: Array<SkillCostRow & { events: Array<{ label: string; pct: number }> }>;
  heat: {
    movements: string[];
    cells: Array<{ movement: string; time_domain: MetconDomain; avg_percentile: number | null; count: number; scored: string[] }>;
  };
  /** Newest first. */
  history: MetconItem[];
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

/** A movement line's name as the heat map shows it: the catalog's display
 *  name when the slug (or the slug without a final "s") is in the catalog,
 *  the written name otherwise. The rule the database function used. */
export function heatMovementName(raw: string, catalog: Readonly<Record<string, string>>): string {
  const slug = raw.trim().toLowerCase().replace(/[\s\-]+/g, "_").replace(/[^a-z0-9_]/g, "");
  return catalog[slug] ?? catalog[slug.replace(/s$/, "")] ?? raw;
}

export function metconsAnswer(input: {
  logs: readonly MetconLog[];
  blocks: readonly MetconBlock[];
  lines: readonly MetconLine[];
  /** The movement catalog: slug -> display name. */
  catalog: Readonly<Record<string, string>>;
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

  const done: Array<{ item: MetconItem; block: MetconBlock; movements: string[] }> = [];
  for (const b of input.blocks) {
    const log = logById.get(b.log_id);
    if (!log) continue;
    if (!blockHasWork({ block_type: "metcon", score: b.score, sets_logged: 0, rx: b.rx, rpe: b.rpe })) continue;
    const lines = (linesOf.get(b.id) ?? []).slice().sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0) || byText(x.id, y.id));
    const movements = [...new Set(lines.map((l) => l.movement ?? "").filter((m) => m !== ""))];
    done.push({
      block: b,
      movements,
      item: {
        id: b.id,
        date: b.performed_date || log.workout_date,
        label: b.block_label,
        text: b.block_text ?? "",
        score: b.score,
        rx: b.rx === true,
        capped: b.capped === true,
        time_domain: b.time_domain,
        percentile: num(b.percentile),
        wkg: positive(b.avg_w_per_kg),
        default_bodyweight: b.body_mass_was_default === true,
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

  const isDomain = (t: string | null): t is MetconDomain => (DOMAINS as readonly string[]).includes(t ?? "");
  const gridSource: GridSourceRow[] = done.filter((d) => d.item.percentile != null).map((d) => ({
    timeDomain: isDomain(d.item.time_domain) ? d.item.time_domain : null,
    percentile: d.item.percentile as number,
    hasBarbell: hasBarbellMovementNames(d.movements),
    skills: skillsInMovementNames(d.movements),
    label: `${d.item.date}${d.item.label ? ` · ${d.item.label}` : ""}`,
  }));

  // Heat map: each metcon once per movement it holds.
  const cellMap = new Map<string, { movement: string; time_domain: MetconDomain; items: MetconItem[] }>();
  for (const d of done) {
    const domain = d.item.time_domain;
    if (!isDomain(domain)) continue;
    for (const name of new Set(d.movements.map((m) => heatMovementName(m, input.catalog)))) {
      const key = `${name}|${domain}`;
      const cell = cellMap.get(key) ?? { movement: name, time_domain: domain, items: [] };
      cell.items.push(d.item);
      cellMap.set(key, cell);
    }
  }
  const cells = [...cellMap.values()].map((c) => {
    const scored = c.items.filter((i) => i.percentile != null);
    const avg = mean(scored.map((i) => i.percentile as number));
    return {
      movement: c.movement,
      time_domain: c.time_domain,
      avg_percentile: avg == null ? null : Math.round(avg),
      count: c.items.length,
      scored: scored.map((i) => i.id), // `done` is newest first, so these are too
    };
  }).sort((a, b) => byText(a.movement, b.movement) || DOMAINS.indexOf(a.time_domain) - DOMAINS.indexOf(b.time_domain));

  return {
    completed: done.length,
    rx: done.filter((d) => d.item.rx).length,
    with_power: withPower.length,
    avg_wkg: mean(withPower.map((d) => d.item.wkg as number)),
    bars,
    buckets,
    scored: gridSource.filter((r) => r.timeDomain !== null).length,
    grid: computeGrid(gridSource),
    skills: computeSkillCost(gridSource).map((row) => ({
      ...row,
      events: gridSource.filter((r) => r.timeDomain !== null && r.skills.includes(row.skill)).map((r) => ({ label: r.label, pct: r.percentile })),
    })),
    heat: { movements: [...new Set(cells.map((c) => c.movement))], cells },
    history: done.map((d) => d.item),
  };
}

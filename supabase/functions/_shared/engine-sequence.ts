/**
 * Engine self-sequencer — the AI output contract + deterministic envelope validator.
 *
 * The day-types are a GENERATIVE GRAMMAR, not a fixed 720-day list: each
 * day_type's block_N_params is an envelope, and the AI generates a concrete day
 * by choosing values inside it. That is the reason to use AI — picking from the
 * static catalog is deterministic and needs none. A generated day has the exact
 * same block_params shape as a catalog day, so the Engine runner executes it
 * unchanged; we persist it as an engine_workout row and schedule it.
 *
 * This module defines what the AI returns (generated blocks per day) and
 * validateProposal(), which checks every generated value against the day_type's
 * authored envelope BEFORE anything is persisted — so the AI can generate freely
 * but never outside the taxonomy or a day-type's parameters.
 *
 * See docs/engine_self_sequencing_plan.md and engine-catalogue.ts.
 */

import type { EngineDayTypeRow } from "./engine-catalogue.ts";
import { resolveSegments, sessionSeconds } from "./engine-block-resolve.ts";

/** No session the sequencer writes may run longer than this, work plus every
 *  rest, as the timer plays it. The per-kind cap above it covers work only. */
export const MAX_SESSION_MINUTES = 60;

// ─── The contract the AI must return ─────────────────────────────────────────

/** A generated block: same shape as block_N_params, concrete values within envelope. */
export type GeneratedBlock = Record<string, unknown>;

export interface ProposedDay {
  /** Must be a real engine_day_types.id. */
  day_type: string;
  /** Short, athlete-facing justification for explainability. */
  reason: string;
  /** One generated block per the day_type's block_count, same keys as block_N_params. */
  blocks: GeneratedBlock[];
}

export interface SequenceProposal {
  summary: string;
  days: ProposedDay[];
}

export interface SequenceContext {
  /**
   * Day-types legal at this point in the athlete's PROGRAM: the distinct types
   * the program's own curation maps at months <= the block's month (plus
   * time_trial, always). Replaces the old phase gating, which sampled the
   * main_5day arc through catalog day numbers and produced nonsense for
   * specialty/varied programs — the curation IS the unlock curve.
   */
  allowedDayTypes: Set<string>;
  maxDays?: number;
}

export interface ValidationResult {
  ok: boolean;
  accepted: ProposedDay[];
  errors: string[];
}

/**
 * Compute the day-type pool for a block: every type this program's mapping
 * places at months <= blockMonth (the month of the furthest position being
 * generated — position-month, never the athlete's paid months_unlocked, so a
 * payment edge can never widen the pool). time_trial is always included: the
 * AI holds a standing right to insert a recalibration when signals demand it.
 * Pure; month values come from engine_program_mapping.month (program-scoped,
 * NOT NULL since the 20260418 backfill).
 */
export function computeAllowedDayTypes(
  mapping: { day: number; month: number }[],
  typeByDay: Map<number, string>,
  blockMonth: number,
): Set<string> {
  const allowed = new Set<string>(["time_trial"]);
  for (const m of mapping) {
    if (m.month > blockMonth) continue;
    const t = typeByDay.get(m.day);
    if (t) allowed.add(t);
  }
  return allowed;
}

// ─── Envelope checks ─────────────────────────────────────────────────────────

/** Pace-type keys hold a [lo,hi] pair that must sit inside the envelope's [min,max]. */
const PACE_KEYS = new Set(["paceRange", "basePace", "fluxPaceRange"]);
/** Keys whose generated value is a scalar that must sit inside the envelope's range / equal a fixed value. */
const SCALAR_KEYS = new Set([
  "rounds", "workDuration", "baseDuration", "fluxDuration", "burstDuration",
  "paceIncrement", "fluxIncrement", "workDurationIncrement", "fluxStartIntensity",
]);
/** Progression / mode keys: the generated value must equal the authored one (can't change the mode). */
const MODE_KEYS = new Set([
  "workProgression", "paceProgression", "restProgression", "fluxProgression",
  "burstTiming", "burstIntensity",
]);

function isNumPair(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "number";
}

/**
 * Fill every envelope key that admits exactly ONE legal value into the
 * generated block, in canonical shape — so the model only ever answers real
 * questions. Born from the first live preview, where 3 of 5 days died of
 * transcription: a scalar 0.7 emitted against polarized's pinned [0.7, 0.7]
 * basePace, and computed values where rocket_races_b demands the
 * inherit_from_part_a sentinel. No judgment error — pure format loss.
 *
 * Single-legal-value shapes (mirrors validateBlock's dispatch, so the two
 * can't drift):
 *   - fixed string  (mode keywords, rest keywords, "max_effort", sentinels)
 *   - fixed number
 *   - pinned pair   [x, x] — canonical shape depends on the key class:
 *                   pace keys keep the pair, scalar keys collapse to x
 *   - reversed pair [start, end] with start > end (progression endpoints)
 *   - plain object  (e.g. fluxIntensityByDuration lookup tables)
 * These are SET unconditionally: for such keys the model's value carries no
 * information, so canonical always wins — a mistyped keyword or mis-shaped
 * constant can never cost a training day again.
 *
 * Real choices are left untouched for validation: [min,max] ranges with
 * min < max, and *Options lists (the Options key defines the choice for its
 * base key and is itself never a block param).
 */
export function fillDeterministicParams(
  gen: GeneratedBlock,
  envelope: Record<string, unknown> | null | undefined,
): GeneratedBlock {
  if (!envelope) return gen;
  const out: GeneratedBlock = { ...gen };
  // intensityShare: not the model's to set until rollout stage 3 — a value it
  // emits (it saw the range on the envelope before 2026-11-17) is dropped, so
  // a switched athlete's sequenced day is targeted from its pace fraction like
  // a curated one (Phase 2 decision 6).
  delete out.intensityShare;
  for (const [key, env] of Object.entries(envelope)) {
    if (key.endsWith("Options") || key === "intensityShare") continue;
    if (typeof env === "string" || typeof env === "number") {
      out[key] = env;
      continue;
    }
    if (isNumPair(env)) {
      if (env[0] === env[1]) {
        out[key] = SCALAR_KEYS.has(key) ? env[0] : [env[0], env[1]];
      } else if (env[0] > env[1]) {
        out[key] = [env[0], env[1]];
      }
      // min < max: a real choice — the model's value stands.
      continue;
    }
    if (env && typeof env === "object" && !Array.isArray(env)) {
      out[key] = env;
      continue;
    }
  }
  // Flux family: the envelope has no workDuration (the model chooses rounds,
  // baseDuration, fluxDuration), but every resolver — the day page, the
  // runner, the continuum — reads a continuous block's total time from
  // workDuration and skips the block when it is missing (live finding
  // 2026-11-17: a generated flux day rendered empty). The catalogue's own flux
  // days carry workDuration = rounds × (base + flux); derive the same.
  const prog = out.workProgression ?? envelope.workProgression;
  if ((prog === "alternating_paces" || prog === "progressive_flux_intensity") && typeof out.workDuration !== "number") {
    const rounds = typeof out.rounds === "number" ? out.rounds : 1;
    const base = typeof out.baseDuration === "number" ? out.baseDuration : null;
    const flux = typeof out.fluxDuration === "number" ? out.fluxDuration : null;
    if (base != null && flux != null) out.workDuration = rounds * (base + flux);
  }
  return out;
}

/** Progressions whose workDuration is the block's TOTAL continuous time, not a per-round value. */
const CONTINUOUS_TOTAL = new Set(["alternating_paces", "progressive_flux_intensity", "continuous_with_bursts"]);

/** Validate one generated block against its authored envelope. Returns error strings. */
export function validateBlock(
  gen: GeneratedBlock,
  envelope: Record<string, unknown>,
  label: string,
): string[] {
  const errs: string[] = [];

  for (const [key, env] of Object.entries(envelope)) {
    // restDurationOptions / workDurationOptions → generated base key must be one of the options
    if (key.endsWith("Options")) {
      const baseKey = key.slice(0, -"Options".length);
      const g = gen[baseKey];
      if (!(Array.isArray(env) && env.includes(g as never))) {
        errs.push(`${label}: ${baseKey}=${JSON.stringify(g)} must be one of ${JSON.stringify(env)}`);
      }
      continue;
    }

    const g = gen[key];

    // Fixed string envelope (e.g. "max_effort", "equal_to_work", "inherit_from_part_a", a mode)
    if (typeof env === "string") {
      if (g !== env) errs.push(`${label}: ${key}=${JSON.stringify(g)} must equal "${env}"`);
      continue;
    }

    // Fixed numeric envelope
    if (typeof env === "number") {
      if (g !== env) errs.push(`${label}: ${key}=${JSON.stringify(g)} must equal ${env}`);
      continue;
    }

    // Pace pair: generated [lo,hi] must sit inside envelope [min,max]
    if (PACE_KEYS.has(key) && isNumPair(env)) {
      if (!(isNumPair(g) && g[0] >= env[0] && g[1] <= env[1] && g[0] <= g[1])) {
        errs.push(`${label}: ${key}=${JSON.stringify(g)} must be a [lo,hi] within [${env[0]}, ${env[1]}]`);
      }
      continue;
    }

    // Scalar within range. Skip reversed [start,end] envelopes (progression endpoints,
    // e.g. restDuration [75,15]) — those are validated best-effort, not hard-failed.
    if (SCALAR_KEYS.has(key) && isNumPair(env)) {
      const [a, b] = env[0] <= env[1] ? [env[0], env[1]] : [env[1], env[0]];
      if (env[0] <= env[1] && !(typeof g === "number" && g >= a && g <= b)) {
        errs.push(`${label}: ${key}=${JSON.stringify(g)} must be within [${a}, ${b}]`);
      }
      continue;
    }

    if (MODE_KEYS.has(key)) {
      if (g !== env) errs.push(`${label}: ${key}=${JSON.stringify(g)} must equal ${JSON.stringify(env)}`);
      continue;
    }
    // Other envelope keys (objects like fluxIntensityByDuration, reversed ranges) → best-effort, not failed.
  }

  return errs;
}

/** Loose lower-bound on a block's total seconds (work only; ignores keyword rest). */
function blockWorkSeconds(gen: GeneratedBlock): number {
  const rounds = typeof gen.rounds === "number" ? gen.rounds : 1;
  const work = typeof gen.workDuration === "number" ? gen.workDuration : 0;
  if (CONTINUOUS_TOTAL.has(String(gen.workProgression))) return work;
  return rounds * work;
}

// ─── Parse + validate the whole proposal ─────────────────────────────────────

/** Tolerant parse of the AI's raw text/JSON into a SequenceProposal, or null. */
export function parseProposal(raw: string): SequenceProposal | null {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  if (!Array.isArray(o.days)) return null;
  const days: ProposedDay[] = [];
  for (const d of o.days) {
    if (d && typeof d === "object") {
      const dd = d as Record<string, unknown>;
      if (typeof dd.day_type === "string") {
        days.push({
          day_type: dd.day_type,
          reason: typeof dd.reason === "string" ? dd.reason : "",
          blocks: Array.isArray(dd.blocks) ? (dd.blocks as GeneratedBlock[]) : [],
        });
      }
    }
  }
  return { summary: typeof o.summary === "string" ? o.summary : "", days };
}

/**
 * Validate a proposal against the catalogue + guardrails. Per day, rejects:
 *  - unknown day_type / phase-locked day_type / missing reason
 *  - wrong number of blocks for the day_type
 *  - any generated block value outside its authored envelope
 *  - total work exceeding the day_type's max_duration_minutes
 *  - work plus rest exceeding MAX_SESSION_MINUTES
 * Returns the accepted subset (in order) + per-rejection errors. ok=true only
 * when at least one day is accepted and nothing was rejected.
 */
export function validateProposal(
  proposal: SequenceProposal,
  catalogue: EngineDayTypeRow[],
  ctx: SequenceContext,
): ValidationResult {
  const byId = new Map(catalogue.map((d) => [d.id, d]));
  const accepted: ProposedDay[] = [];
  const errors: string[] = [];
  const maxDays = ctx.maxDays ?? Infinity;

  for (const day of proposal.days) {
    if (accepted.length >= maxDays) {
      errors.push(`"${day.day_type}": dropped — exceeds maxDays (${ctx.maxDays}).`);
      continue;
    }
    const dt = byId.get(day.day_type);
    if (!dt) {
      errors.push(`"${day.day_type}": unknown day_type — not in catalogue.`);
      continue;
    }
    if (!ctx.allowedDayTypes.has(day.day_type)) {
      errors.push(`"${day.day_type}": not available at this point in the program.`);
      continue;
    }
    if (!day.reason?.trim()) {
      errors.push(`"${day.day_type}": missing reason.`);
      continue;
    }
    if (day.blocks.length !== dt.block_count) {
      errors.push(`"${day.day_type}": ${day.blocks.length} blocks, expected ${dt.block_count}.`);
      continue;
    }

    // Deterministic fill BEFORE validation: single-legal-value keys are
    // supplied by code in canonical shape, so the model is only ever graded
    // on its real choices. Accepted days carry the FILLED blocks — that is
    // what persists and what the workout runner executes.
    const envelopes = [dt.block_1_params, dt.block_2_params, dt.block_3_params, dt.block_4_params];
    const filledBlocks: GeneratedBlock[] = [];
    const blockErrs: string[] = [];
    let totalWork = 0;
    for (let i = 0; i < dt.block_count; i++) {
      const env = envelopes[i];
      const filled = fillDeterministicParams(day.blocks[i] ?? {}, env);
      filledBlocks.push(filled);
      if (!env) continue;
      blockErrs.push(...validateBlock(filled, env, `"${day.day_type}" block ${i + 1}`));
      totalWork += blockWorkSeconds(filled);
    }
    if (dt.max_duration_minutes != null && totalWork > dt.max_duration_minutes * 60) {
      blockErrs.push(`"${day.day_type}": work ${Math.round(totalWork / 60)}min exceeds cap ${dt.max_duration_minutes}min.`);
    }
    // The whole session, work plus rest, summed the way the timer plays it.
    if (!blockErrs.length) {
      const b = (i: number) => (filledBlocks[i] as Record<string, unknown> | undefined) ?? null;
      const total = sessionSeconds(resolveSegments({
        day_number: 0, day_type: day.day_type, phase: null, month: null,
        block_count: dt.block_count, set_rest_seconds: dt.set_rest_seconds ?? null,
        block_1_params: b(0), block_2_params: b(1), block_3_params: b(2), block_4_params: b(3),
      }));
      if (total > MAX_SESSION_MINUTES * 60) {
        blockErrs.push(`"${day.day_type}": the session runs ${Math.round(total / 60)}min with its rests; no session may run longer than ${MAX_SESSION_MINUTES}min in total.`);
      }
    }

    if (blockErrs.length) {
      errors.push(...blockErrs);
      continue;
    }
    accepted.push({ ...day, blocks: filledBlocks });
  }

  return { ok: accepted.length > 0 && errors.length === 0, accepted, errors };
}

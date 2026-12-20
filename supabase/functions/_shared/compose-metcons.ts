/**
 * compose-metcons — write the metcons for a set of slots (week 1 on a first
 * build, one later week from the weekly job), count what code counts, and
 * send a miss back once. What comes back ships: nothing here deletes or
 * rewrites a piece.
 *
 * `priorPieces` are the month's earlier weeks. The composer is shown them as
 * THIS MONTH SO FAR and the counts run over the month so far as a whole.
 * Only the NEW pieces are returned.
 */

import { requireUnits } from "./units-on-file.ts";
import { MODELS } from "./model-profiles.ts";
import { callMetconComposer, describeComposedPiece, type ComposedMetcon, type MetconComposerInputs, type MetconComposerOutput, type MetconSlot } from "./metcon-composer.ts";
import {
  auditMetconVariety,
  formatMetconVarietyViolationsForRetry,
  repairComposerEmission,
  stripStructuralRestRows,
} from "./metcon-variety-audits.ts";

import { movementListFor, type WriterPayload } from "./build-writer-payload.ts";
import { blockFormProblems } from "./form-check.ts";
import { writeBlockLoads } from "./written-loads.ts";
import { metconBlockOf, slotsWithoutAPiece } from "./place-metcons.ts";
import type { TrainingDesignInput } from "./training-design-input.ts";

/**
 * Everything the composer is given about the athlete, from the build's
 * payload and plan inputs. ONE builder, used by the real build and by the
 * dry run (metcon-dry-run), so the dry run shows the composer exactly what a
 * build would. Slots and notes are added by the caller.
 */
export function buildComposerInputs(
  payload: WriterPayload,
  tdi: TrainingDesignInput,
  library: { examples: string; articles: string; memberFile: string },
): Omit<MetconComposerInputs, "slots"> {
  return {
    member_file: library.memberFile,
    units: requireUnits(payload.basics.units),
    // The metcon part of the movement list (the whole list when it has no block marks).
    vocabulary: movementListFor(payload, ["metcon"]),
    examples: library.examples,
    articles: library.articles,
    // The athlete's completed Engine sessions, or null. Rebuilt on every
    // generation, so the composer sees their current Engine month.
    engine_active: payload.engine_active,
  };
}

export type AuditOpts = Omit<Parameters<typeof auditMetconVariety>[1], "slots">;

/**
 * THE form check (form-check.ts), run on each composed piece as the block it
 * will be saved as. A miss comes back to the composer, the only writer of a
 * metcon. Each line names its slot (WxDx), which is how a send-back is read.
 */
export function metconFormProblems(pieces: ComposedMetcon[]): string[] {
  return pieces.flatMap((piece) =>
    blockFormProblems(metconBlockOf(piece)).map((p) => `W${piece.week_num}D${piece.day_num} ${p}`)
  );
}

export interface ComposeResult {
  pieces: ComposedMetcon[];
  /** Slots still without a piece after the send-back. A build stops on any. */
  emptySlots: string[];
  violations: string[];
  warnings: string[];
  retried: boolean;
  firstPassViolations: string[];
  repairs: string[];
}

export async function composeMetconsForSlots(opts: {
  inputs: Omit<MetconComposerInputs, "slots">;
  slots: MetconSlot[];
  priorSlots?: MetconSlot[];
  priorPieces?: ComposedMetcon[];
  auditOpts: AuditOpts;
  /** The lifts on the member's profile: every barbell weight in a piece is
   *  worked out from the percentage the composer chose and these
   *  (written-loads.ts, D98). The composer writes no barbell weight. */
  lifts: Record<string, number | null | undefined>;
  logPrefix?: string;
}): Promise<ComposeResult> {
  const tag = opts.logPrefix ?? "[compose-metcons]";
  const prior = opts.priorPieces ?? [];
  const priorSlots = opts.priorSlots ?? [];
  const inputs: MetconComposerInputs = {
    ...opts.inputs,
    slots: opts.slots,
    ...(prior.length ? { already_composed_this_month: prior.map(describeComposedPiece) } : {}),
  };
  const auditOpts = { ...opts.auditOpts, slots: [...priorSlots, ...opts.slots] };
  const newKeys = new Set(opts.slots.map((s) => `${s.week_num}-${s.day_num}`));
  const onlyNew = (all: ComposedMetcon[]) => all.filter((m) => newKeys.has(`${m.week_num}-${m.day_num}`));

  const composeRepaired = async (retryViolations?: string) => {
    const raw = await callMetconComposer(inputs, { model: MODELS.fable, ...(retryViolations ? { retryViolations } : {}) });
    const { output, repairs } = repairComposerEmission(raw);
    if (repairs.length) console.warn(`${tag} composer emission repaired: ${repairs.join(" | ")}`);
    const strippedRest = stripStructuralRestRows(output);
    if (strippedRest > 0) console.log(`${tag} stripped ${strippedRest} structural Rest row(s)`);
    // The month as the audit sees it: what was written before + what was just composed.
    output.metcons = [...prior, ...onlyNew(output.metcons)];
    return { output, repairs };
  };

  // What code counts across the month, plus the form of each new piece.
  const check = (o: MetconComposerOutput) => {
    // The weights first: the form check and the counts read the piece as it will be saved.
    const loads = onlyNew(o.metcons).map((piece) => writeBlockLoads({ block_type: "metcon", movements: piece.movements }, opts.lifts, requireUnits(opts.inputs.units), `W${piece.week_num}D${piece.day_num}`));
    const loadLines = loads.flatMap((l) => l.log);
    if (loadLines.length) console.log(`${tag} barbell weights written by the app:\n  - ${loadLines.join("\n  - ").slice(0, 4000)}`);
    const counts = auditMetconVariety(o, auditOpts);
    const form = metconFormProblems(onlyNew(o.metcons));
    return { violations: [...counts.violations, ...form, ...loads.flatMap((l) => l.problems)], warnings: counts.warnings };
  };
  let { output, repairs } = await composeRepaired();
  let audit = check(output);
  let retried = false;
  let firstPassViolations: string[] = [];
  if (audit.violations.length > 0) {
    retried = true;
    firstPassViolations = audit.violations;
    console.warn(`${tag} metcon misses (sending back once): ${audit.violations.join(" | ")}`);
    const retry = await composeRepaired(formatMetconVarietyViolationsForRetry(audit.violations));
    output = retry.output;
    repairs = [...repairs, ...retry.repairs];
    audit = check(output);
    // Nothing content-shaped fails a job, and no composed piece is deleted
    // or rewritten by another writer: what is left after the send-back ships
    // and is recorded.
    if (audit.violations.length > 0) console.warn(`${tag} metcon misses remain (accepting): ${audit.violations.join(" | ")}`);
  }
  if (audit.warnings.length) console.log(`${tag} metcon warnings: ${audit.warnings.join(" | ")}`);
  const pieces = onlyNew(output.metcons);
  return { pieces, emptySlots: slotsWithoutAPiece(opts.slots, pieces), violations: audit.violations, warnings: audit.warnings, retried, firstPassViolations, repairs };
}

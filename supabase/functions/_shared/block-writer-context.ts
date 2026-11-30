/**
 * block-writer-context — what the block writer is given about the athlete and
 * the plan, read fresh for a change (block-writer.ts).
 *
 * The athlete's file is the same one the generator builds
 * (buildWriterPayload), with the movement list by block type added the way
 * generate-program-v3 adds it. The month's plan and its composed metcons are
 * the ones stored when the month was built.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildWriterPayload, fetchMovementsByBlock, type WriterPayload } from "./build-writer-payload.ts";
import type { ComposedMetcon } from "./metcon-composer.ts";

export interface BlockWriterContext {
  payload: WriterPayload;
  /** The plan's day for (week, day), or null when the month has no stored plan. */
  planDay: (weekNum: number | null | undefined, dayNum: number | null | undefined) => unknown | null;
  /** The composer's piece for (week, day), or null. */
  composed: (weekNum: number | null | undefined, dayNum: number | null | undefined) => ComposedMetcon | null;
}

/** Pure: the plan's entry for one day. */
export function planDayOf(skeleton: unknown, weekNum: number | null | undefined, dayNum: number | null | undefined): unknown | null {
  const weeks = (skeleton as { weeks?: Array<{ week_num?: number; days?: Array<{ day_num?: number }> }> } | null)?.weeks ?? [];
  return weeks.find((w) => w.week_num === weekNum)?.days?.find((d) => d.day_num === dayNum) ?? null;
}

/** Pure: the composed metcon for one day. */
export function composedOf(pieces: unknown, weekNum: number | null | undefined, dayNum: number | null | undefined): ComposedMetcon | null {
  const list = Array.isArray(pieces) ? pieces as ComposedMetcon[] : [];
  return list.find((p) => p.week_num === weekNum && p.day_num === dayNum) ?? null;
}

export async function loadBlockWriterContext(
  supa: SupabaseClient,
  userId: string,
  at: { programId: string; month: number },
  opts: { readOnly?: boolean } = {},
): Promise<BlockWriterContext> {
  const [payload, byBlock, { data: month }] = await Promise.all([
    buildWriterPayload(supa, userId, {
      includeAllResults: false,
      includeEvaluations: false,
      monthNumber: at.month,
      programId: at.programId,
      // A dry run reads the athlete's file without saving a new version of it.
      readOnly: opts.readOnly === true,
    }),
    fetchMovementsByBlock(supa).catch(() => null),
    supa.from("program_month_skeletons")
      .select("skeleton, composed_metcons")
      .eq("program_id", at.programId)
      .eq("month_number", at.month)
      .maybeSingle(),
  ]);
  const stored = (month ?? {}) as { skeleton?: unknown; composed_metcons?: unknown };
  return {
    payload: { ...payload, vocabulary_by_block: byBlock },
    planDay: (w, d) => planDayOf(stored.skeleton, w, d),
    composed: (w, d) => composedOf(stored.composed_metcons, w, d),
  };
}

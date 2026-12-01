/**
 * block-writer-context — what the block writer needs besides the member's
 * file: the units, the session length and the movement list, read fresh for a
 * change (block-writer.ts).
 *
 * It does NOT load the month's plan or the composer's design (founder,
 * 2026-12-01: "the change writer shouldn't even know about the preceding
 * steps"). The change writer is shown what is written now and nothing about
 * how it came to be: shown the original design of a metcon the member had
 * since changed, it put the original back.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildWriterPayload, fetchMovementsByBlock, type WriterPayload } from "./build-writer-payload.ts";

export interface BlockWriterContext {
  payload: WriterPayload;
}

export async function loadBlockWriterContext(
  supa: SupabaseClient,
  userId: string,
  at: { programId: string; month: number },
  opts: { readOnly?: boolean } = {},
): Promise<BlockWriterContext> {
  const [payload, byBlock] = await Promise.all([
    buildWriterPayload(supa, userId, {
      includeAllResults: false,
      includeEvaluations: false,
      monthNumber: at.month,
      programId: at.programId,
      // A dry run reads the athlete's file without saving a new version of it.
      readOnly: opts.readOnly === true,
    }),
    fetchMovementsByBlock(supa).catch(() => null),
  ]);
  return { payload: { ...payload, vocabulary_by_block: byBlock } };
}

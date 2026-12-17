/**
 * block-edit-after — what follows a saved block change, wherever it was saved
 * (the chat, when the coach changes a block; apply-block-edit, on an old
 * card's Apply or an Undo).
 *
 * A changed metcon's finish-time prediction describes a workout that no
 * longer exists: applyBlockProposal nulls it, and this refills it in the
 * background (or leaves it null, honestly). The changed structure is a new
 * identity, so it also enqueues for a signature (every workout gets one —
 * ruling 2026-11-05). Best-effort: it never throws and never delays the reply.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { BlockPrescription } from "./v2-output-schema.ts";
import { loadMemberProfile, type ProfileRow, type Section } from "./member-record.ts";
import { refreshMetconBenchmark } from "./block-edit.ts";
import { enqueueSignatureDraftForBlock, formatEnqueueStats, triggerDraftWorker } from "./signature-draft-queue.ts";

export function refreshChangedMetconsInBackground(
  supa: SupabaseClient,
  userId: string,
  changed: Array<{ block_id: string; block: BlockPrescription }>,
  origin: string,
  /** The member's profile, when the caller has already read it for this
   *  request (the chat has). Not given: read here, from the member record. */
  profile?: Section<ProfileRow | null>,
): void {
  const metcons = changed.filter((c) => c.block.block_type === "metcon");
  if (metcons.length === 0) return;
  const work = (async () => {
    try {
      // A read that failed: the prediction is left empty rather than worked
      // out for the wrong gender. (A member with no gender on file gets none.)
      const read = profile ?? await loadMemberProfile(supa, userId);
      const prof = read.data;
      const profileFailed = read.status === "failed";
      if (profileFailed) {
        console.error(JSON.stringify({ tag: "profile_read_failed", fn: origin, user: userId, effect: "finish-time prediction not refreshed", error: read.error ?? null }));
      }
      let enqueued = 0;
      for (const c of metcons) {
        if (!profileFailed) await refreshMetconBenchmark(supa, c.block_id, c.block, (prof as { gender?: string | null } | null)?.gender ?? null, (prof as { units?: string | null } | null)?.units ?? null);
        const stats = await enqueueSignatureDraftForBlock(supa, c.block, origin);
        console.log(`[${origin}] signature enqueue: ${formatEnqueueStats(stats)}`);
        enqueued += stats.enqueued;
      }
      if (enqueued > 0) await triggerDraftWorker(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    } catch (e) {
      console.warn(`[${origin}] after-change refresh failed: ${(e as Error).message}`);
    }
  })();
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work);
}

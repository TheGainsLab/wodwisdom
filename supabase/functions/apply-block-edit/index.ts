/**
 * apply-block-edit: resolve a chat-coach block proposal (ai_edit_log row).
 *
 *   { ai_edit_log_id, action: "apply" }   → write the proposal into the block,
 *       mark the log row accepted, and (metcons) null-then-recompute the
 *       expected_benchmark in the background.
 *   { ai_edit_log_id, action: "decline" } → mark the log row refused.
 *   { ai_edit_log_ids: [...], decline_ids?: [...], action } → the same for a
 *       card with several blocks (2026-11-28). Every block is checked before
 *       any is written; the answer lists what was applied and what failed.
 *
 * Server-side (not the client's direct table writes the old AI Edit used)
 * because the benchmark recompute needs the Anthropic key, and because
 * write + log-mark + benchmark-null belong in one place. Ownership is
 * enforced by walking block → workout → program → user.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { ARCHIVED_PROGRAM_ERROR, isProgramDayArchived } from "../_shared/program-archive.ts";
import {
  applyBlockProposal,
  loadOwnedBlock,
  refreshMetconBenchmark,
  requestedIds,
} from "../_shared/block-edit.ts";
import type { BlockPrescription } from "../_shared/v2-output-schema.ts";
import {
  enqueueSignatureDraftForBlock,
  formatEnqueueStats,
  triggerDraftWorker,
} from "../_shared/signature-draft-queue.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(body: unknown, cors: Record<string, string>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing authorization header" }, cors, 401);

    const supa = createClient(SUPABASE_URL, SUPABASE_KEY);
    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json({ error: "Invalid token" }, cors, 401);

    const body = await req.json();
    const action = body?.action;
    // One id (a card with one block, and every copy of the app loaded before
    // 2026-11-28) or a list (a card with several blocks).
    const many = Array.isArray(body?.ai_edit_log_ids);
    const ids = requestedIds(body);
    if (ids.length === 0) return json({ error: "ai_edit_log_id is required" }, cors, 400);
    if (action !== "apply" && action !== "decline") return json({ error: 'action must be "apply" or "decline"' }, cors, 400);
    // Blocks the athlete unticked on a card they applied: marked refused.
    const declineIds = action === "apply" ? requestedIds({ ai_edit_log_ids: body?.decline_ids }).filter((id) => !ids.includes(id)) : [];

    const { data: rows } = await supa
      .from("ai_edit_log")
      .select("id, user_id, block_id, proposal, outcome")
      .in("id", [...ids, ...declineIds]);
    const mine = ((rows ?? []) as Array<{ id: string; user_id: string; block_id: string; proposal: unknown; outcome: string | null }>)
      .filter((r) => r.user_id === user.id);
    const rowOf = new Map(mine.map((r) => [r.id, r]));
    if (ids.some((id) => !rowOf.has(id))) return json({ error: "Proposal not found" }, cors, 404);
    const logRows = ids.map((id) => rowOf.get(id)!);
    if (logRows.some((r) => r.outcome != null)) return json({ error: "Proposal already resolved", code: "ALREADY_RESOLVED" }, cors, 409);

    const now = () => new Date().toISOString();
    const refuse = async (which: string[]) => {
      const open = which.filter((id) => rowOf.get(id)?.outcome == null);
      if (open.length > 0) {
        await supa.from("ai_edit_log").update({ outcome: "refused", resolved_at: now() }).in("id", open);
      }
    };

    if (action === "decline") {
      await refuse(ids);
      return json({ ok: true, outcome: "refused" }, cors);
    }

    // apply — verify EVERY block still belongs to this athlete before any is
    // written, so a card is not half applied because one block was refused.
    for (const logRow of logRows) {
      const owned = await loadOwnedBlock(supa, logRow.block_id, user.id);
      if (!owned) {
        // loadOwnedBlock also refuses a block in an archived program (view
        // only, 2026-11-21) — say that, rather than "not found".
        const { data: blk } = await supa
          .from("program_blocks_v2").select("program_workout_id").eq("id", logRow.block_id).maybeSingle();
        if (await isProgramDayArchived(supa, blk?.program_workout_id as string | undefined)) {
          return json({ error: ARCHIVED_PROGRAM_ERROR, code: "PROGRAM_ARCHIVED" }, cors, 409);
        }
        return json({ error: "Block not found" }, cors, 404);
      }
    }

    // Saved one after another (there is no transaction across blocks). A save
    // that fails is reported by id; the ones before it stay applied.
    const applied: string[] = [];
    const failed: Array<{ ai_edit_log_id: string; error: string }> = [];
    for (const logRow of logRows) {
      try {
        await applyBlockProposal(supa, logRow.block_id, logRow.proposal as BlockPrescription);
        await supa.from("ai_edit_log").update({ outcome: "accepted", resolved_at: now() }).eq("id", logRow.id);
        applied.push(logRow.id);
      } catch (e) {
        failed.push({ ai_edit_log_id: logRow.id, error: (e as Error).message });
      }
    }
    await refuse(declineIds);
    // A one-block request keeps the answer it always had: an error when its save fails.
    if (!many && failed.length > 0) throw new Error(failed[0].error);

    // Benchmark refresh runs after the response — the athlete's Apply is
    // instant; the prediction refills seconds later (or stays null, honestly).
    // The edited structure is a new identity, so it also enqueues for a
    // signature (every workout gets one — ruling 2026-11-05). Best-effort.
    const metcons = logRows.filter((r) => applied.includes(r.id) && (r.proposal as BlockPrescription).block_type === "metcon");
    if (metcons.length > 0) {
      const { data: prof } = await supa
        .from("athlete_profiles").select("gender").eq("user_id", user.id).maybeSingle();
      // deno-lint-ignore no-explicit-any
      (globalThis as any).EdgeRuntime?.waitUntil?.((async () => {
        let enqueued = 0;
        for (const logRow of metcons) {
          const proposal = logRow.proposal as BlockPrescription;
          await refreshMetconBenchmark(supa, logRow.block_id, proposal, prof?.gender ?? null);
          const stats = await enqueueSignatureDraftForBlock(supa, proposal, "apply-block-edit");
          console.log(`[apply-block-edit] signature enqueue: ${formatEnqueueStats(stats)}`);
          enqueued += stats.enqueued;
        }
        if (enqueued > 0) await triggerDraftWorker(SUPABASE_URL, SUPABASE_KEY);
      })());
    }

    return json({ ok: failed.length === 0, outcome: "accepted", applied, failed }, cors);
  } catch (e) {
    return json({ error: (e as Error).message }, cors, 500);
  }
});

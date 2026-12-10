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
 *   { ai_edit_log_ids: [...], note_id?, action: "undo" } → put each block
 *       back as it was before the coach changed it, and remove the standing
 *       note saved with the change (2026-11-29).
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
  requestedIds,
} from "../_shared/block-edit.ts";
import type { BlockPrescription } from "../_shared/v2-output-schema.ts";
import { refreshChangedMetconsInBackground } from "../_shared/block-edit-after.ts";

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
    // An Undo may name no block: a request kept for later weeks with no written block changed.
    const noteOnlyUndo = action === "undo" && typeof body?.note_id === "string" && body.note_id !== "";
    if (ids.length === 0 && !noteOnlyUndo) return json({ error: "ai_edit_log_id is required" }, cors, 400);
    if (action !== "apply" && action !== "decline" && action !== "undo") return json({ error: 'action must be "apply", "decline" or "undo"' }, cors, 400);
    // Blocks the athlete unticked on a card they applied: marked refused.
    const declineIds = action === "apply" ? requestedIds({ ai_edit_log_ids: body?.decline_ids }).filter((id) => !ids.includes(id)) : [];

    const { data: rows } = await supa
      .from("ai_edit_log")
      .select("id, user_id, block_id, proposal, original, outcome")
      .in("id", [...ids, ...declineIds]);
    const mine = ((rows ?? []) as Array<{ id: string; user_id: string; block_id: string; proposal: unknown; original: unknown; outcome: string | null }>)
      .filter((r) => r.user_id === user.id);
    const rowOf = new Map(mine.map((r) => [r.id, r]));
    if (ids.some((id) => !rowOf.has(id))) return json({ error: "Proposal not found" }, cors, 404);
    const logRows = ids.map((id) => rowOf.get(id)!);

    // ── Undo (2026-11-29): the coach now saves a change at once and the
    // athlete gets an Undo. It puts each block back as the log row recorded
    // it, and removes the standing note saved with the change. A block that
    // has been changed again since is left alone: undoing an older change
    // would wipe the newer one.
    if (action === "undo") {
      const undone: string[] = [];
      const skipped: Array<{ ai_edit_log_id: string; reason: string }> = [];
      const restored: Array<{ block_id: string; block: BlockPrescription }> = [];
      for (const row of logRows) {
        if (row.outcome !== "accepted") { skipped.push({ ai_edit_log_id: row.id, reason: "not an applied change" }); continue; }
        const { data: newest } = await supa
          .from("ai_edit_log").select("id").eq("block_id", row.block_id).eq("outcome", "accepted")
          .order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (newest?.id !== row.id) { skipped.push({ ai_edit_log_id: row.id, reason: "changed again since" }); continue; }
        if (!(await loadOwnedBlock(supa, row.block_id, user.id))) { skipped.push({ ai_edit_log_id: row.id, reason: "block not found" }); continue; }
        try {
          await applyBlockProposal(supa, row.block_id, row.original as BlockPrescription);
          // An Undo is recorded as one (2026-12-10), with when: the coach
          // is told of it (coach-changes-text.ts). Until then it was saved
          // as "refused", the same as a change that never applied.
          await supa.from("ai_edit_log").update({ outcome: "undone", resolved_at: new Date().toISOString() }).eq("id", row.id);
          undone.push(row.id);
          restored.push({ block_id: row.block_id, block: row.original as BlockPrescription });
        } catch (e) {
          skipped.push({ ai_edit_log_id: row.id, reason: (e as Error).message });
        }
      }
      let noteRemoved = false;
      const noteId = typeof body?.note_id === "string" ? body.note_id : "";
      if (noteId && (undone.length > 0 || ids.length === 0)) {
        const { data: gone } = await supa
          .from("coach_notes").delete().eq("id", noteId).eq("user_id", user.id).eq("source", "coach").select("id");
        noteRemoved = (gone ?? []).length > 0;
      }
      refreshChangedMetconsInBackground(supa, user.id, restored, "apply-block-edit");
      return json({ ok: skipped.length === 0 && (ids.length > 0 || noteRemoved), outcome: "undone", undone, skipped, note_removed: noteRemoved }, cors);
    }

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

    // Finish-time prediction and signature refill after the response.
    refreshChangedMetconsInBackground(
      supa, user.id,
      logRows.filter((r) => applied.includes(r.id)).map((r) => ({ block_id: r.block_id, block: r.proposal as BlockPrescription })),
      "apply-block-edit",
    );

    return json({ ok: failed.length === 0, outcome: "accepted", applied, failed }, cors);
  } catch (e) {
    return json({ error: (e as Error).message }, cors, 500);
  }
});

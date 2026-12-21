/**
 * A member's hand edits to their written program, saved by the server
 * (stage 7b). Until 2026-12-18 the browser wrote these rows itself, and the
 * only check was the database's own row rule.
 *
 *   movement_update  change fields of one written movement
 *   block_update     change the scheme line of one written block
 *   movement_add     add a movement to the end of a block
 *   movement_remove  remove one movement
 *   rename           rename a program
 *   delete           delete a program (admin accounts only, as on the page)
 *
 * A day can be changed only when it is in a program the member owns, the
 * program is not archived, and the day has not been trained (owner,
 * 2026-12-18: a day already logged cannot be edited). "Trained" is the one
 * rule in day-trained-rule.ts. A read that fails refuses the change; it never
 * reads as "not trained".
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  pullBlockMovementOrders, pullBlockPlace, pullIsAdmin, pullMovementBlockId, pullPositionProgram,
  pullProgramDay, pullTrainedRows, type WrittenBlockPlace,
} from "./member-record.ts";
import { trainedDayLogs } from "./day-trained-rule.ts";

export const PROGRAM_EDIT_WORDS = {
  unsaved: "Your change could not be saved. Try again.",
  notFound: "That part of your program could not be found.",
  archived: "This program is archived, so it can't be changed.",
  logged: "This day is already logged, so it can't be changed.",
  fixedBlock: "This block can't be changed.",
  field: "That value can't be saved.",
  name: "A movement needs a name.",
  admin: "Only an admin can delete a program.",
  undeleted: "The program could not be deleted. Try again.",
};
const W = PROGRAM_EDIT_WORDS;

/** Blocks nobody edits by hand (the page shows no edit button for them). */
export const FIXED_BLOCK_TYPES = ["warm-up", "cool-down", "mobility", "active-recovery"];

/** What the page shows of a movement: returned for a movement just added. */
export const MOVEMENT_COLUMNS =
  "id, block_id, movement, sets, reps, rep_scheme, calories, cal_scheme, max_effort, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, sort_order";

export const NEW_MOVEMENT_NAME = "New movement";
export const UNNAMED_PROGRAM = "Untitled Program";

export interface EditAnswer { status: number; body: Record<string, unknown> }
const refuse = (error: string, status = 400): EditAnswer => ({ status, body: { ok: false, error } });
const idOf = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

const wholeFrom = (lo: number) => (v: unknown) => v === null || (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= 32767);
const amount = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);

/** Each movement field a member may change by hand, and what it may hold. */
const MOVEMENT_FIELDS: Record<string, (v: unknown) => boolean> = {
  movement: (v) => typeof v === "string" && v.trim() !== "" && v.length <= 200,
  // The tag is the AI's answer for the old name: a hand edit may only clear it.
  counts_toward: (v) => v === null,
  sets: wholeFrom(0),
  reps: wholeFrom(1),
  rep_scheme: (v) => v === null || (Array.isArray(v) && v.length > 0 && v.length <= 50 && v.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 1000)),
  calories: wholeFrom(0),
  weight: amount,
  weight_unit: (v) => v === "lbs" || v === "kg",
  // The percentage belonged to the weight the program wrote: a hand edit may only clear it.
  target_pct_1rm: (v) => v === null,
  distance: amount,
  distance_unit: (v) => v === null || v === "m" || v === "ft",
  scaling_note: (v) => v === null || (typeof v === "string" && v.length <= 2000),
};

/** Pure: the fields to save, or the words for what is wrong with them. A new
 *  name always clears the tag, whatever was sent; a scheme sets the reps to
 *  its sum; a weight or unit change clears the percentage. */
export function readMovementPatch(patch: unknown): { fields: Record<string, unknown> } | { problem: string } {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { problem: W.field };
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const fits = MOVEMENT_FIELDS[k];
    if (!fits) return { problem: W.field };
    if (!fits(v)) return { problem: k === "movement" ? W.name : W.field };
    fields[k] = k === "movement" ? (v as string).trim() : v;
  }
  if (Object.keys(fields).length === 0) return { problem: W.field };
  if ("movement" in fields) fields.counts_toward = null;
  // Worked out here, not by the page (build 20). Reps typed as a scheme
  // ("21-15-9"): the reps are its sum. A weight or unit changed by hand: the
  // percentage of a max belonged to the weight the program wrote, so it goes.
  if (Array.isArray(fields.rep_scheme)) fields.reps = (fields.rep_scheme as number[]).reduce((a, b) => a + b, 0);
  if ("weight" in fields || "weight_unit" in fields) fields.target_pct_1rm = null;
  return { fields };
}

/** Pure: the scheme line to save, or the words for what is wrong. */
export function readBlockPatch(patch: unknown): { fields: Record<string, unknown> } | { problem: string } {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { problem: W.field };
  const keys = Object.keys(patch as Record<string, unknown>);
  if (keys.length !== 1 || keys[0] !== "block_scheme") return { problem: W.field };
  const v = (patch as Record<string, unknown>).block_scheme;
  if (v === null) return { fields: { block_scheme: null } };
  if (typeof v !== "string" || v.length > 500) return { problem: W.field };
  return { fields: { block_scheme: v.trim() === "" ? null : v.trim() } };
}

/** Pure: where a movement added to a block goes: after the last one. */
export function nextOrder(used: number[]): number {
  return used.length === 0 ? 0 : Math.max(...used) + 1;
}

/** The block, when the member may change it; otherwise the refusal. */
async function changeableBlock(supa: SupabaseClient, userId: string, blockId: string): Promise<{ block: WrittenBlockPlace } | { refusal: EditAnswer }> {
  const block = await pullBlockPlace(supa, blockId);
  if (!block) return { refusal: refuse(W.notFound, 404) };
  const day = await pullProgramDay(supa, userId, block.program_workout_id);
  if (!day) return { refusal: refuse(W.notFound, 404) };
  if (day.archived_at != null) return { refusal: refuse(W.archived, 409) };
  if (FIXED_BLOCK_TYPES.includes(block.block_type ?? "")) return { refusal: refuse(W.fixedBlock, 409) };
  const rows = await pullTrainedRows(supa, userId, [day.id]);
  if (trainedDayLogs(rows.logs, rows.savedBlocks).has(day.id)) return { refusal: refuse(W.logged, 409) };
  return { block };
}

export async function saveProgramEdit(supa: SupabaseClient, userId: string, body: Record<string, unknown>): Promise<EditAnswer> {
  const fail = (what: string, message: string | undefined, words = W.unsaved): EditAnswer => {
    console.error(`[program-edit] ${what}:`, message);
    return refuse(words, 500);
  };

  if (body.action === "movement_update" || body.action === "movement_remove") {
    const movementId = idOf(body.movement_id);
    if (!movementId) return refuse(W.notFound, 404);
    const read = body.action === "movement_update" ? readMovementPatch(body.patch) : null;
    if (read && "problem" in read) return refuse(read.problem);
    const blockId = await pullMovementBlockId(supa, movementId);
    if (!blockId) return refuse(W.notFound, 404);
    const ok = await changeableBlock(supa, userId, blockId);
    if ("refusal" in ok) return ok.refusal;
    const res = read
      ? await supa.from("program_movements_v2").update(read.fields).eq("id", movementId).eq("block_id", blockId).select("id")
      : await supa.from("program_movements_v2").delete().eq("id", movementId).eq("block_id", blockId).select("id");
    if (res.error) return fail(body.action as string, res.error.message);
    if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
    return { status: 200, body: read ? { ok: true, saved: read.fields } : { ok: true } };
  }

  if (body.action === "block_update" || body.action === "movement_add") {
    const blockId = idOf(body.block_id);
    if (!blockId) return refuse(W.notFound, 404);
    const read = body.action === "block_update" ? readBlockPatch(body.patch) : null;
    if (read && "problem" in read) return refuse(read.problem);
    const ok = await changeableBlock(supa, userId, blockId);
    if ("refusal" in ok) return ok.refusal;
    if (read) {
      const res = await supa.from("program_blocks_v2").update(read.fields).eq("id", blockId).select("id");
      if (res.error) return fail("block_update", res.error.message);
      if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
      return { status: 200, body: { ok: true, saved: read.fields } };
    }
    const order = nextOrder(await pullBlockMovementOrders(supa, blockId));
    const added = await supa.from("program_movements_v2")
      .insert({ block_id: blockId, movement: NEW_MOVEMENT_NAME, sort_order: order }).select(MOVEMENT_COLUMNS).single();
    if (added.error || !added.data) return fail("movement_add", added.error?.message);
    return { status: 200, body: { ok: true, movement: added.data } };
  }

  if (body.action === "rename" || body.action === "delete") {
    const programId = idOf(body.program_id);
    if (!programId) return refuse(W.notFound, 404);
    const program = await pullPositionProgram(supa, userId, programId);
    if (!program) return refuse(W.notFound, 404);
    if (body.action === "rename") {
      if (program.archived_at != null) return refuse(W.archived, 409);
      if (typeof body.name !== "string" || body.name.length > 200) return refuse(W.field);
      const name = body.name.trim() || UNNAMED_PROGRAM;
      const res = await supa.from("programs").update({ name }).eq("id", programId).eq("user_id", userId).select("id");
      if (res.error) return fail("rename", res.error.message);
      if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
      return { status: 200, body: { ok: true, name } };
    }
    if (!(await pullIsAdmin(supa, userId))) return refuse(W.admin, 403);
    const res = await supa.from("programs").delete().eq("id", programId).eq("user_id", userId).select("id");
    if (res.error) return fail("delete", res.error.message, W.undeleted);
    if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
    return { status: 200, body: { ok: true } };
  }

  return refuse(W.unsaved);
}

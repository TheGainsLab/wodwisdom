/**
 * The member's calendar, saved by the server (stage 7b): a program day or an
 * Engine day put on a date, moved, or taken off. Until 2026-12-18 the browser
 * wrote these rows itself, from two places with two wordings for the same
 * refusal.
 *
 *   add_program_day  { workout_id, date }         a day of a program they own
 *   add_engine_day   { engine_workout_id, date, position? }   position: the day of their Engine program it is
 *   move             { id, date }                 one of their own calendar rows
 *   remove           { id }
 *
 * The database allows one program day and one Engine session per date, and
 * an Engine day on the calendar once; a save that breaks one of those is
 * refused with the words below.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pullEngineDayPosition, pullProgramDay } from "./member-record.ts";

export const SCHEDULE_WORDS = {
  unsaved: "Your calendar could not be changed. Try again.",
  date: "Choose a valid date.",
  notFound: "That could not be found.",
  programDateTaken: "That date already has a program day scheduled.",
  engineDateTaken: "That date already has an Engine session scheduled.",
  engineOnce: "That Engine day is already on your calendar.",
};
const W = SCHEDULE_WORDS;

export interface ScheduleAnswer { status: number; body: Record<string, unknown> }
const refuse = (error: string, status = 400): ScheduleAnswer => ({ status, body: { ok: false, error } });
const idOf = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
const realDate = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === v ? v : null;
};

type DbError = { code?: string; message?: string } | null;
/** Pure: the answer for a write the database refused. */
export function refusalFor(error: DbError, engine: boolean): ScheduleAnswer {
  if (error?.code === "23505") {
    if (!engine) return refuse(W.programDateTaken, 409);
    return refuse((error.message ?? "").includes("engine_once") ? W.engineOnce : W.engineDateTaken, 409);
  }
  // 23503: the Engine day named does not exist.
  if (error?.code === "23503") return refuse(W.notFound, 404);
  console.error("[schedule-save] write:", error?.message);
  return refuse(W.unsaved, 500);
}

const ROW = "id, scheduled_date, program_workout_id, engine_workout_id";
type Row = { id: string; scheduled_date: string; program_workout_id: string | null; engine_workout_id: string | null };

export async function saveSchedule(supa: SupabaseClient, userId: string, body: Record<string, unknown>): Promise<ScheduleAnswer> {
  const done = (r: Row): ScheduleAnswer => ({ status: 200, body: { ok: true, id: r.id, scheduled_date: r.scheduled_date } });

  if (body.action === "remove") {
    const id = idOf(body.id);
    if (!id) return refuse(W.notFound, 404);
    const res = await supa.from("training_schedule").delete().eq("id", id).eq("user_id", userId).select("id");
    if (res.error) return refusalFor(res.error, false);
    if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
    return { status: 200, body: { ok: true } };
  }

  const date = realDate(body.date);
  if (!date) return refuse(W.date);

  if (body.action === "move") {
    const id = idOf(body.id);
    if (!id) return refuse(W.notFound, 404);
    const res = await supa.from("training_schedule").update({ scheduled_date: date }).eq("id", id).eq("user_id", userId).select(ROW);
    // Which of the two kinds the row is decides the words; the page says which it moved.
    if (res.error) return refusalFor(res.error, body.source === "engine");
    const rows = (res.data ?? []) as Row[];
    return rows.length === 0 ? refuse(W.notFound, 404) : done(rows[0]);
  }

  if (body.action === "add_program_day") {
    const workoutId = idOf(body.workout_id);
    if (!workoutId || !(await pullProgramDay(supa, userId, workoutId))) return refuse(W.notFound, 404);
    const res = await supa.from("training_schedule")
      .insert({ user_id: userId, program_workout_id: workoutId, scheduled_date: date }).select(ROW).single();
    return res.error || !res.data ? refusalFor(res.error, false) : done(res.data as Row);
  }

  if (body.action === "add_engine_day") {
    const engineId = idOf(body.engine_workout_id);
    if (!engineId) return refuse(W.notFound, 404);
    const row = { user_id: userId, engine_workout_id: engineId, scheduled_date: date };
    // Which day of their program it is, saved here where it is known (D121):
    // the page names the day it offered, and it is kept only when it checks.
    const at = await pullEngineDayPosition(supa, userId, engineId, body.position);
    let res = at
      ? await supa.from("training_schedule").insert({ ...row, engine_position: at.position, engine_program: at.program }).select(ROW).single()
      : await supa.from("training_schedule").insert(row).select(ROW).single();
    // Before the two columns exist (statement 20261219140000) the day is saved without them.
    if (at && res.error && /engine_position|engine_program/.test(res.error.message ?? "")) res = await supa.from("training_schedule").insert(row).select(ROW).single();
    return res.error || !res.data ? refusalFor(res.error, true) : done(res.data as Row);
  }

  return refuse(W.unsaved);
}

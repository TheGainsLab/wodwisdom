/**
 * day-log — what the member has logged on one program day and where the day
 * stands, finished (stage 4b-1).
 *
 * Body: { day_id: string }
 * Returns {
 *   log_id   the member's newest log on the day, or null with none;
 *   units    the member's unit, "lbs" or "kg";
 *   blocks   each saved block with its sets, keyed by its place in the day;
 *   forms    each loggable written block's logging form (log-form.ts): its
 *            set rows, holding what was saved or what is written, and what
 *            was tapped;
 *   ticks    the written movements that have a saved set, by block;
 *   day      DayLogAnswer (day-log-answer.ts): blocks logged, blocks left,
 *            trained, complete;
 *   rounds_and_reps  the places of the metcons whose capped progress can be
 *            typed as rounds and reps (capped-progress.ts): the written piece
 *            has a round of one size.
 * }
 * A day that is not in one of the member's programs answers 404.
 *
 * The day page used to read the log, its blocks and its sets from the
 * database itself and work the day's progress out in the browser.
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy day-log --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { dayLogState } from "../_shared/day-log-answer.ts";
import { loadMemberProfile, pullDayLogBlocks, pullDayLogId, pullProgramDay, pullWrittenDayBlocks, pullWrittenMovements } from "../_shared/member-record.ts";
import { roundSizeOf } from "../_shared/capped-progress.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: { user }, error: authErr } = await supa.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({})) as { day_id?: unknown };
    const dayId = typeof body.day_id === "string" && body.day_id !== "" ? body.day_id : null;
    if (!dayId) return json({ error: "Missing day_id" }, 400);
    const day = await pullProgramDay(supa, user.id, dayId);
    if (!day) return json({ error: "Day not found" }, 404);

    const [written, logId, profile] = await Promise.all([
      pullWrittenDayBlocks(supa, dayId),
      pullDayLogId(supa, user.id, dayId),
      loadMemberProfile(supa, user.id),
    ]);
    // The unit is the member's own. A profile that could not be read is a
    // failed answer, not pounds.
    if (profile.status === "failed") throw new Error(`profile: ${profile.error ?? "read failed"}`);
    const units = (profile.data as { units?: string } | null)?.units === "kg" ? "kg" : "lbs";
    const [rows, movements] = await Promise.all([
      logId ? pullDayLogBlocks(supa, logId) : Promise.resolve([]),
      pullWrittenMovements(supa, written.map((w) => w.id)),
    ]);

    const metcons = written.filter((w) => w.block_type === "metcon");
    const roundsAndReps = metcons.filter((w) => roundSizeOf(movements.filter((m) => m.block_id === w.id)) != null).map((w) => w.sort_order);

    return json({ log_id: logId, units, rounds_and_reps: roundsAndReps, ...dayLogState({ written, movements, rows, units }) });
  } catch (e) {
    console.error("day-log error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});

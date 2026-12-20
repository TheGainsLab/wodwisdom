/**
 * engine-day-open — one Engine day, laid out for the day screen.
 *
 * Owner, 2026-12-19 (C1): the server sends the day fully laid out; the browser
 * runs the clock and collects what the member types. Before this the page
 * worked out for itself which day sits at a position, its month, whether it
 * is locked, what comes next, where the month's time trial is, and expanded
 * the day into the parts the timer plays with its own rest rules.
 *
 * Body: { position: number }   the day number the member sees (1..N in their program)
 * Returns:
 *   { no_program: true }                       no Engine program is chosen
 *   { not_found: true, position, ... }         the program has no day there
 *   { position, current_day, months_unlocked, program_length, month, locked,
 *     workout: { id, day_type, set_rest_seconds }, reason,
 *     layout (engine-day-layout.ts), next, time_trial_position, rocket_a }
 * A locked day comes back with no workout and no layout.
 *
 * Reads only. Writes nothing.
 *
 * Deploy: supabase functions deploy engine-day-open
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { openEngineDay } from "../_shared/engine-day-load.ts";
import { dayOpened } from "../_shared/engine-day-opened.ts";
import { pullEngineDayPlace, pullProfileRow } from "../_shared/member-record.ts";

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

    const body = await req.json().catch(() => ({})) as { position?: unknown };
    const position = typeof body.position === "number" && Number.isInteger(body.position) && body.position > 0 ? body.position : null;
    if (position == null) return json({ error: "position is required" }, 400);

    const profile = await pullProfileRow(supa, user.id);
    const track = typeof profile?.engine_program_version === "string" && profile.engine_program_version !== "" ? profile.engine_program_version : null;
    if (!track) return json({ no_program: true });

    const place = await pullEngineDayPlace(supa, user.id, track, position);
    const day = place.inProgram ? await openEngineDay(supa, user.id, { position }) : null;
    return json(dayOpened({ position, profile, place, day: day && !("error" in day) ? day : null }));
  } catch (e) {
    console.error("[engine-day-open]", e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});

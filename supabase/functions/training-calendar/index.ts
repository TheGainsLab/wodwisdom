/**
 * training-calendar — the Training Log's calendar, worked out on the server
 * (stage 4c-1).
 *
 * Body: {}
 * Returns CalendarAnswer (training-calendar-answer.ts):
 *   dates     for each date with anything on it: trained, outside activity,
 *             scheduled, sessions done, the logged sessions and their blocks
 *             on that date, and the schedule rows shown on it;
 *   sessions  for each logged session: its label ("Done", "In progress" or
 *             "Logged"), whether work was logged in it, whether it is view
 *             only and why, and the day page it is edited on;
 *   worked_block_ids      saved blocks with work in them;
 *   archived_program_ids  the member's archived programs.
 *
 * The Training Log page used to read the logs, their blocks and sets, the
 * member's programs and program days, and work this out in the browser from
 * the newest 200 logs.
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy training-calendar --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { pullCalendarRows, pullMemberTimezone } from "../_shared/member-record.ts";
import { memberDay } from "../_shared/account-status.ts";
import { calendarAnswer } from "../_shared/training-calendar-answer.ts";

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

    // Today is the member's own date. A zone that cannot be read is a failed
    // answer, not another zone's date.
    const zone = await pullMemberTimezone(supa, user.id);
    if (!zone.ok) throw new Error(`timezone: ${zone.error}`);
    const rows = await pullCalendarRows(supa, user.id);
    return json(calendarAnswer({ ...rows, today: memberDay(zone.timezone).date }));
  } catch (e) {
    console.error("training-calendar error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});

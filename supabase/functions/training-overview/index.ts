/**
 * training-overview — the Training Log's Overview figures and its
 * add-training list, worked out on the server (stage 4c-2).
 *
 * Body: { want: "overview" | "pool" | "programs" }
 *
 * "overview" returns OverviewAnswer (training-overview-answer.ts):
 *   counts    sessions done, all time and in the last 30 days, with the
 *             Programming and Engine parts;
 *   programs  the three newest programs: days trained and logged blocks by
 *             kind;
 *   last7     the last 7 days: sessions, blocks by kind, heaviest strength
 *             set.
 * "pool" returns PoolAnswer:
 *   programs, program_days  the written days of live programs that can be
 *             put on the calendar: not trained, not already on it;
 *   engine_done, engine_scheduled_ids  how many times each Engine day has
 *             been done, and the Engine days already on the calendar.
 *
 * The page used to call a database function for the counts, work the last 7
 * days out in the browser from the newest 200 logs, and read programs, days,
 * logs, the schedule and written blocks itself for the add-training list.
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy training-overview --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { pullCalendarRows, pullLoggedWeights, pullMemberTimezone, pullPoolRows, pullProgramDayMonths, pullProgramList } from "../_shared/member-record.ts";
import { memberDay } from "../_shared/account-status.ts";
import { last7StrengthBlockIds, overviewAnswer, poolAnswer, programCounts } from "../_shared/training-overview-answer.ts";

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

    const body = await req.json().catch(() => ({})) as { want?: unknown };
    if (body.want !== "overview" && body.want !== "pool" && body.want !== "programs") return json({ error: "Missing want" }, 400);

    // The program list's counts: workouts per program and per month (build 20).
    if (body.want === "programs") {
      const ids = (await pullProgramList(supa, user.id)).map((p) => p.id);
      return json({ programs: programCounts(ids, await pullProgramDayMonths(supa, ids)) });
    }

    const [rows, programs] = await Promise.all([pullCalendarRows(supa, user.id), pullProgramList(supa, user.id)]);

    if (body.want === "pool") {
      const live = programs.filter((p) => p.archived_at == null);
      const pool = await pullPoolRows(supa, user.id, live.map((p) => p.id));
      return json(poolAnswer({ programs: live, logs: rows.logs, blocks: rows.blocks, ...pool }));
    }

    // The windows run from the member's own date. A zone that cannot be read
    // is a failed answer, not another zone's date.
    const zone = await pullMemberTimezone(supa, user.id);
    if (!zone.ok) throw new Error(`timezone: ${zone.error}`);
    const today = memberDay(zone.timezone).date;
    const weights = await pullLoggedWeights(supa, last7StrengthBlockIds(rows.logs, rows.blocks, today));
    return json(overviewAnswer({ logs: rows.logs, blocks: rows.blocks, engineDates: rows.engineDates, programs, days: rows.days, weights, today }));
  } catch (e) {
    console.error("training-overview error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});

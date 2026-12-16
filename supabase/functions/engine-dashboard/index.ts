/**
 * engine-dashboard — the Engine dashboard, finished (stage 3d).
 *
 * Body: none.
 * Returns {
 *   program_version: string | null,   null = no program chosen yet (the page shows setup)
 *   goal: string | null, ai_sequencing: boolean,
 *   dashboard?: the tiles, Start or its lock notice, and the unlocked months
 *               with their days (engine-dashboard-answer.ts); absent with no program
 * }
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy engine-dashboard --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { dashboardAnswer, type DashboardSession, dashboardSlots } from "../_shared/engine-dashboard-answer.ts";
import { restartAtFor } from "../_shared/engine-restart.ts";
import { engineSettingsOf, pullEngineCatalogDays, pullEngineDayOverrides, pullEngineProgramDays, pullEngineSessions, pullProfileRow, pullSequencedDays } from "../_shared/member-record.ts";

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

    const profile = await pullProfileRow(supa, user.id) as Record<string, unknown> | null;
    const version = typeof profile?.engine_program_version === "string" && profile.engine_program_version !== "" ? profile.engine_program_version : null;
    const goal = typeof profile?.engine_goal === "string" && profile.engine_goal !== "" ? profile.engine_goal : null;
    const ai_sequencing = profile?.engine_ai_sequencing === true;
    if (!version) return json({ program_version: null, goal, ai_sequencing });

    // The program's days are listed under its current id; sessions and the
    // sequencer's days are stored under the version as the profile holds it.
    const track = engineSettingsOf(profile as never).track ?? version;
    const [mapping, sessions, allOverrides] = await Promise.all([
      pullEngineProgramDays(supa, track),
      pullEngineSessions(supa, user.id),
      pullEngineDayOverrides(supa, user.id),
    ]);
    // Only the sequencer's days still in force on this program: a day an
    // Engine reset retired is history, never served (the day page's rule).
    const overrides = allOverrides.filter((o) => o.program_version === version && o.archived_at == null);
    const [catalog, sequenced] = await Promise.all([
      pullEngineCatalogDays(supa, mapping.map((m) => m.engine_workout_day_number).filter((n): n is number => typeof n === "number")),
      pullSequencedDays(supa, overrides),
    ]);

    return json({
      program_version: version,
      goal,
      ai_sequencing,
      dashboard: dashboardAnswer({
        version,
        currentDay: typeof profile?.engine_current_day === "number" ? profile.engine_current_day : null,
        monthsUnlocked: typeof profile?.engine_months_unlocked === "number" ? profile.engine_months_unlocked : null,
        restartAt: restartAtFor(profile?.engine_restarts, version),
        slots: dashboardSlots(mapping, catalog, overrides, sequenced),
        sessions: sessions as DashboardSession[],
      }),
    });
  } catch (e) {
    console.error("engine-dashboard error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});

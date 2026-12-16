/**
 * engine-analytics — the Engine analytics page, finished (stage 3c).
 *
 * Body: none.
 * Returns {
 *   access: "full" | "look_back" | "none",
 *   analytics?: the whole page (engine-analytics-answer.ts); absent when access is "none"
 * }
 * access: "full" = the member has Engine. "look_back" = their Engine access
 * has lapsed but they have completed sessions, which they may still look back
 * at, read-only (founder, 2026-12-13). "none" = neither.
 *
 * Reads only; writes nothing.
 *
 * Deploy: supabase functions deploy engine-analytics --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { pullEngineSessions, pullEngineTimeTrials, pullEntitled } from "../_shared/member-record.ts";
import { analyticsAnswer, type AnswerSession, type AnswerTrial } from "../_shared/engine-analytics-answer.ts";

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

    const [entitled, sessions, trials] = await Promise.all([
      pullEntitled(supa, user.id, "engine"),
      pullEngineSessions(supa, user.id),
      pullEngineTimeTrials(supa, user.id),
    ]);
    const access = entitled ? "full" : sessions.length > 0 ? "look_back" : "none";
    if (access === "none") return json({ access });
    return json({ access, analytics: analyticsAnswer(sessions as unknown as AnswerSession[], trials as unknown as AnswerTrial[]) });
  } catch (e) {
    console.error("engine-analytics error:", e);
    return json({ error: (e as Error).message }, 500);
  }
});

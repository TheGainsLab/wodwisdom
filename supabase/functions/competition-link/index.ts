/**
 * competition-link — saves and removes a member's competition link.
 *
 * POST { "action": "link", "competition_athlete_id": "…" }
 *   The server checks the athlete with the competition service, refuses one
 *   another member already holds, and stores the service's own name for them.
 * POST { "action": "unlink" }   (admin only)
 *
 * The rules are _shared/competition-link.ts. The page sends the id and shows
 * the answer; it saves nothing itself.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { clearCompetitionLink, saveCompetitionLink } from "../_shared/competition-link.ts";
import { pullAccount } from "../_shared/member-record.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json(405, { ok: false, error: "POST only" });
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json(500, { ok: false, error: "Server not configured" });

  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return json(401, { ok: false, error: "Sign in to link your competition history." });
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { data: { user } = { user: null }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json(401, { ok: false, error: "Sign in to link your competition history." });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.action === "link") {
      const r = await saveCompetitionLink(supa, user.id, body.competition_athlete_id);
      return json(r.status, r.body);
    }
    if (body.action === "unlink") {
      const account = await pullAccount(supa, user.id);
      const isAdmin = (account.person as { role?: string | null } | null)?.role === "admin";
      const r = await clearCompetitionLink(supa, user.id, isAdmin);
      return json(r.status, r.body);
    }
    return json(400, { ok: false, error: "Unknown action" });
  } catch (e) {
    console.error("[competition-link] error:", e);
    return json(500, { ok: false, error: "Your competition link could not be saved. Try again." });
  }
});

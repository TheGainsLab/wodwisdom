/**
 * competition-power — power on the signed-in member's
 * competition screens, worked out by the server (stage 6d-4): the Power
 * tab, the workout detail and the share card.
 *
 * POST {}  →  { power: PowerAnswer }
 *
 * The figures are _shared/competition-power.ts. When something it needs
 * cannot be read it answers with an error and no figures, never a partial set.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { readCompetitionScreen } from "../_shared/competition-screen.ts";
import { bodyweightKg } from "../_shared/units.ts";
import { type CatalogPowerWorkout, powerAnswer } from "../_shared/competition-power.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const UNREAD = "Your power figures could not be loaded just now. Try again.";

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json(500, { error: "Server not configured" });

  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return json(401, { error: "Sign in to see your competition history." });
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { data: { user } = { user: null }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json(401, { error: "Sign in to see your competition history." });

    const rows = await readCompetitionScreen<CatalogPowerWorkout>(supa, user.id);
    if (!rows) return json(503, { error: UNREAD });
    const memberKg = bodyweightKg(rows.profile?.bodyweight, rows.profile?.units);
    return json(200, { power: powerAnswer(rows.competed, rows.logged, rows.catalog, memberKg) });
  } catch (e) {
    console.error("[competition-power] error:", e);
    return json(500, { error: UNREAD });
  }
});

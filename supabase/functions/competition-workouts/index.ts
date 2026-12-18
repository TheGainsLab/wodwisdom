/**
 * competition-workouts — the Workouts tab of the signed-in member's
 * competition history, worked out by the server (stage 6d-2).
 *
 * POST {}  →  { workouts: WorkoutsAnswer }
 *
 * The figures are _shared/competition-workouts.ts. When the member's own
 * results cannot be read it answers with an error and no figures. When only
 * the workout library cannot be read and they have no logged results, it
 * answers with their results and `library: null`.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { readCompetitionScreen } from "../_shared/competition-screen.ts";
import { getCompetitionCatalog } from "../_shared/competition-catalog-cache.ts";
import { divisionOfField, fieldOfGender } from "../_shared/logged-result.ts";
import { type WorkoutsCatalogRow, workoutsAnswer } from "../_shared/competition-workouts.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const UNREAD = "Your competition workouts could not be loaded just now. Try again.";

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

    const rows = await readCompetitionScreen<WorkoutsCatalogRow>(supa, user.id);
    if (!rows) return json(503, { error: UNREAD });
    // The shared read fetches the workout list only for a member with logged
    // results; the library needs it for everyone.
    let catalog: WorkoutsCatalogRow[] | null = rows.catalog;
    if (rows.logged.length === 0) {
      const result = await getCompetitionCatalog();
      const workouts = (result.payload as { workouts?: WorkoutsCatalogRow[] } | null)?.workouts;
      catalog = Array.isArray(workouts) ? workouts : null;
    }
    const division = divisionOfField(fieldOfGender(rows.profile?.gender));
    return json(200, { workouts: workoutsAnswer(rows.competed, rows.logged, catalog, division) });
  } catch (e) {
    console.error("[competition-workouts] error:", e);
    return json(500, { error: UNREAD });
  }
});

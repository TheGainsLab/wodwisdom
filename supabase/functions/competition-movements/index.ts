/**
 * competition-movements — the Movements tab of the signed-in member's
 * competition history, worked out by the server (stage 6d-3).
 *
 * POST {}  →  { movements: MovementsAnswer }
 *
 * Reads the member's linked results from the competition service and the
 * results they logged by hand, and answers with every figure the tab shows
 * (_shared/competition-movements.ts). When something it needs cannot be read
 * it answers with an error and no figures, never a partial list.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { fetchTier4Bundle } from "../_shared/fetch-tier4-bundle.ts";
import { getCompetitionCatalog } from "../_shared/competition-catalog-cache.ts";
import { loadMemberProfile, pullLoggedCompetitionPlacements } from "../_shared/member-record.ts";
import { type CatalogWorkout, type LoggedRow, movementsAnswer } from "../_shared/competition-movements.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const UNREAD = "Your movement figures could not be loaded just now. Try again.";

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

    const profile = await loadMemberProfile(supa, user.id);
    if (profile.status === "failed") return json(503, { error: UNREAD });
    const linkedId = (profile.data as { competition_athlete_id?: string | null } | null)?.competition_athlete_id ?? null;

    // Throws when the read fails; the catch below answers with the error.
    const logged: LoggedRow[] = await pullLoggedCompetitionPlacements(supa, user.id);

    let competed: NonNullable<Awaited<ReturnType<typeof fetchTier4Bundle>>>["all_results"] = [];
    if (linkedId) {
      const bundle = await fetchTier4Bundle(linkedId, { include: ["all_results"] });
      // A linked member whose history did not come back is a failed read (D64).
      if (!bundle) return json(503, { error: UNREAD });
      competed = bundle.all_results ?? [];
    }

    // The catalog gives a logged result its level and movements.
    let catalog: CatalogWorkout[] = [];
    if (logged.length > 0) {
      const result = await getCompetitionCatalog();
      const workouts = (result.payload as { workouts?: CatalogWorkout[] } | null)?.workouts;
      if (!Array.isArray(workouts)) return json(503, { error: UNREAD });
      catalog = workouts;
    }

    return json(200, { movements: movementsAnswer(competed ?? [], logged, catalog) });
  } catch (e) {
    console.error("[competition-movements] error:", e);
    return json(500, { error: UNREAD });
  }
});

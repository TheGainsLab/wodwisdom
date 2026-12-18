/**
 * What the competition screens are worked out from, read once in one place:
 * the member's profile, their linked results from the competition service,
 * the results they logged by hand, and the service's workout list (which
 * gives a logged result its year, level, movements and time length).
 *
 * Answers null when anything it needs could not be read. The caller then
 * shows no figures at all, never a partial set.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchTier4Bundle, type Tier4AllResultsEntry } from "./fetch-tier4-bundle.ts";
import { getCompetitionCatalog } from "./competition-catalog-cache.ts";
import { loadMemberProfile, type LoggedCompetitionResult, pullLoggedCompetitionResults } from "./member-record.ts";

export interface CompetitionScreenRows<CatalogRow> {
  profile: Record<string, unknown> | null;
  competed: Tier4AllResultsEntry[];
  logged: LoggedCompetitionResult[];
  catalog: CatalogRow[];
}

export async function readCompetitionScreen<CatalogRow>(
  supa: SupabaseClient,
  userId: string,
): Promise<CompetitionScreenRows<CatalogRow> | null> {
  const profileRead = await loadMemberProfile(supa, userId);
  if (profileRead.status === "failed") return null;
  const profile = (profileRead.data ?? null) as Record<string, unknown> | null;
  const linkedId = (profile?.competition_athlete_id as string | null | undefined) ?? null;

  let logged: LoggedCompetitionResult[];
  try {
    logged = await pullLoggedCompetitionResults(supa, userId);
  } catch (e) {
    console.error("[competition-screen] logged results:", e);
    return null;
  }

  let competed: Tier4AllResultsEntry[] = [];
  if (linkedId) {
    const bundle = await fetchTier4Bundle(linkedId, { include: ["all_results"] });
    // A linked member whose history did not come back is a failed read (D64).
    if (!bundle) return null;
    competed = bundle.all_results ?? [];
  }

  let catalog: CatalogRow[] = [];
  if (logged.length > 0) {
    const result = await getCompetitionCatalog();
    const workouts = (result.payload as { workouts?: CatalogRow[] } | null)?.workouts;
    if (!Array.isArray(workouts)) return null;
    catalog = workouts;
  }
  return { profile, competed, logged, catalog };
}

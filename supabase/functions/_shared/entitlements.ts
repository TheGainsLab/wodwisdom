import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pullEntitled } from "./member-record.ts";

// The gym-channel grant allowlist (ALLOWED_GRANT_FEATURES / ENGINE_DRIP_FEATURES)
// was retired in the Decision 12a Phase C sweep with the seat-grant machinery:
// gym members live on their gym's member app and never hold wodwisdom entitlements.

/**
 * Check if a user has access to a specific feature.
 * Returns true if the user has an active entitlement OR is an admin.
 */
export function checkEntitlement(
  supa: SupabaseClient,
  userId: string,
  feature: string
): Promise<boolean> {
  // The read lives in the member record, the one reader of a member's data.
  return pullEntitled(supa, userId, feature);
}

/**
 * Get all active features for a user.
 * Returns a Set of feature strings. Admins get an empty set
 * (use checkEntitlement for admin-aware checks).
 */
export async function getActiveFeatures(
  supa: SupabaseClient,
  userId: string
): Promise<Set<string>> {
  const { data } = await supa
    .from("user_entitlements")
    .select("feature")
    .eq("user_id", userId)
    .or("expires_at.is.null,expires_at.gt." + new Date().toISOString());

  const features = new Set<string>();
  if (data) {
    for (const row of data) {
      features.add(row.feature);
    }
  }
  return features;
}

/**
 * account-status — the account status, for the pages.
 *
 * POST, no body needed.
 *  - Which steps of the profile are done (`profile_steps`), worked out here
 *    by the one rule (_shared/tier-status.ts) from the stored profile. A page
 *    shows it; no page works it out. `{ "want": "profile_steps" }` asks for
 *    that alone. `{ "want": "profile_page" }` asks for the steps and for
 *    everything else the profile page shows that is worked out
 *    (_shared/profile-page-answer.ts): credits, gates, notes.
 *  - Signed in: the member's plan by name, whether they have the Coach, each
 *    limited allowance (used, limit, left, when it starts again), their day,
 *    and the plan list with prices.
 *  - Not signed in: the plan list and the limits only. Nothing about anyone.
 *
 * It works nothing out itself: the rules are _shared/account-status.ts and
 * the reads are the member record's. The chat, the workout review, the
 * research discussion and the human-coach message read the same status, so a
 * page and the server cannot disagree about a plan or a count.
 *
 * Saves nothing.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { loadAccountStatus } from "../_shared/account-status-load.ts";
import { HISTORY_MESSAGES, LIMITS, PLAN_LIST } from "../_shared/account-status.ts";
import { pullProfilePageRows, pullProfileRow } from "../_shared/member-record.ts";
import { profilePageAnswer } from "../_shared/profile-page-answer.ts";
import { getTierStatus } from "../_shared/tier-status.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json(500, { error: "Server not configured" });

  const everyone = { plans: PLAN_LIST, limits: LIMITS, history_messages: HISTORY_MESSAGES };

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(200, { signed_in: false, ...everyone });

  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const { data: { user } = { user: null }, error: authErr } = await supa.auth.getUser(token);
  // The public key alone (a signed-out visitor) is not a member.
  if (authErr || !user) return json(200, { signed_in: false, ...everyone });

  let want: unknown = null;
  try { want = ((await req.json()) as { want?: unknown } | null)?.want ?? null; } catch { /* no body */ }

  try {
    // The steps of the profile that are done, by the one rule, from the
    // stored profile (stage 5b). A member with no profile row has done none.
    const steps = async () => getTierStatus(await pullProfileRow(supa, user.id));
    if (want === "profile_steps") return json(200, { signed_in: true, profile_steps: await steps() });
    // Everything the profile page shows that is worked out (build 19): the
    // steps with it, from one read of the profile.
    if (want === "profile_page") {
      const { steps: profile_steps, ...profile_page } = profilePageAnswer(await pullProfilePageRows(supa, user.id));
      return json(200, { signed_in: true, profile_steps, profile_page });
    }
    const [status, profile_steps] = await Promise.all([loadAccountStatus(supa, user.id), steps()]);
    return json(200, { signed_in: true, ...status, profile_steps, ...everyone });
  } catch (e) {
    console.error(JSON.stringify({ tag: "account_read_failed", fn: "account-status", user: user.id, error: (e as Error).message }));
    return json(503, { error: "We couldn't load your account. Please try again.", code: "ACCOUNT_UNAVAILABLE" });
  }
});

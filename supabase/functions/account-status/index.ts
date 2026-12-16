/**
 * account-status — the account status, for the pages.
 *
 * POST, no body needed.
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

  try {
    const status = await loadAccountStatus(supa, user.id);
    return json(200, { signed_in: true, ...status, ...everyone });
  } catch (e) {
    console.error(JSON.stringify({ tag: "account_read_failed", fn: "account-status", user: user.id, error: (e as Error).message }));
    return json(503, { error: "We couldn't load your account. Please try again.", code: "ACCOUNT_UNAVAILABLE" });
  }
});

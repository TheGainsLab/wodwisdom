/**
 * engine-settings — the member's Engine settings, saved by the server
 * (stage 7a): the program chosen at setup, a program switch, a restart, the
 * sequencer on or off, a machine's unit and a session's effort rating.
 *
 * POST { action, ... }  →  { ok: true, ... } | { ok: false, error }
 *
 * The rules are _shared/engine-settings.ts. The screens send the member's
 * choice and show the answer; they write nothing themselves.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { ENGINE_SETTINGS_WORDS, saveEngineSetting } from "../_shared/engine-settings.ts";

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
    if (!token) return json(401, { ok: false, error: "Sign in to change your Engine settings." });
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { data: { user } = { user: null }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json(401, { ok: false, error: "Sign in to change your Engine settings." });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const r = await saveEngineSetting(supa, user.id, body);
    return json(r.status, r.body);
  } catch (e) {
    console.error("[engine-settings] error:", e);
    return json(500, { ok: false, error: ENGINE_SETTINGS_WORDS.unsaved });
  }
});

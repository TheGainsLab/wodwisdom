/**
 * program-edit — see _shared/program-edit.ts for the actions and the rules (stage 7b).
 *
 * POST { action, ... }  →  { ok: true, ... } | { ok: false, error }
 *
 * The pages send what the member did and show the answer; they write nothing
 * themselves.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { PROGRAM_EDIT_WORDS, saveProgramEdit } from "../_shared/program-edit.ts";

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
    if (!token) return json(401, { ok: false, error: "Sign in to change your program." });
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { data: { user } = { user: null }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json(401, { ok: false, error: "Sign in to change your program." });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const r = await saveProgramEdit(supa, user.id, body);
    return json(r.status, r.body);
  } catch (e) {
    console.error("[program-edit] error:", e);
    return json(500, { ok: false, error: PROGRAM_EDIT_WORDS.unsaved });
  }
});

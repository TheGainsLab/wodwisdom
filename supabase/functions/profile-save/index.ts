/**
 * profile-save — the member's profile, checked and saved by the server.
 *
 * POST, signed in. `action`:
 *  - "save" (default): `form` is the profile form as typed. Checked against
 *    the limits in _shared/profile-save.ts; a field outside them refuses the
 *    whole save (422, with the field and the reason) and nothing is written.
 *    Returns the profile as stored and what the save changes for a running
 *    program.
 *  - "convert": the numbers on screen in the other unit. Saves nothing.
 *  - "engine_goal": the Engine's own goal, and only that field.
 *
 * It works nothing out itself: the rules are _shared/profile-save.ts.
 * Until 2026-12-17 the browser wrote the profile row itself.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { convertUnits, type ProfileForm, saveEngineGoal, saveProfileForm } from "../_shared/profile-save.ts";
import { pullProfilePageRows } from "../_shared/member-record.ts";
import { profilePageAnswer } from "../_shared/profile-page-answer.ts";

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
    if (!token) return json(401, { ok: false, error: "Sign in to save your profile." });
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { data: { user } = { user: null }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json(401, { ok: false, error: "Sign in to save your profile." });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "save";

    if (action === "convert") {
      const from = body.from === "kg" ? "kg" : body.from === "lbs" ? "lbs" : null;
      const to = body.to === "kg" ? "kg" : body.to === "lbs" ? "lbs" : null;
      if (!from || !to) return json(422, { ok: false, error: "Units: choose lbs or kg." });
      return json(200, { ok: true, ...convertUnits({ lifts: body.lifts, bodyweight: body.bodyweight, height: body.height }, from, to) });
    }
    if (action === "engine_goal") {
      const r = await saveEngineGoal(supa, user.id, body.engine_goal, body.allow_clear === true);
      return json(r.status, r.body);
    }
    if (action !== "save") return json(400, { ok: false, error: "Unknown action" });
    if (!body.form || typeof body.form !== "object" || Array.isArray(body.form)) return json(400, { ok: false, error: "form required" });
    const r = await saveProfileForm(supa, user.id, body.form as ProfileForm);
    // With a save that went in: what the profile page shows now (build 19).
    if (r.status === 200 && r.body.ok) {
      // The save stands even if this read fails: the page then asks for a reload.
      try {
        const { steps: _steps, ...page } = profilePageAnswer(await pullProfilePageRows(supa, user.id));
        return json(200, { ...r.body, page });
      } catch (e) {
        console.error(JSON.stringify({ tag: "profile_page_read_failed", fn: "profile-save", user: user.id, error: (e as Error).message }));
      }
    }
    return json(r.status, r.body);
  } catch (e) {
    console.error("[profile-save] error:", e);
    return json(500, { ok: false, error: "Your profile could not be saved. Try again." });
  }
});

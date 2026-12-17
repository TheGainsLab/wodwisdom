/**
 * coach-notes — the member's saved requests ("Tell your coach" notes) as the
 * pages show them, and every change a page makes to them.
 *
 * Body: { action, ... }
 *   list                                     the member's unexpired requests
 *   add        { text, horizon?, program_id?, week_num?, source? }
 *   set_length { id, horizon }               "next_week" or "until_removed"
 *   remove     { id }
 * Every action answers { notes: NoteView[] } (coach-notes.ts): each request
 * with its chip ("next week", "until removed", "used for Week 6") and the
 * line shown under a finished week. The pages work none of that out.
 *
 * THE RULE (owner, 2026-12-16): the page shows and collects. Until this
 * function the browser wrote a note's row itself, set its expiry, and guessed
 * the week a note was read for. Here the server sets the expiry (21 days for
 * the next week written, none for one kept until removed), and the week a
 * request was used for is the one the writer stored.
 *
 * Deploy: supabase functions deploy coach-notes --no-verify-jwt
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { noteExpiry, noteViews } from "../_shared/coach-notes.ts";
import { pullCoachNotes } from "../_shared/member-record.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What a page may choose; "this month" is set by the Coach's own save. */
const PAGE_HORIZONS = ["next_week", "until_removed"] as const;
type PageHorizon = (typeof PAGE_HORIZONS)[number];
const pageHorizon = (v: unknown): PageHorizon | null => (PAGE_HORIZONS as readonly unknown[]).includes(v) ? v as PageHorizon : null;

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: { user }, error: authErr } = await supa.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "list";

    if (action === "add") {
      const text = typeof body.text === "string" ? body.text.trim().slice(0, 500) : "";
      if (!text) return json({ error: "Empty note" }, 400);
      const horizon = pageHorizon(body.horizon) ?? "next_week";
      const { error } = await supa.from("coach_notes").insert({
        user_id: user.id,
        text,
        horizon,
        program_id: typeof body.program_id === "string" && UUID.test(body.program_id) ? body.program_id : null,
        week_num: typeof body.week_num === "number" && Number.isInteger(body.week_num) && body.week_num > 0 ? body.week_num : null,
        source: body.source === "coach" ? "coach" : "program_page",
        expires_at: noteExpiry(horizon),
      });
      if (error) {
        console.error(JSON.stringify({ tag: "note_not_saved", fn: "coach-notes", user: user.id, error: error.message }));
        return json({ error: "Could not save the note. Try again." }, 500);
      }
    } else if (action === "set_length") {
      const id = typeof body.id === "string" && UUID.test(body.id) ? body.id : null;
      const horizon = pageHorizon(body.horizon);
      if (!id || !horizon) return json({ error: "Missing id or length" }, 400);
      const { error } = await supa.from("coach_notes").update({ horizon, expires_at: noteExpiry(horizon) }).eq("id", id).eq("user_id", user.id);
      if (error) {
        console.error(JSON.stringify({ tag: "note_not_changed", fn: "coach-notes", user: user.id, error: error.message }));
        return json({ error: "Could not change the note. Try again." }, 500);
      }
    } else if (action === "remove") {
      const id = typeof body.id === "string" && UUID.test(body.id) ? body.id : null;
      if (!id) return json({ error: "Missing id" }, 400);
      const { error } = await supa.from("coach_notes").delete().eq("id", id).eq("user_id", user.id);
      if (error) {
        console.error(JSON.stringify({ tag: "note_not_removed", fn: "coach-notes", user: user.id, error: error.message }));
        return json({ error: "Could not remove the note. Try again." }, 500);
      }
    } else if (action !== "list") {
      return json({ error: "Unknown action" }, 400);
    }

    // What the member's requests are now, as the pages show them.
    return json({ notes: noteViews(await pullCoachNotes(supa, user.id, 200)) });
  } catch (e) {
    console.error(JSON.stringify({ tag: "coach_notes_failed", fn: "coach-notes", error: e instanceof Error ? e.message : String(e) }));
    return json({ error: "Could not read your notes." }, 500);
  }
});

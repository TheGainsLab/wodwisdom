import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { unsubscribedEmails } from "../_shared/resend-contacts.ts";

// Resend sync. Two jobs, one run:
//
// 1. Past users. Contacts of the Resend lists marked as past-user lists
//    (resend_audiences.past_platform) are snapshotted into legacy_contacts,
//    so the admin panel can flag app accounts that were customers on the
//    previous platforms (matched by normalized email). A list without the
//    mark, such as one made for outreach to app members, is NOT stored there:
//    its people are not past users. A list seen for the first time starts
//    without the mark; an admin sets it on the Ops page.
//
// 2. Unsubscribes (2026-12-31). Anyone unsubscribed in Resend, in any list
//    or in none, is unsubscribed in the app too (profiles.email_opt_out, the
//    flag every automatic email honors). Only ever sets the flag.
//
// Admin-triggered from /admin/ops. Idempotent: contacts are upserted,
// and rows that disappeared from a list since the last sync are
// removed for that list. Read paths live in admin RPCs
// (admin_past_user_audiences, admin_legacy_contacts_stats,
// admin_user_list_v2.past_user, admin_resend_audiences).

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
// The audiences API needs a full-access key; the shared RESEND_API_KEY is
// send-restricted. Prefer a dedicated RESEND_AUDIENCES_KEY so the sending
// functions can keep the least-privilege key.
const RESEND_API_KEY = Deno.env.get("RESEND_AUDIENCES_KEY") || Deno.env.get("RESEND_API_KEY");

interface ResendAudience {
  id: string;
  name: string;
}

interface ResendContact {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  unsubscribed: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Resend allows 10 requests/second. Pace every call and retry 429s with
// backoff (honoring retry-after when present) so a large audience list
// syncs in one run instead of dying mid-pagination.
async function resendGet(path: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    await sleep(150);
    const resp = await fetch(`https://api.resend.com${path}`, {
      headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
    });
    if (resp.status === 429 && attempt < 5) {
      const retryAfter = Number(resp.headers.get("retry-after")) || 0;
      await resp.body?.cancel();
      await sleep(Math.max(retryAfter * 1000, 1000 * (attempt + 1)));
      continue;
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`Resend ${path} -> ${resp.status}: ${text.slice(0, 300)}`);
    }
    return resp.json();
  }
}

/** All contacts under one path: `/audiences/<id>/contacts` for one list,
 *  `/contacts` for everyone. Follows `after` cursors when the API paginates;
 *  a response without pagination fields is a single page. */
async function listContacts(path: string): Promise<ResendContact[]> {
  const contacts: ResendContact[] = [];
  let after: string | null = null;
  for (let page = 0; page < 500; page++) {
    const qs = after ? `?limit=100&after=${encodeURIComponent(after)}` : "?limit=100";
    const json = await resendGet(`${path}${qs}`);
    const batch: ResendContact[] = json?.data ?? [];
    contacts.push(...batch);
    const hasMore = json?.has_more === true && batch.length > 0;
    if (!hasMore) break;
    after = batch[batch.length - 1].id;
  }
  return contacts;
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const jsonHeaders = { ...cors, "Content-Type": "application/json" };

  try {
    if (!RESEND_API_KEY) {
      return new Response(JSON.stringify({ error: "RESEND_AUDIENCES_KEY / RESEND_API_KEY not configured" }), { status: 500, headers: jsonHeaders });
    }

    // Admin gate — same pattern as admin-send-email.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
    const token = authHeader.replace("Bearer ", "");
    const { data: { user: caller }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !caller) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    const { data: callerProfile } = await supa
      .from("profiles")
      .select("role")
      .eq("id", caller.id)
      .single();
    if (callerProfile?.role !== "admin") {
      return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403, headers: jsonHeaders });
    }

    const runStarted = new Date().toISOString();
    const audiencesJson = await resendGet("/audiences");
    const audiences: ResendAudience[] = audiencesJson?.data ?? [];

    // Which lists are past-user lists. Unreadable means stop: guessing would
    // either tag outreach recipients as past users or untag real ones.
    const { data: knownRows, error: knownErr } = await supa
      .from("resend_audiences")
      .select("audience_id, past_platform");
    if (knownErr) throw new Error(`resend_audiences: ${knownErr.message}`);
    const known = new Map<string, boolean>((knownRows ?? []).map((r: { audience_id: string; past_platform: boolean }) => [r.audience_id, r.past_platform]));

    let totalContacts = 0;
    const perAudience: { id: string; name: string; contacts: number; past_platform: boolean }[] = [];
    const unsubscribed = new Set<string>();

    for (const aud of audiences) {
      // A list seen for the first time is not a past-user list until an
      // admin says so. The name is kept current either way.
      const pastPlatform = known.get(aud.id) === true;
      const { error: audErr } = known.has(aud.id)
        ? await supa.from("resend_audiences").update({ audience_name: aud.name }).eq("audience_id", aud.id)
        : await supa.from("resend_audiences").insert({ audience_id: aud.id, audience_name: aud.name, past_platform: false });
      if (audErr) throw new Error(`resend_audiences (${aud.name}): ${audErr.message}`);

      const contacts = await listContacts(`/audiences/${aud.id}/contacts`);
      for (const email of unsubscribedEmails(contacts)) unsubscribed.add(email);

      if (!pastPlatform) {
        // Not a past-user list: nothing of it is kept (and anything kept
        // from before the mark came off is removed).
        const { error: clearErr } = await supa.from("legacy_contacts").delete().eq("audience_id", aud.id);
        if (clearErr) throw new Error(`clear (${aud.name}): ${clearErr.message}`);
        perAudience.push({ id: aud.id, name: aud.name, contacts: contacts.length, past_platform: false });
        continue;
      }

      // Normalize + dedupe within the audience (the PK is email+audience).
      const rows = new Map<string, Record<string, unknown>>();
      for (const c of contacts) {
        const email = (c.email || "").trim().toLowerCase();
        if (!email) continue;
        rows.set(email, {
          email,
          audience_id: aud.id,
          audience_name: aud.name,
          first_name: c.first_name || null,
          last_name: c.last_name || null,
          unsubscribed: !!c.unsubscribed,
          synced_at: runStarted,
        });
      }
      const batch = [...rows.values()];
      for (let i = 0; i < batch.length; i += 500) {
        const { error: upsertErr } = await supa
          .from("legacy_contacts")
          .upsert(batch.slice(i, i + 500), { onConflict: "email,audience_id" });
        if (upsertErr) throw new Error(`upsert (${aud.name}): ${upsertErr.message}`);
      }
      // Drop contacts that left this audience since the previous sync.
      const { error: delErr } = await supa
        .from("legacy_contacts")
        .delete()
        .eq("audience_id", aud.id)
        .lt("synced_at", runStarted);
      if (delErr) throw new Error(`cleanup (${aud.name}): ${delErr.message}`);

      totalContacts += batch.length;
      perAudience.push({ id: aud.id, name: aud.name, contacts: batch.length, past_platform: true });
    }

    // Everyone, in a list or not: Resend keeps one contact per address, and
    // someone can be unsubscribed there without being in any list. If this
    // one read fails the run still stands on what the lists gave, and says so.
    let allContactsNote: string | null = null;
    try {
      for (const email of unsubscribedEmails(await listContacts("/contacts"))) unsubscribed.add(email);
    } catch (e) {
      allContactsNote = `Contacts outside any list could not be read (${e instanceof Error ? e.message : String(e)}).`;
      console.error(JSON.stringify({ tag: "resend_all_contacts_unread", fn: "sync-resend-audiences", effect: "unsubscribes taken from the lists only", error: e instanceof Error ? e.message : String(e) }));
    }

    // Unsubscribed in Resend = unsubscribed in the app.
    const emails = [...unsubscribed];
    let unsubscribesApplied = 0;
    for (let i = 0; i < emails.length; i += 500) {
      const { data: changed, error: unsubErr } = await supa.rpc("apply_resend_unsubscribes", { p_emails: emails.slice(i, i + 500) });
      if (unsubErr) throw new Error(`unsubscribes: ${unsubErr.message}`);
      unsubscribesApplied += typeof changed === "number" ? changed : 0;
    }

    return new Response(
      JSON.stringify({
        ok: true,
        audiences: perAudience,
        total_contacts: totalContacts,
        unsubscribed_in_resend: emails.length,
        unsubscribes_applied: unsubscribesApplied,
        note: allContactsNote,
      }),
      { headers: jsonHeaders },
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: jsonHeaders },
    );
  }
});

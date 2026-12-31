// deno test supabase/functions/_shared/resend-contacts_test.ts --no-check --allow-read --allow-env
//
// Unsubscribing in Resend unsubscribes in the app, and a Resend list is a
// past-user list only when it is marked as one. Nothing here calls Resend or
// touches a database.
import { assert, assertEquals } from "jsr:@std/assert";
import { isContactEvent, normalEmail, unsubscribedEmails, unsubscribedInEvent } from "./resend-contacts.ts";
import { repoFile } from "./lock-files.ts";

const MIGRATION = "supabase/migrations/20261231100000_resend_unsubscribes_checkout_reminder.sql";

Deno.test("an address is matched trimmed and in lower case", () => {
  assertEquals(normalEmail("  Dana@Example.COM "), "dana@example.com");
  assertEquals(normalEmail(null), "");
  assertEquals(normalEmail(42), "");
});

Deno.test("only contacts Resend plainly marks unsubscribed are taken, each once", () => {
  assertEquals(
    unsubscribedEmails([
      { email: "Dana@Example.com", unsubscribed: true },
      { email: " dana@example.com ", unsubscribed: true },
      { email: "sam@example.com", unsubscribed: false },
      { email: "lee@example.com" },
      { email: "pat@example.com", unsubscribed: null },
      { email: "", unsubscribed: true },
      { email: null, unsubscribed: true },
      // deno-lint-ignore no-explicit-any
      { email: "kim@example.com", unsubscribed: "true" as any },
    ]),
    ["dana@example.com"],
  );
  assertEquals(unsubscribedEmails([]), []);
});

Deno.test("a contact event unsubscribes only when it says the contact is unsubscribed", () => {
  assert(isContactEvent("contact.updated") && isContactEvent("contact.created") && isContactEvent("contact.deleted"));
  assert(!isContactEvent("email.delivered") && !isContactEvent(undefined));

  const data = { id: "c_1", email: "Dana@Example.com", unsubscribed: true };
  assertEquals(unsubscribedInEvent({ type: "contact.updated", data }), "dana@example.com");
  assertEquals(unsubscribedInEvent({ type: "contact.created", data }), "dana@example.com");
  // Subscribed, or subscribed again: the app is left alone. It never re-subscribes.
  assertEquals(unsubscribedInEvent({ type: "contact.updated", data: { ...data, unsubscribed: false } }), null);
  // A deleted contact said nothing about wanting email.
  assertEquals(unsubscribedInEvent({ type: "contact.deleted", data }), null);
  // An email event, or one with nothing usable in it.
  assertEquals(unsubscribedInEvent({ type: "email.delivered", data }), null);
  assertEquals(unsubscribedInEvent({ type: "contact.updated", data: { unsubscribed: true } }), null);
  assertEquals(unsubscribedInEvent({ type: "contact.updated" }), null);
  assertEquals(unsubscribedInEvent(null), null);
});

Deno.test("the database only ever sets the flag, and only the server may ask", () => {
  const sql = repoFile(MIGRATION)!;
  const from = sql.indexOf("CREATE OR REPLACE FUNCTION public.apply_resend_unsubscribes(p_emails text[])");
  const body = sql.slice(from, sql.indexOf("REVOKE ALL", from));
  assert(body.includes("SET email_opt_out = true"));
  assert(!body.includes("email_opt_out = false"), "nothing subscribes anyone again");
  assert(body.includes("lower(btrim(p.email)) IN ("), "matched the way the app stores addresses");
  assert(sql.includes("REVOKE ALL ON FUNCTION public.apply_resend_unsubscribes(text[]) FROM public, anon, authenticated;"));
});

Deno.test("the webhook applies a Resend unsubscribe, after the signature check, and asks Resend to retry if it fails", () => {
  const fn = repoFile("supabase/functions/email-webhook/index.ts")!;
  const verified = fn.indexOf("await verifySignature(WEBHOOK_SECRET");
  const contact = fn.indexOf("if (isContactEvent(eventType)) {");
  assert(verified > 0 && contact > verified, "an unsigned event unsubscribes nobody");
  const body = fn.slice(contact, fn.indexOf("const messageId = payload.data?.email_id;", contact));
  assert(body.includes("const email = unsubscribedInEvent(payload);"));
  assert(body.includes('supa.rpc("apply_resend_unsubscribes", { p_emails: [email] })'));
  assert(/if \(unsubErr\) \{[\s\S]*?status: 500/.test(body), "a failure is answered 500 so the event comes again");
  assert(body.includes("resend_unsubscribe_not_applied"));
});

Deno.test("the sync unsubscribes everyone Resend has unsubscribed, in a list or in none", () => {
  const fn = repoFile("supabase/functions/sync-resend-audiences/index.ts")!;
  const loop = fn.indexOf("for (const aud of audiences) {");
  const body = fn.slice(loop);
  // Taken from every list BEFORE the past-user question is asked of it.
  assert(body.indexOf("for (const email of unsubscribedEmails(contacts)) unsubscribed.add(email);") < body.indexOf("if (!pastPlatform) {"));
  assert(body.includes('unsubscribedEmails(await listContacts("/contacts"))'), "and from the contacts in no list");
  assert(body.includes('supa.rpc("apply_resend_unsubscribes", { p_emails: emails.slice(i, i + 500) })'));
  assert(body.includes("if (unsubErr) throw new Error("), "a failure is reported, not swallowed");
  assert(body.includes("resend_all_contacts_unread"), "if only the all-contacts read fails, the run says so");
});

Deno.test("a Resend list is a past-user list only when marked: a new list is not, and its people are not stored", () => {
  const fn = repoFile("supabase/functions/sync-resend-audiences/index.ts")!;
  assert(fn.includes('if (knownErr) throw new Error(`resend_audiences: ${knownErr.message}`);'), "unreadable marks stop the run");
  assert(fn.includes("const pastPlatform = known.get(aud.id) === true;"));
  assert(fn.includes('.insert({ audience_id: aud.id, audience_name: aud.name, past_platform: false })'), "a list seen for the first time starts unmarked");
  const unmarked = fn.slice(fn.indexOf("if (!pastPlatform) {"), fn.indexOf("// Normalize + dedupe within the audience"));
  assert(unmarked.includes('supa.from("legacy_contacts").delete().eq("audience_id", aud.id)') && unmarked.includes("continue;"));
  assert(!unmarked.includes(".upsert("));

  const sql = repoFile(MIGRATION)!;
  // The lists synced before this change keep their meaning.
  assert(sql.includes("SELECT lc.audience_id, max(lc.audience_name), true\nFROM public.legacy_contacts lc\nGROUP BY lc.audience_id\nON CONFLICT (audience_id) DO NOTHING;"));
  assert(sql.includes("past_platform boolean NOT NULL DEFAULT false"));
  assert(sql.includes("ALTER TABLE public.resend_audiences ENABLE ROW LEVEL SECURITY;"));
  // Only an admin changes a mark; taking it off removes the tags at once.
  for (const name of ["admin_resend_audiences()", "admin_set_resend_audience_past_platform("]) {
    const from = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
    assert(from > 0 && sql.slice(from, sql.indexOf("REVOKE ALL", from)).includes("IF NOT is_current_user_admin() THEN"), name);
  }
  assert(sql.includes("IF NOT p_past_platform THEN\n    DELETE FROM legacy_contacts WHERE audience_id = p_audience_id;"));
});

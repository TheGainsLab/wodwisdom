/**
 * resend-contacts — what the app takes from Resend's contact list
 * (2026-12-31).
 *
 * Outreach is sent from Resend and carries Resend's own unsubscribe link. The
 * app has to hear about it, or its automatic emails keep going to someone who
 * said stop. Two readers use these rules: the sync (sync-resend-audiences)
 * and the webhook (email-webhook). Both hand the addresses to the database
 * function apply_resend_unsubscribes, which sets profiles.email_opt_out.
 *
 * One direction only: nothing here ever subscribes anyone again.
 *
 * Pure: no Deno.env, no network, so it is tested directly.
 */

export interface ResendContactLike {
  email?: string | null;
  unsubscribed?: boolean | null;
}

/** An address as the app stores and matches it: trimmed, lower case. */
export function normalEmail(email: unknown): string {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

/** The addresses in a list of contacts that are unsubscribed in Resend, each
 *  once. Only a plain `true` counts: a missing or odd value is not a reason
 *  to stop someone's email. */
export function unsubscribedEmails(contacts: ResendContactLike[]): string[] {
  const out = new Set<string>();
  for (const c of contacts) {
    if (c?.unsubscribed !== true) continue;
    const email = normalEmail(c.email);
    if (email) out.add(email);
  }
  return [...out];
}

/** Whether a webhook event is about a contact (not about an email). */
export function isContactEvent(type: unknown): boolean {
  return typeof type === "string" && type.startsWith("contact.");
}

/** The address a contact event says is unsubscribed, or null when the event
 *  says no such thing. Resend sends contact.created and contact.updated with
 *  the contact as it now stands; a deleted contact is not an unsubscribe. */
export function unsubscribedInEvent(payload: { type?: unknown; data?: ResendContactLike | null } | null | undefined): string | null {
  if (payload?.type !== "contact.created" && payload?.type !== "contact.updated") return null;
  if (payload.data?.unsubscribed !== true) return null;
  return normalEmail(payload.data.email) || null;
}

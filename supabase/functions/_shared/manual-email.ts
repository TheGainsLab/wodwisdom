/**
 * manual-email — the rules for email an admin sends by hand from the
 * composer on a member's page (admin-send-email).
 *
 * Nothing is ever added under what the admin wrote: no unsubscribe line, no
 * postal address, no "you're getting this because" line (founder call,
 * 2026-12-30; bulk email is sent from Resend, not from here). Every send is
 * a one-to-one note.
 *
 * If the recipient has unsubscribed (profiles.email_opt_out) the admin is
 * warned and has to confirm before anything goes.
 *
 * Pure: no Deno.env, no network, so it is tested directly.
 */

/** Every link in the body of a hand-sent email (2026-12-30): blue and
 *  underlined, stated outright so it does not depend on the mail client's
 *  defaults. Weight is left alone: a link is bold only when the admin types
 *  the ** marks. */
export const LINK_STYLE = "color: #0074d4; text-decoration: underline;";

export type ManualSendDecision = "send" | "confirm_opted_out";

/** What to do with one send, given whether the recipient has unsubscribed. */
export function manualSendDecision(opts: {
  optedOut: boolean;
  confirmedOptedOut: boolean;
}): ManualSendDecision {
  if (!opts.optedOut || opts.confirmedOptedOut) return "send";
  return "confirm_opted_out";
}

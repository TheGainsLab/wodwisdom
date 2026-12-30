/**
 * manual-email — the opt-out rules for email an admin sends by hand
 * (admin-send-email), agreed 2026-12-28.
 *
 * Two kinds of hand-sent email:
 *   group     the same message going to several people (a template, a
 *             loaded draft, a "what's new" note). Carries a small
 *             unsubscribe line and the postal address, and is never sent to
 *             someone who has unsubscribed (profiles.email_opt_out).
 *   personal  a one-to-one note. No footer: it reads like a person wrote it.
 *             If the recipient has unsubscribed the admin is warned first
 *             and has to confirm.
 *
 * Pure: no Deno.env, no network, so it is tested directly.
 */

/** Every link in the body of a hand-sent email (2026-12-30): blue and
 *  underlined, stated outright so it does not depend on the mail client's
 *  defaults. Weight is left alone: a link is bold only when the admin types
 *  the ** marks. The footer's unsubscribe link keeps its own grey. */
export const LINK_STYLE = "color: #0074d4; text-decoration: underline;";

export type ManualSendDecision = "send" | "skip_opted_out" | "confirm_opted_out";

/** A template is always a group email; a custom message is one when the
 *  composer says so. */
export function isGroupSend(templateKey: unknown, group: unknown): boolean {
  return templateKey !== "custom" || group === true;
}

/** What to do with one send, given whether the recipient has unsubscribed. */
export function manualSendDecision(opts: {
  optedOut: boolean;
  group: boolean;
  confirmedOptedOut: boolean;
}): ManualSendDecision {
  if (!opts.optedOut) return "send";
  if (opts.group) return "skip_opted_out";
  return opts.confirmedOptedOut ? "send" : "confirm_opted_out";
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The small grey last line of a group email: why they got it, the
 *  unsubscribe link, the postal address. */
export function groupFooterHtml(unsubUrl: string, postalAddress: string): string {
  return (
    `<p style="font-size: 11px; color: #888; margin-top: 32px;">` +
    `You're getting this because you have an account at The Gains Lab. ` +
    `<a href="${esc(unsubUrl)}" style="color: #888;">Unsubscribe</a>` +
    `<br/>${esc(postalAddress)}</p>`
  );
}

/** Headers that give mail clients their own unsubscribe button. The
 *  endpoint takes the same signed link by POST (one-click). */
export function listUnsubscribeHeaders(unsubUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

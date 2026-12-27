/**
 * When the AI provider turns a Coach request down.
 *
 * Before 2026-12-27 a rejected request showed the member "Failed to generate
 * response" and left no trace outside the function log: not who, not when,
 * not why. Two things happen here instead:
 *  - a rejection that is the provider's own trouble (busy, overloaded, a
 *    server error) is tried once more before the member is told anything;
 *  - every rejection is recorded in app_events as "coach_error", with the
 *    provider's status and reason. Nothing the member typed is stored.
 */

/** Statuses that say "the provider had trouble", not "this request is wrong". */
const TROUBLE = new Set([408, 429, 500, 502, 503, 504, 529]);

/** Pure: is a second try worth making? A request the provider calls wrong
 *  (400, 401, 403, 413) fails the same way again, so it is not retried. */
export function worthRetrying(status: number): boolean {
  return TROUBLE.has(status);
}

export interface ProviderFailure {
  status: number;
  text: string;
}

/** Pure: what is recorded for one rejection. The provider's reason is cut to
 *  300 characters; it describes the request, never the member's words. */
export function failureProps(
  f: ProviderFailure,
  at: { where: "first_call" | "follow_up"; attempt: number; answered_after_retry: boolean },
): Record<string, unknown> {
  let type: string | null = null;
  let message = f.text;
  try {
    const parsed = JSON.parse(f.text) as { error?: { type?: unknown; message?: unknown } };
    if (typeof parsed?.error?.type === "string") type = parsed.error.type;
    if (typeof parsed?.error?.message === "string") message = parsed.error.message;
  } catch { /* not JSON: the text is kept as it came */ }
  return {
    status: f.status,
    type,
    message: message.slice(0, 300),
    where: at.where,
    attempt: at.attempt,
    answered_after_retry: at.answered_after_retry,
  };
}

/** Sends the request; on the provider's own trouble waits and sends it once
 *  more. Returns the last reply and every rejection on the way, in order. */
export async function askWithOneRetry(
  send: () => Promise<Response>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ resp: Response; failures: ProviderFailure[] }> {
  const failures: ProviderFailure[] = [];
  let resp = await send();
  if (resp.ok) return { resp, failures };
  failures.push({ status: resp.status, text: await resp.text().catch(() => "") });
  if (!worthRetrying(resp.status)) return { resp, failures };
  await wait(1500);
  resp = await send();
  if (!resp.ok) failures.push({ status: resp.status, text: await resp.text().catch(() => "") });
  return { resp, failures };
}

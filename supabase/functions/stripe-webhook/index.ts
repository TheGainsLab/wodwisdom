import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchWithTimeout } from "../_shared/fetch-with-timeout.ts";
import { raiseEngineMonthsFromGrant } from "../_shared/engine-months-drip.ts";
import { ENGINE_MONTHS_CAP, lastUnlockIso, subscriptionCadence } from "../_shared/engine-entitlement.ts";
import {
  buildPeriodRow, decidePeriod, entitledEngineMonthsFromPeriods, invoiceCadence, invoiceFeatures, loadPaidPeriods,
  mergePeriods, monthsReleased, type PaidPeriodRow, recordPaidPeriod, rowStart, toPaidInvoice,
} from "../_shared/paid-periods.ts";
import { featuresFromMetadata, PLAN_ENTITLEMENTS } from "../_shared/plan-entitlements.ts";
import { archiveProgramsIfAccessEnded } from "../_shared/program-archive.ts";
import { resetEngineIfAccessEnded } from "../_shared/engine-reset.ts";
import { ALERT_EMAIL, buildCancelScheduledEmail, buildCancelUnscheduledEmail, buildGoodbyeEmail, buildRecoveryEmail, emailWrap, escapeHtml, firstNameOf, logEmailSend, type RecoveryFacts, sendViaResend, unsubscribeUrl } from "../_shared/checkout-emails.ts";
import { archivedAtOf, pullProfileRow, pullShownEvaluation } from "../_shared/member-record.ts";

// ── Billing-events ledger (capture item A) ──────────────────────────────────
// Append-only record of billing lifecycle moments; best-effort — a ledger
// write must never fail the webhook's real work.

interface BillingEventRow {
  user_id?: string | null;
  email?: string | null;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
  event_type: "purchased" | "canceled" | "payment_churn" | "payment_failed" | "refunded" | "dispute" | "plan_changed" | "cancel_scheduled" | "cancel_unscheduled";
  plan?: string | null;
  currency?: string | null;
  amount_cents?: number | null;
  tenure_days?: number | null;
  // deno-lint-ignore no-explicit-any
  details?: Record<string, any>;
}

// deno-lint-ignore no-explicit-any
async function recordBillingEvent(supa: any, row: BillingEventRow): Promise<void> {
  try {
    await supa.from("billing_events").insert({ details: {}, ...row });
  } catch (e) {
    console.error("[webhook] billing_events insert failed:", e);
  }
}

/** Resolve (user_id, email) from a Stripe customer id, best-effort. */
// deno-lint-ignore no-explicit-any
async function resolveByCustomer(supa: any, customerId: string | null): Promise<{ user_id: string | null; email: string | null }> {
  if (!customerId) return { user_id: null, email: null };
  const { data } = await supa.from("profiles").select("id, email").eq("stripe_customer_id", customerId).limit(1);
  return data && data.length > 0
    ? { user_id: data[0].id, email: data[0].email }
    : { user_id: null, email: null };
}

/** One-line founder alert (billing events he'd want same-day). Best-effort. */
async function alertFounder(subject: string, lines: string[]): Promise<void> {
  try {
    await sendViaResend(ALERT_EMAIL, subject, emailWrap(lines.map((l) => `<p>${l}</p>`).join("")));
  } catch (e) {
    console.error("[webhook] founder alert failed:", e);
  }
}

/** Re-fetch an invoice over the plain API before parsing it.
 *
 *  Webhook event payloads are rendered in the ENDPOINT's pinned API version
 *  (2026-03-25.dahlia on this account) — a dialect where invoice.subscription
 *  and the line shapes this file parses no longer exist at their old paths.
 *  The plain API answers in the ACCOUNT's default version, the dialect this
 *  handler was written against. 2026-10-09 incident: the version skew made
 *  `invoice.subscription` read undefined, so EVERY invoice event was silently
 *  skipped as "not a subscription invoice" for months — engine drip and
 *  renewal generation both dead, with the nightly sweeps unknowingly carrying
 *  delivery. Parse what the API returns, never the event payload's dialect. */
// deno-lint-ignore no-explicit-any
async function fetchInvoiceCanonical(invoiceId: string): Promise<any | null> {
  try {
    const resp = await fetchWithTimeout(`https://api.stripe.com/v1/invoices/${invoiceId}`, {
      headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
    }, 15_000);
    if (!resp.ok) {
      console.error(`[webhook] invoice re-fetch failed (${resp.status}) for ${invoiceId}`);
      return null;
    }
    return await resp.json();
  } catch (e) {
    console.error(`[webhook] invoice re-fetch error for ${invoiceId}:`, e);
    return null;
  }
}

/** The invoice a charge paid, or null. The event payload is tried first; a
 *  dialect that no longer carries charge.invoice falls back to the plain
 *  API's answer (the same reason fetchInvoiceCanonical exists). Null when
 *  neither says — the caller then treats the refund as unrecorded. */
// deno-lint-ignore no-explicit-any
async function chargeInvoiceId(charge: any): Promise<string | null> {
  // deno-lint-ignore no-explicit-any
  const read = (c: any): string | null => {
    const v = c?.invoice;
    if (typeof v === "string" && v !== "") return v;
    if (v && typeof v.id === "string") return v.id;
    return null;
  };
  const fromEvent = read(charge);
  if (fromEvent || !charge?.id) return fromEvent;
  try {
    const r = await fetchWithTimeout(`https://api.stripe.com/v1/charges/${charge.id}`, {
      headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
    }, 15_000);
    if (r.ok) return read(await r.json());
    console.error(`[webhook] charge re-fetch failed (${r.status}) for ${charge.id}`);
  } catch (e) {
    console.error(`[webhook] charge re-fetch error for ${charge.id}:`, e);
  }
  return null;
}

// ── Churn-alert dossier ─────────────────────────────────────────────────────
// A bare "subscription went unpaid for cus_xxx" tells the founder nothing.
// These helpers assemble who / plan+products / subscribed+tenure / admin link
// from data already on hand (profiles row, entitlement rows captured before
// revocation, sub.created off the event payload — accurate for every
// subscription regardless of our ledger's age). No extra Stripe calls.

const ADMIN_BASE_URL = "https://www.thegainslab.com";

/** "14 months" / "23 days" from a Stripe sub.created unix timestamp. */
function tenureLabel(subCreatedSec: number | null | undefined): string | null {
  if (typeof subCreatedSec !== "number" || !isFinite(subCreatedSec)) return null;
  const days = Math.max(0, (Date.now() / 1000 - subCreatedSec) / 86400);
  if (days < 60) return `${Math.round(days)} days`;
  return `${Math.round(days / 30.4)} months`;
}

function churnDossierLines(opts: {
  name: string | null;
  email: string | null;
  userId: string | null;
  plan: string | null;
  features: string[];
  subCreatedSec: number | null;
}): string[] {
  const lines: string[] = [];
  const who = opts.name
    ? `<strong>${escapeHtml(opts.name)}</strong> (${escapeHtml(opts.email ?? "no email")})`
    : `<strong>${escapeHtml(opts.email ?? "unknown user")}</strong>`;
  lines.push(who);
  lines.push(
    `Plan: <strong>${escapeHtml(opts.plan ?? "unknown")}</strong>` +
      (opts.features.length > 0
        ? ` — products: ${escapeHtml(opts.features.map((f) => f.replace(/_/g, " ")).join(", "))}`
        : ""),
  );
  if (typeof opts.subCreatedSec === "number" && isFinite(opts.subCreatedSec)) {
    const since = new Date(opts.subCreatedSec * 1000).toLocaleDateString("en-US", {
      year: "numeric", month: "short", day: "numeric",
    });
    const tenure = tenureLabel(opts.subCreatedSec);
    lines.push(`Subscribed: ${since}${tenure ? ` (${tenure})` : ""}`);
  }
  if (opts.userId) {
    lines.push(`<a href="${ADMIN_BASE_URL}/admin/users/${opts.userId}">Open in admin</a> — timeline, entitlements, and the email composer for a win-back note.`);
  } else {
    lines.push("No matching app account found for this Stripe customer.");
  }
  return lines;
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const STRIPE_SECRET_KEY = Deno.env.get("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET");

// PLAN_ENTITLEMENTS and featuresFromMetadata live in _shared/plan-entitlements.ts.

const cryptoKey = await crypto.subtle.importKey(
  "raw",
  new TextEncoder().encode(STRIPE_WEBHOOK_SECRET),
  { name: "HMAC", hash: "SHA-256" },
  false,
  ["sign"]
);

async function verifyStripeSignature(payload: string, header: string): Promise<boolean> {
  const pairs = header.split(",").map(s => s.trim().split("="));
  const timestamp = pairs.find(p => p[0] === "t")?.[1];
  const sig = pairs.find(p => p[0] === "v1")?.[1];
  if (!timestamp || !sig) return false;
  const signedPayload = timestamp + "." + payload;
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(signedPayload));
  const expected = Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, "0")).join("");
  return expected === sig;
}

// Fetch subscription details from Stripe to get price metadata
async function getSubscriptionEntitlements(subscriptionId: string): Promise<{ plan: string; features: string[] }> {
  // Fetch the subscription to get the price ID
  const subResp = await fetchWithTimeout(`https://api.stripe.com/v1/subscriptions/${subscriptionId}`, {
    headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
  }, 15_000);
  if (!subResp.ok) {
    console.error("Failed to fetch subscription from Stripe:", subResp.status);
    return { plan: "unknown", features: [] };
  }
  const sub = await subResp.json();

  // Get the price ID from the first subscription item
  const priceId = sub.items?.data?.[0]?.price?.id;
  if (!priceId) {
    // Fall back to subscription metadata
    const plan = sub.metadata?.plan;
    if (plan && PLAN_ENTITLEMENTS[plan]) {
      return { plan, features: PLAN_ENTITLEMENTS[plan] };
    }
    return { plan: "unknown", features: [] };
  }

  // Fetch the price to get its metadata
  const priceResp = await fetchWithTimeout(`https://api.stripe.com/v1/prices/${priceId}`, {
    headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
  }, 15_000);
  if (!priceResp.ok) {
    console.error("Failed to fetch price from Stripe:", priceResp.status);
    // Fall back to subscription metadata
    const plan = sub.metadata?.plan;
    return { plan: plan || "unknown", features: plan && PLAN_ENTITLEMENTS[plan] ? PLAN_ENTITLEMENTS[plan] : [] };
  }
  const price = await priceResp.json();

  // Read entitlements from price metadata
  const plan = price.metadata?.plan || sub.metadata?.plan || "unknown";
  const entitlementsStr = price.metadata?.entitlements;

  if (entitlementsStr) {
    // Use metadata from the price
    return { plan, features: entitlementsStr.split(",").map((s: string) => s.trim()) };
  }

  // Fall back to plan → entitlements mapping
  if (plan && PLAN_ENTITLEMENTS[plan]) {
    return { plan, features: PLAN_ENTITLEMENTS[plan] };
  }

  return { plan, features: [] };
}

// Features a single invoice line grants, resolved from its price metadata.
// Uses the price object embedded in the event when it carries metadata; falls
// back to fetching the price by id otherwise.
// deno-lint-ignore no-explicit-any
async function priceFeatures(price: any): Promise<string[]> {
  const embedded = featuresFromMetadata(price?.metadata);
  if (embedded.length) return embedded;
  const id = price?.id;
  if (!id) return [];
  try {
    const r = await fetchWithTimeout(`https://api.stripe.com/v1/prices/${id}`, {
      headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
    }, 15_000);
    if (r.ok) {
      const p = await r.json();
      return featuresFromMetadata(p?.metadata);
    }
  } catch { /* fall through to empty */ }
  return [];
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200 });

  // Claim released in the catch below if processing fails mid-way, so
  // Stripe's retry of a genuinely failed delivery still goes through.
  let claimedEventId: string | null = null;
  let claimSupa: ReturnType<typeof createClient> | null = null;

  try {
    const body = await req.text();
    const sig = req.headers.get("stripe-signature");
    if (!sig || !(await verifyStripeSignature(body, sig))) {
      return new Response("Invalid signature", { status: 400 });
    }

    const event = JSON.parse(body);
    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);

    // ── Idempotency claim (2026-10-22): Stripe retries deliveries that
    // don't 2xx fast enough, and this handler does slow work inline — a
    // retried invoice.payment_succeeded used to re-run the +1 engine
    // unlock (the sweep's phantom over_entitled months). First delivery
    // claims event.id; duplicates no-op with a 200. Fail OPEN if the
    // ledger itself errors: a duplicate grant is visible and recoverable,
    // a dropped event is a paid entitlement that never lands.
    if (typeof event.id === "string" && event.id) {
      const { error: claimErr } = await supa
        .from("stripe_webhook_events")
        .insert({ event_id: event.id, event_type: String(event.type ?? "unknown") });
      if (!claimErr) {
        claimedEventId = event.id;
        claimSupa = supa;
      } else if ((claimErr as { code?: string }).code === "23505") {
        console.log(`[webhook] duplicate delivery ${event.id} (${event.type}) — already processed, no-op`);
        return new Response(JSON.stringify({ received: true, duplicate: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      } else {
        console.error("[webhook] idempotency claim failed (processing anyway):", claimErr.message);
      }
    }

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        const email = session.customer_email || session.customer_details?.email;
        const customerId = session.customer;
        const subscriptionId = session.subscription;

        // Checkout breadcrumb: mark the attempt recorded by create-checkout as
        // completed (and backfill email for account-less checkouts). Best-effort;
        // never blocks entitlement granting.
        try {
          await supa
            .from("checkout_attempts")
            .update({
              status: "completed",
              completed_at: new Date().toISOString(),
              ...(email ? { email } : {}),
            })
            .eq("stripe_session_id", session.id);
        } catch (e) {
          console.error("[webhook] failed to mark checkout attempt completed:", e);
        }

        // Ledger: the purchase, WITH the currency it actually billed in —
        // the multi-currency rollout's scoreboard.
        await recordBillingEvent(supa, {
          user_id: session.metadata?.user_id ?? null, email,
          stripe_customer_id: customerId, stripe_subscription_id: subscriptionId,
          event_type: "purchased",
          plan: session.metadata?.plan ?? null,
          currency: session.currency ?? null,
          amount_cents: session.amount_total ?? null,
        });

        if (!subscriptionId) {
          break;
        }

        // Get entitlements from the subscription's price metadata
        const { plan, features } = await getSubscriptionEntitlements(subscriptionId);

        if (features.length === 0) {
          console.error("No features resolved for plan:", plan);
          break;
        }

        // Find user by email — case-insensitively. The Aug '26 Carlos incident:
        // a checkout email differing from the profile only in case missed this
        // lookup, detoured the purchase through pending_subscriptions, and the
        // claim path (which lacked the Engine month seed) left a paying
        // subscriber at a locked catalog. ilike with escaped wildcards = exact
        // case-insensitive match.
        const emailPattern = (email ?? "").replace(/[%_\\]/g, "\\$&");
        const { data: profiles } = await supa.from("profiles").select("id").ilike("email", emailPattern).limit(1);
        if (profiles && profiles.length > 0) {
          const userId = profiles[0].id;
          const source = subscriptionId;

          // Backfill the checkout breadcrumb's user_id for account-less
          // checkouts (create-checkout had no auth header to resolve one).
          await supa
            .from("checkout_attempts")
            .update({ user_id: userId })
            .eq("stripe_session_id", session.id)
            .is("user_id", null);

          // Store stripe_customer_id on profiles
          await supa.from("profiles").update({
            stripe_customer_id: customerId,
          }).eq("id", userId);

          // Remove any existing entitlements from PREVIOUS subscriptions
          // (handles plan changes — old entitlements cleared, new ones granted).
          // THIS subscription's rows are kept so a webhook retry can't reset
          // their granted_at.
          await supa.from("user_entitlements")
            .delete()
            .eq("user_id", userId)
            .like("source", "sub_%")
            .neq("source", subscriptionId);

          // Grant entitlements for this plan. ignoreDuplicates: an existing
          // row keeps its original granted_at (webhook retries must not
          // re-stamp the grant date).
          for (const feature of features) {
            await supa.from("user_entitlements").upsert({
              user_id: userId,
              feature,
              source,
            }, { onConflict: "user_id,feature,source", ignoreDuplicates: true });
          }

          // Programming archive (2026-11-21): a purchase that REPLACES a
          // Programming plan with one that has no Programming ends the
          // athlete's Programming access. Only here, after the grants — the
          // delete above also runs when the new plan carries Programming, and
          // archiving between the two would archive a paying athlete. The
          // helper re-reads what they hold now and never throws.
          if (!features.includes("programming")) {
            await archiveProgramsIfAccessEnded(supa, userId);
          }
          // Engine reset (2026-11-21): the same rule for the Engine — a
          // purchase that replaces an Engine plan with one that has no Engine
          // ends that access. After the grants, never before, and only when
          // the new plan lacks `engine`.
          if (!features.includes("engine")) {
            await resetEngineIfAccessEnded(supa, userId);
          }

          // Seed Engine month 1 at grant time (mirrors the gym-grant path).
          // The invoice.payment_succeeded +1 races this handler — it looks
          // the user up by stripe_customer_id, which is only stored HERE —
          // and historically dropped first months (July '26 engine audit:
          // 8 paying subscribers at 0 months, fully locked catalog). Only-
          // raise, so an invoice event that did land first is untouched.
          if (features.includes("engine")) {
            const nowIso = new Date().toISOString();
            const seed = await raiseEngineMonthsFromGrant(supa, userId, nowIso, nowIso);
            if (seed.error) console.error("[webhook] engine month-1 seed failed:", seed.error);
          }

        } else {
          // No account yet — write to pending_subscriptions
          await supa.from("pending_subscriptions").upsert({
            email,
            stripe_customer_id: customerId,
            stripe_subscription_id: subscriptionId,
            plan,
            entitlements: features,
          }, { onConflict: "stripe_subscription_id" });
        }
        break;
      }

      case "checkout.session.expired": {
        // Abandonment made explicit: the session opened 24h ago and was never
        // paid. Mark the breadcrumb, then send ONE recovery email per person,
        // ever (an abandoner usually leaves several sessions behind —
        // mrs.hart1122 left six). All best-effort; a failure here must never
        // 4xx back to Stripe.
        const session = event.data.object;
        try {
          const { data: attempt } = await supa
            .from("checkout_attempts")
            .update({ status: "expired", expired_at: new Date().toISOString() })
            .eq("stripe_session_id", session.id)
            .neq("status", "completed")
            .select("user_id, email, plan, billing_interval, created_at")
            .maybeSingle();

          const plan = attempt?.plan ?? session.metadata?.plan ?? null;
          const sessionUserId = attempt?.user_id ?? session.metadata?.user_id ?? null;
          const to = attempt?.email ?? session.customer_email ?? session.customer_details?.email ?? null;
          if (!to || !plan) break;

          // Only a checkout opened since the new emails went live (Dec '26):
          // deploying must not send anyone an email about something they did
          // before it. If the go-live moment cannot be read, nothing is sent.
          const openedAt = attempt?.created_at
            ? Date.parse(attempt.created_at)
            : typeof session.created === "number" ? session.created * 1000 : NaN;
          const { data: goLive, error: goLiveError } = await supa.rpc("welcome_series_go_live");
          const goLiveAt = typeof goLive === "string" ? Date.parse(goLive) : NaN;
          if (goLiveError || Number.isNaN(goLiveAt)) {
            console.error(JSON.stringify({ tag: "checkout_recovery_go_live_unread", fn: "stripe-webhook", effect: "no recovery email sent", error: goLiveError?.message ?? "no go-live moment" }));
            break;
          }
          if (!(openedAt >= goLiveAt)) break;

          // Whose checkout this is. A signed-out checkout carries only an
          // address; if that address has an account, it is that account's
          // purchases, unsubscribe and saved progress that count. (Signed out
          // at checkout, a buyer or an unsubscribed member was not seen as one.)
          const emailQuoted = `"${to.replace(/["\\]/g, "")}"`;
          const whose = supa.from("profiles").select("id, email_opt_out, full_name, stripe_customer_id");
          const { data: profs } = await (sessionUserId
            ? whose.eq("id", sessionUserId)
            : whose.ilike("email", to.replace(/[\\%_]/g, "\\$&"))).limit(1);
          const prof = profs?.[0] ?? null;
          const userId: string | null = sessionUserId ?? prof?.id ?? null;

          // Existing accounts too (founder, 2026-12-31). The other new emails
          // stay with accounts made since go-live; this one also goes to an
          // older account, but only for a checkout opened after that was
          // switched on (the moment its migration was applied). A checkout an
          // older account left before then gets nothing: those people are
          // written to by hand instead. A checkout with no account at all is
          // judged by go-live alone, as before. If the account's age or the
          // switch-on moment cannot be read, nothing is sent.
          if (userId) {
            const { data: acct, error: acctError } = await supa.auth.admin.getUserById(userId);
            const createdAt = acct?.user?.created_at ? Date.parse(acct.user.created_at) : NaN;
            if (acctError || Number.isNaN(createdAt)) {
              console.error(JSON.stringify({ tag: "checkout_recovery_account_unread", fn: "stripe-webhook", user: userId, effect: "no recovery email sent", error: acctError?.message ?? "no creation date" }));
              break;
            }
            if (createdAt < goLiveAt) {
              const { data: allAccounts, error: allAccountsError } = await supa.rpc("checkout_reminder_all_accounts_go_live");
              const allAccountsAt = typeof allAccounts === "string" ? Date.parse(allAccounts) : NaN;
              if (allAccountsError || Number.isNaN(allAccountsAt)) {
                console.error(JSON.stringify({ tag: "checkout_recovery_all_accounts_unread", fn: "stripe-webhook", user: userId, effect: "no recovery email sent", error: allAccountsError?.message ?? "no switch-on moment" }));
                break;
              }
              if (!(openedAt >= allAccountsAt)) break;
            }
          }

          // A buyer gets no recovery email. Four checks, because no single
          // one sees every buyer:
          //   - the account has a Stripe customer (set at purchase, never cleared)
          //   - the account holds any entitlement (long-time subscribers have
          //     no checkout row; one browsing an upgrade is not a prospect)
          //   - a finished checkout under this account OR this address:
          //     'completed', or 'claimed' once a website buyer has signed in
          //     (bought through another session while this one aged out)
          if (prof?.stripe_customer_id) break;
          if (userId) {
            const { count: entitled } = await supa
              .from("user_entitlements")
              .select("user_id", { count: "exact", head: true })
              .eq("user_id", userId);
            if ((entitled ?? 0) > 0) break;
          }
          const mine = userId ? `user_id.eq.${userId},email.ilike.${emailQuoted}` : `email.ilike.${emailQuoted}`;
          const { count: boughtCount } = await supa.from("checkout_attempts")
            .select("id", { count: "exact", head: true })
            .in("status", ["completed", "claimed"])
            .or(mine);
          if ((boughtCount ?? 0) > 0) break;

          // Dedup: another expired attempt in the last 7 days already carried
          // the recovery email (their sessions expire minutes apart; the first
          // one processed wins).
          const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
          const { count: priorExpired } = await supa.from("checkout_attempts")
            .select("id", { count: "exact", head: true })
            .eq("status", "expired")
            .gte("expired_at", since)
            .neq("stripe_session_id", session.id)
            .or(mine);
          if ((priorExpired ?? 0) > 0) break;

          // Honor the unsubscribe flag (recovery is commercial email too).
          if (prof?.email_opt_out) break;

          // What is already saved for them, by the one read every reader uses
          // (member-record.ts). Best-effort: if it cannot be read, the email
          // goes out without that line, which is true either way.
          const facts: RecoveryFacts = { firstName: firstNameOf(prof?.full_name ?? null), interval: attempt?.billing_interval ?? null };
          if (userId) {
            try {
              const profile = await pullProfileRow(supa, userId);
              facts.profileStarted = profile !== null;
              facts.evaluationDone = (await pullShownEvaluation(supa, userId, archivedAtOf(profile))) !== null;
            } catch (e) {
              console.error(JSON.stringify({ tag: "checkout_recovery_record_unread", fn: "stripe-webhook", user: userId, effect: "email sent without the saved-progress line", error: e instanceof Error ? e.message : String(e) }));
            }
          }

          const { subject, html } = buildRecoveryEmail(plan, await unsubscribeUrl(userId), facts);

          // Once per person, ever (founder, Dec '26): it reads as a personal
          // note, and the same note twice gives it away. The claim is written
          // BEFORE the send, for the address and for the account in one
          // insert; if either is already there the insert is refused and
          // nothing is sent. So two checkouts expiring together, or Stripe
          // delivering this event twice, still send one email.
          const claims = [`email:${to.trim().toLowerCase()}`, ...(userId ? [`user:${userId}`] : [])];
          const { error: claimError } = await supa.from("checkout_recovery_claims").insert(claims.map((identity) => ({ identity })));
          if (claimError) {
            if (claimError.code !== "23505") {
              console.error(JSON.stringify({ tag: "checkout_recovery_not_claimed", fn: "stripe-webhook", user: userId, effect: "no recovery email sent", error: claimError.message }));
            }
            break;
          }

          const messageId = await sendViaResend(to, subject, html, `checkout_recovery/${to.trim().toLowerCase()}`);
          await logEmailSend(supa, userId, "checkout_recovery", subject, messageId);
          if (!messageId) {
            // The send failed: take the claim back so a later checkout can try again.
            const { error: releaseError } = await supa.from("checkout_recovery_claims").delete().in("identity", claims);
            if (releaseError) console.error(JSON.stringify({ tag: "checkout_recovery_claim_not_released", fn: "stripe-webhook", user: userId, effect: "this person will get no recovery email", error: releaseError.message }));
          }
          console.log(`[webhook] recovery email ${messageId ? "sent" : "FAILED"} to ${to} (plan=${plan})`);
        } catch (e) {
          console.error("[webhook] checkout.session.expired handling failed:", e);
        }
        break;
      }

      case "customer.subscription.updated": {
        const sub = event.data.object;
        const customerId = sub.customer;
        const subscriptionId = sub.id;
        const status = sub.status;

        // ── Cancellation intent: cancel_at_period_end flipped ──────────────
        // The earliest churn signal there is (weeks of warning). Guarded on
        // previous_attributes so it fires exactly once per flip — incidental
        // updates on a scheduled-cancel sub never re-alert (the zombie
        // lesson). Both directions: true = scheduled, false = a save.
        const prevAttrs = event.data.previous_attributes ?? {};
        if ("cancel_at_period_end" in prevAttrs && prevAttrs.cancel_at_period_end !== sub.cancel_at_period_end) {
          const scheduled = sub.cancel_at_period_end === true;
          // A save-offer link accept flips the flag AND stamps
          // metadata.save_offer_accepted_at in the same update — so the stamp
          // appearing in this very event's changed attributes attributes the
          // un-cancel to the link (save-offer already sent the richer founder
          // alert; skip the generic one). A later portal un-cancel leaves
          // metadata untouched → generic alert as before.
          const savedViaOfferLink = !scheduled &&
            "metadata" in prevAttrs &&
            !!sub.metadata?.save_offer_accepted_at;
          const { data: cWho } = await supa.from("profiles").select("id, email, full_name").eq("stripe_customer_id", customerId).limit(1);
          const cw = cWho?.[0] ?? null;
          const cPlan = sub.metadata?.plan ?? sub.items?.data?.[0]?.price?.metadata?.plan ?? null;
          const lapseSec = (sub.cancel_at as number | null) ?? (sub.current_period_end as number | null) ?? null;
          const feedback = sub.cancellation_details?.feedback ?? null;
          const comment = sub.cancellation_details?.comment ?? null;

          await recordBillingEvent(supa, {
            user_id: cw?.id ?? null, email: cw?.email ?? null,
            stripe_customer_id: customerId, stripe_subscription_id: subscriptionId,
            event_type: scheduled ? "cancel_scheduled" : "cancel_unscheduled",
            plan: cPlan,
            currency: sub.currency ?? null,
            tenure_days: sub.created ? Math.round((Date.now() / 1000 - sub.created) / 86400) : null,
            details: { cancel_at: lapseSec, feedback, comment, ...(savedViaOfferLink ? { saved_via: "save_offer_link" } : {}) },
          });

          // Founder alert with the dossier + lapse date + any exit feedback.
          let cFeatures: string[] = [];
          if (cw) {
            const { data: ents } = await supa
              .from("user_entitlements").select("feature")
              .eq("user_id", cw.id).eq("source", subscriptionId);
            cFeatures = (ents ?? []).map((e: { feature: string }) => e.feature);
          }
          const cTenure = tenureLabel(sub.created ?? null);
          const lapseStr = lapseSec ? new Date(lapseSec * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : null;
          if (scheduled) {
            await alertFounder(
              `Cancellation scheduled: ${cw?.full_name ?? cw?.email ?? customerId}${cPlan ? ` — ${cPlan}` : ""}${cTenure ? `, ${cTenure} in` : ""}${lapseStr ? `, lapses ${lapseStr}` : ""}`,
              [
                `Set to cancel${lapseStr ? ` on <strong>${lapseStr}</strong>` : " at period end"} — access continues until then. This is the save window.`,
                ...churnDossierLines({
                  name: cw?.full_name ?? null, email: cw?.email ?? null, userId: cw?.id ?? null,
                  plan: cPlan, features: cFeatures, subCreatedSec: sub.created ?? null,
                }),
                feedback ? `Stripe exit feedback: <strong>${escapeHtml(String(feedback))}</strong>${comment ? ` — "${escapeHtml(String(comment))}"` : ""}` : "No exit feedback captured.",
              ],
            );
          } else if (!savedViaOfferLink) {
            await alertFounder(
              `Cancellation removed: ${cw?.full_name ?? cw?.email ?? customerId}${cPlan ? ` — ${cPlan}` : ""}`,
              [
                `They un-scheduled their cancellation themselves (no save-offer link involved) — a confirmed save. Subscription continues as normal. No need to send the discount offer.`,
                ...churnDossierLines({
                  name: cw?.full_name ?? null, email: cw?.email ?? null, userId: cw?.id ?? null,
                  plan: cPlan, features: cFeatures, subCreatedSec: sub.created ?? null,
                }),
              ],
            );
          }

          // Customer confirmation (transactional; logged for timeline/opens).
          if (cw?.email) {
            const mail = scheduled
              ? buildCancelScheduledEmail({ fullName: cw.full_name ?? null, plan: cPlan, lapseSec })
              : buildCancelUnscheduledEmail({ fullName: cw.full_name ?? null });
            const msgId = await sendViaResend(cw.email, mail.subject, mail.html);
            await logEmailSend(supa, cw.id, scheduled ? "cancel_scheduled_ack" : "cancel_unscheduled_ack", mail.subject, msgId);
          }
        }

        // Handle plan changes (upgrade/downgrade)
        if (status === "active") {
          const { plan, features } = await getSubscriptionEntitlements(subscriptionId);
          console.log(`Subscription updated: plan=${plan}, features=${features.join(",")}`);

          // Legacy subscriptions: the Stripe account carries ~90 pre-app
          // subscriptions (no app user, no plan metadata) whose renewals fire
          // this event daily. They are nobody's entitlement — skip them
          // quietly before they write a "plan_changed / unknown" ledger row
          // and an error line (2026-11-08: ~6 false errors a day).
          const who = await resolveByCustomer(supa, customerId);
          if (features.length === 0 && !who.user_id) {
            console.log(`[webhook] subscription.updated: ${subscriptionId} has no app user and no resolvable plan (legacy subscription) — ignoring`);
            break;
          }

          // Ledger: a price/items change on a live subscription = plan change.
          if (event.data.previous_attributes?.items) {
            await recordBillingEvent(supa, {
              user_id: who.user_id, email: who.email,
              stripe_customer_id: customerId, stripe_subscription_id: subscriptionId,
              event_type: "plan_changed", plan,
              currency: sub.currency ?? null,
              amount_cents: sub.items?.data?.[0]?.price?.unit_amount ?? null,
            });
          }

          // An unresolvable plan must be a no-op, never a wipe: reconciling
          // against an empty feature set would revoke everything the user paid
          // for because a metadata lookup hiccuped.
          if (features.length === 0) {
            console.error(`[webhook] subscription.updated: no features resolved for plan=${plan}; skipping entitlement reconcile`);
            break;
          }

          const { data: profiles } = await supa.from("profiles").select("id").eq("stripe_customer_id", customerId).limit(1);
          if (profiles && profiles.length > 0) {
            const userId = profiles[0].id;

            // RECONCILE, don't wipe-and-rewrite. subscription.updated fires on
            // every renewal cycle; the old delete-all + re-insert reset every
            // row's granted_at monthly, so "granted" really meant "last
            // renewal" (July '26: misled three separate billing analyses).
            // Targeted delete removes only features no longer in the plan;
            // ignoreDuplicates leaves existing rows — and their original
            // granted_at — untouched. Plan changes still reconcile exactly;
            // renewals become true no-ops on the rows.
            await supa.from("user_entitlements")
              .delete()
              .eq("user_id", userId)
              .eq("source", subscriptionId)
              .not("feature", "in", `(${features.map((f) => `"${f}"`).join(",")})`);

            for (const feature of features) {
              await supa.from("user_entitlements").upsert({
                user_id: userId,
                feature,
                source: subscriptionId,
              }, { onConflict: "user_id,feature,source", ignoreDuplicates: true });
            }

            // Programming archive (2026-11-21): a plan change that dropped
            // Programming ends that access — archive their program(s). After
            // the reconcile, never before; a no-op unless they now hold no
            // Programming from any source and have a program to archive, so
            // the renewals that also fire this event cost two reads.
            if (!features.includes("programming")) {
              await archiveProgramsIfAccessEnded(supa, userId);
            }
            // Engine reset (2026-11-21): a plan change that dropped the
            // Engine ends that access. Same placement as the archive; on a
            // renewal of a plan without the Engine it is two reads and a
            // reset call that finds nothing to change.
            if (!features.includes("engine")) {
              await resetEngineIfAccessEnded(supa, userId);
            }

          }
        } else if (["incomplete_expired", "unpaid", "canceled"].includes(status)) {
          // Terminal statuses: revoke entitlements sourced from this
          // subscription. incomplete_expired (first payment never landed) and
          // unpaid (dunning exhausted, per Stripe revenue-recovery settings)
          // arrive ONLY via this event — customer.subscription.deleted never
          // fires for them, so before this branch existed those users kept
          // access forever (July '26 ops audit). canceled normally arrives via
          // the deleted handler; handling it here too is idempotent insurance.
          // past_due is deliberately NOT revoked — Stripe is still retrying
          // the card and the subscriber is expected to recover.
          const { data: profiles } = await supa.from("profiles").select("id, email, full_name").eq("stripe_customer_id", customerId).limit(1);
          // Capture the products BEFORE revocation deletes the rows — they
          // feed the churn dossier below.
          let revokedFeatures: string[] = [];
          if (profiles && profiles.length > 0) {
            const { data: ents } = await supa
              .from("user_entitlements")
              .select("feature")
              .eq("user_id", profiles[0].id)
              .eq("source", subscriptionId);
            revokedFeatures = (ents ?? []).map((e: { feature: string }) => e.feature);
            console.log(`[webhook] Subscription ${subscriptionId} → ${status}; revoking its entitlements for user ${profiles[0].id}`);
            await supa.from("user_entitlements")
              .delete()
              .eq("user_id", profiles[0].id)
              .eq("source", subscriptionId);
            // Programming archive (2026-11-21). Runs on every re-emitted
            // event like the revocation above; idempotent, and a no-op for
            // someone who holds Programming through another subscription.
            await archiveProgramsIfAccessEnded(supa, profiles[0].id);
            // Engine reset (2026-11-21): same guarantees — a no-op for
            // someone who holds the Engine from any other source, and for
            // someone already reset, so a re-emitted event changes nothing.
            await resetEngineIfAccessEnded(supa, profiles[0].id);
          }

          // Ledger + alert: unpaid/incomplete_expired = INVOLUNTARY churn (the
          // card died, not the intent). 'canceled' is skipped here — the
          // deleted handler records that one.
          //
          // TRANSITION GUARD (July '26 zombie-noise incident): only when this
          // event actually MOVED the subscription to the terminal status —
          // previous_attributes carries the changed fields. Long-dead subs
          // re-emit updated events for incidental reasons (payment method
          // detached, invoice voided, revenue-recovery sweeps), and each one
          // was recorded as fresh churn + a founder email for users who
          // expired months ago. Revocation above still runs on every event
          // (idempotent cleanup); reporting only fires on the transition.
          const becameTerminal =
            typeof event.data.previous_attributes?.status === "string" &&
            event.data.previous_attributes.status !== status;
          if (status !== "canceled" && becameTerminal) {
            // Dedupe: at most one payment_churn row per subscription, so an
            // edge-case double transition can't double-count in reports.
            const { data: priorChurn } = await supa
              .from("billing_events")
              .select("id")
              .eq("stripe_subscription_id", subscriptionId)
              .eq("event_type", "payment_churn")
              .limit(1);
            if (!priorChurn || priorChurn.length === 0) {
              const plan = sub.metadata?.plan ?? sub.items?.data?.[0]?.price?.metadata?.plan ?? null;
              const tenureDays = sub.created ? Math.round((Date.now() / 1000 - sub.created) / 86400) : null;
              await recordBillingEvent(supa, {
                user_id: profiles?.[0]?.id ?? null, email: profiles?.[0]?.email ?? null,
                stripe_customer_id: customerId, stripe_subscription_id: subscriptionId,
                event_type: "payment_churn",
                plan,
                currency: sub.currency ?? null,
                tenure_days: tenureDays,
                details: { terminal_status: status, previous_status: event.data.previous_attributes.status },
              });
              const who = profiles?.[0] ?? null;
              const tenure = tenureLabel(sub.created ?? null);
              await alertFounder(
                `Involuntary churn: ${who?.full_name ?? who?.email ?? customerId}${plan ? ` — ${plan}` : ""}${tenure ? `, ${tenure}` : ""}`,
                [
                  `Subscription went <strong>${escapeHtml(status)}</strong> — payment never recovered. Access revoked.`,
                  ...churnDossierLines({
                    name: who?.full_name ?? null,
                    email: who?.email ?? null,
                    userId: who?.id ?? null,
                    plan,
                    features: revokedFeatures,
                    subCreatedSec: sub.created ?? null,
                  }),
                ],
              );

              // Customer come-back note — same email the auto-cancel path
              // sends. This branch only fires if revenue-recovery ever
              // regresses to parking subs at unpaid instead of canceling.
              if (who?.email) {
                const mail = buildGoodbyeEmail({ fullName: who.full_name ?? null, plan, involuntary: true });
                const msgId = await sendViaResend(who.email, mail.subject, mail.html);
                await logEmailSend(supa, who.id, "goodbye_involuntary", mail.subject, msgId);
              }
            }
          }
        }
        break;
      }

      case "customer.subscription.deleted": {
        const sub = event.data.object;
        const customerId = sub.customer;
        const subscriptionId = sub.id;

        // Subscription cancelled — remove entitlements

        // Find user by stripe_customer_id; capture products BEFORE the
        // revocation deletes the rows (they feed the churn dossier).
        const { data: profiles } = await supa.from("profiles").select("id, email, full_name").eq("stripe_customer_id", customerId).limit(1);
        let canceledFeatures: string[] = [];
        if (profiles && profiles.length > 0) {
          const { data: ents } = await supa
            .from("user_entitlements")
            .select("feature")
            .eq("user_id", profiles[0].id)
            .eq("source", subscriptionId);
          canceledFeatures = (ents ?? []).map((e: { feature: string }) => e.feature);
          // Remove all entitlements granted by this subscription
          await supa.from("user_entitlements")
            .delete()
            .eq("user_id", profiles[0].id)
            .eq("source", subscriptionId);

          // Programming archive (2026-11-21): the subscription is over. The
          // helper checks what they hold NOW, so the old subscription of
          // someone who already bought a new plan archives nothing.
          await archiveProgramsIfAccessEnded(supa, profiles[0].id);
          // Engine reset (2026-11-21): the Engine is reset the moment access
          // ends, so a returner starts at Day 1 from the setup screen. Checks
          // what they hold NOW; never throws.
          await resetEngineIfAccessEnded(supa, profiles[0].id);
        }

        // The fork that decides everything downstream: WHY did this sub end?
        // 'payment_failed' / 'payment_disputed' = INVOLUNTARY (dunning
        // exhausted → the revenue-recovery setting auto-canceled). Everything
        // else ('cancellation_requested', missing) = voluntary. With auto-
        // cancel on, involuntary churn now arrives HERE (not via the 'unpaid'
        // status), so the ledger keeps involuntary distinct via payment_churn.
        const cancelReason = sub.cancellation_details?.reason ?? null;
        const involuntary = cancelReason === "payment_failed" || cancelReason === "payment_disputed";

        const tenureDays = sub.created ? Math.round((Date.now() / 1000 - sub.created) / 86400) : null;
        const plan = sub.metadata?.plan ?? sub.items?.data?.[0]?.price?.metadata?.plan ?? null;
        const who = profiles?.[0] ?? { id: null, email: null, full_name: null };

        // Dedupe involuntary churn (a sub that went unpaid first already has a
        // payment_churn row from the updated handler).
        let alreadyChurned = false;
        if (involuntary) {
          const { data: priorChurn } = await supa
            .from("billing_events").select("id")
            .eq("stripe_subscription_id", subscriptionId)
            .eq("event_type", "payment_churn").limit(1);
          alreadyChurned = (priorChurn?.length ?? 0) > 0;
        }
        if (!alreadyChurned) {
          await recordBillingEvent(supa, {
            user_id: who.id, email: who.email,
            stripe_customer_id: customerId, stripe_subscription_id: subscriptionId,
            event_type: involuntary ? "payment_churn" : "canceled", plan,
            currency: sub.currency ?? null,
            amount_cents: sub.items?.data?.[0]?.price?.unit_amount ?? null,
            tenure_days: tenureDays,
            details: { cancellation_reason: cancelReason, feedback: sub.cancellation_details?.feedback ?? null },
          });
        }
        const tenure = tenureLabel(sub.created ?? null);
        await alertFounder(
          `${involuntary ? "Involuntary churn (card failed)" : "Cancellation"}: ${who.full_name ?? who.email ?? customerId} (${plan ?? "unknown plan"}${tenure ? `, ${tenure}` : ""})`,
          [
            involuntary
              ? `Dunning exhausted — the subscription auto-canceled after all retries failed. Access revoked; they've been emailed the come-back note.`
              : `Canceled <strong>${escapeHtml(plan ?? "unknown plan")}</strong> as scheduled.`,
            ...churnDossierLines({
              name: who.full_name ?? null,
              email: who.email ?? null,
              userId: who.id ?? null,
              plan,
              features: canceledFeatures,
              subCreatedSec: sub.created ?? null,
            }),
            sub.cancellation_details?.feedback ? `Stripe exit feedback: ${escapeHtml(String(sub.cancellation_details.feedback))}` : "No exit feedback captured.",
          ],
        );

        // Customer goodbye — voluntary gets the graceful close, involuntary
        // gets the automated come-back-anytime card note. Logged for timeline
        // visibility and open tracking.
        if (who.email) {
          const mail = buildGoodbyeEmail({ fullName: who.full_name ?? null, plan, involuntary });
          const msgId = await sendViaResend(who.email, mail.subject, mail.html);
          await logEmailSend(supa, who.id, involuntary ? "goodbye_involuntary" : "goodbye_voluntary", mail.subject, msgId);
        }
        break;
      }

      case "invoice.payment_failed": {
        // Involuntary churn starts here — previously invisible until
        // entitlements were revoked days later. Same dialect hazard as
        // payment_succeeded: re-fetch, then read both subscription paths.
        const failedEventInvoice = event.data.object;
        const invoice = (await fetchInvoiceCanonical(failedEventInvoice.id)) ?? failedEventInvoice;
        const failedSubId = invoice.subscription ??
          invoice.parent?.subscription_details?.subscription ?? null;
        if (!failedSubId) break;
        const who = await resolveByCustomer(supa, invoice.customer);
        await recordBillingEvent(supa, {
          user_id: who.user_id, email: who.email ?? invoice.customer_email ?? null,
          stripe_customer_id: invoice.customer, stripe_subscription_id: failedSubId,
          event_type: "payment_failed",
          currency: invoice.currency ?? null,
          amount_cents: invoice.amount_due ?? null,
          details: { attempt_count: invoice.attempt_count ?? null, next_attempt: invoice.next_payment_attempt ?? null },
        });
        // Alert on the FIRST failure only — Stripe's retries handle the rest.
        if ((invoice.attempt_count ?? 1) === 1) {
          await alertFounder(
            `Payment failed: ${who.email ?? invoice.customer_email ?? invoice.customer}`,
            [
              `Renewal payment failed for <strong>${escapeHtml(who.email ?? invoice.customer_email ?? String(invoice.customer))}</strong> (${((invoice.amount_due ?? 0) / 100).toFixed(2)} ${String(invoice.currency ?? "usd").toUpperCase()}).`,
              `Stripe will retry per your revenue-recovery settings${invoice.next_payment_attempt ? "; next attempt is scheduled" : ""}. If dunning emails are enabled, the customer has been notified.`,
            ],
          );
        }
        break;
      }

      case "charge.dispute.created": {
        const dispute = event.data.object;
        // The dispute object has no customer field — it lives on the charge.
        let disputeCustomer: string | null = null;
        if (dispute.charge) {
          try {
            const r = await fetchWithTimeout(`https://api.stripe.com/v1/charges/${dispute.charge}`, {
              headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
            }, 15_000);
            if (r.ok) disputeCustomer = (await r.json())?.customer ?? null;
          } catch { /* record without customer */ }
        }
        const who = await resolveByCustomer(supa, disputeCustomer);
        await recordBillingEvent(supa, {
          user_id: who.user_id, email: who.email,
          stripe_customer_id: disputeCustomer,
          event_type: "dispute",
          currency: dispute.currency ?? null,
          amount_cents: dispute.amount ?? null,
          details: { reason: dispute.reason ?? null, status: dispute.status ?? null, charge: dispute.charge ?? null },
        });
        await alertFounder(
          `⚠️ Chargeback opened: ${who.email ?? "unknown customer"}`,
          [
            `A dispute was opened for ${((dispute.amount ?? 0) / 100).toFixed(2)} ${String(dispute.currency ?? "usd").toUpperCase()} (reason: ${escapeHtml(dispute.reason ?? "unknown")}).`,
            `Respond in the Stripe dashboard — disputes have deadlines.`,
          ],
        );
        break;
      }

      case "invoice.payment_succeeded": {
        // Event payloads arrive in the endpoint's pinned dialect — re-fetch
        // by id and parse the API's answer (see fetchInvoiceCanonical). The
        // event object is only the fallback if the fetch fails, read with
        // both dialects' subscription paths.
        const eventInvoice = event.data.object;
        const invoice = (await fetchInvoiceCanonical(eventInvoice.id)) ?? eventInvoice;
        const customerId = invoice.customer;
        const subscriptionId = invoice.subscription ??
          invoice.parent?.subscription_details?.subscription ?? null;

        // Skip if not a subscription invoice (e.g. one-time charges) — and
        // say so: this exact silent `break` ate every invoice event for
        // months when the endpoint's pinned version moved the field.
        if (!subscriptionId) {
          console.warn(`[webhook] invoice ${invoice.id}: no subscription id in either dialect (billing_reason=${invoice.billing_reason}) — treating as non-subscription invoice`);
          break;
        }

        // Handle every successful subscription payment — initial and renewals
        // alike. engine_months_unlocked is raised here as the single source of
        // truth for Engine content access.
        console.log(`[webhook] Subscription payment: customer=${customerId}, subscription=${subscriptionId}, billing_reason=${invoice.billing_reason}`);

        // One Stripe read, for every paid subscription invoice: the
        // subscription (cadence, period start) and its paid invoices. It used
        // to be made further down, only for plans with Programming or the
        // Engine; the rule below needs the invoice list to answer at all
        // ("is this the subscription's first paid invoice?"), so it moved up.
        // deno-lint-ignore no-explicit-any
        let stripeSub: any = null;
        // deno-lint-ignore no-explicit-any
        let subInvoices: any[] | null = null;
        let stripeWhy = "";
        try {
          const [subResp, invResp] = await Promise.all([
            fetchWithTimeout(`https://api.stripe.com/v1/subscriptions/${subscriptionId}`, {
              headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
            }, 15_000),
            fetchWithTimeout(`https://api.stripe.com/v1/invoices?subscription=${subscriptionId}&status=paid&limit=100`, {
              headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
            }, 15_000),
          ]);
          if (subResp.ok && invResp.ok) {
            stripeSub = await subResp.json();
            subInvoices = (await invResp.json()).data ?? [];
          } else {
            stripeWhy = `stripe ${subResp.status}/${invResp.status}`;
          }
        } catch (e) {
          stripeWhy = `stripe error: ${(e as Error).message}`;
        }
        // The invoice being paid belongs in its own subscription's list even
        // if the list call answered a moment before it showed up there.
        // deno-lint-ignore no-explicit-any
        if (subInvoices && !subInvoices.some((i: any) => i?.id === invoice.id)) subInvoices = [invoice, ...subInvoices];

        // IS THIS A NEW PAID PERIOD? One rule, in _shared/paid-periods.ts
        // (founder decisions, 2026-11-22), for both products: a renewal; the
        // first paid invoice of its subscription (by position — Checkout labels
        // it subscription_update — and at amount 0 too); or a plan change that
        // charged money at least 15 days after the person's last counted
        // period began. This replaces the inline copy that counted EVERY paid
        // plan change (three changes in two days bought three months). The
        // nightly recounts apply the same function, so they cannot re-mint
        // what this gate declines.
        // The person's earlier periods come from the record (paid_periods) —
        // by account and by customer id; a DB read, no Stripe call.
        const knownPayer = await resolveByCustomer(supa, customerId);
        let recordRows: PaidPeriodRow[] = await loadPaidPeriods(supa, knownPayer.user_id, customerId);
        // deno-lint-ignore no-explicit-any
        const listIds = new Set<string>((subInvoices ?? []).map((i: any) => i?.id));
        const priorStarts = recordRows
          .filter((r) => r.counts && r.stripe_invoice_id !== invoice.id && !listIds.has(r.stripe_invoice_id))
          .map((r) => rowStart(r))
          .filter((n): n is number => n != null);
        const decision = decidePeriod(toPaidInvoice(invoice), priorStarts, subInvoices ? subInvoices.map(toPaidInvoice) : null);

        // THE RECORD: every paid subscription invoice gets its row, counted or
        // not. Never throws and never blocks what follows (recordPaidPeriod
        // logs a failed write loudly and returns null).
        const recordThisInvoice = (userId: string | null, features: Set<string> | null) => {
          const embedded = invoiceFeatures(invoice);
          const has = (f: string) => features ? features.has(f) : (embedded?.includes(f) ?? false);
          return recordPaidPeriod(supa, buildPeriodRow(invoice, decision, {
            userId,
            cadence: invoiceCadence(invoice) ?? (stripeSub ? subscriptionCadence(stripeSub) : null) ?? "other",
            includesEngine: has("engine"),
            includesProgramming: has("programming"),
            source: "webhook",
          }));
        };

        if (!decision.counts) {
          await recordThisInvoice(knownPayer.user_id, null);
          console.log(`[webhook] invoice ${invoice.id}: billing_reason=${invoice.billing_reason} amount_paid=${invoice.amount_paid} is not a new period (${decision.reason}) — skipping drip/generation advancement`);
          break;
        }

        // Find user — by stripe_customer_id, then by the Stripe customer's
        // email. The customer id is only written by checkout.session.completed,
        // and Stripe does not order invoice.payment_succeeded after it: on a
        // first payment this lookup historically found nobody and the unlock/
        // generation was silently dropped (July '26 engine audit). The email
        // fallback closes the race for users with accounts (and backfills the
        // customer id); account-less checkouts flow through
        // pending_subscriptions and are trued up by the daily reconcilers.
        let payUserId: string | null = null;
        const { data: payProfiles } = await supa.from("profiles").select("id").eq("stripe_customer_id", customerId).limit(1);
        if (payProfiles && payProfiles.length > 0) {
          payUserId = payProfiles[0].id;
        } else {
          try {
            const custResp = await fetchWithTimeout(`https://api.stripe.com/v1/customers/${customerId}`, {
              headers: { "Authorization": "Basic " + btoa(STRIPE_SECRET_KEY + ":") },
            }, 15_000);
            if (custResp.ok) {
              const cust = await custResp.json();
              if (cust?.email) {
                // Case-insensitive for the same reason as the checkout
                // handler's lookup (Carlos incident).
                const custPattern = String(cust.email).replace(/[%_\\]/g, "\\$&");
                const { data: byEmail } = await supa.from("profiles").select("id, email, stripe_customer_id").ilike("email", custPattern).limit(1);
                if (byEmail && byEmail.length > 0) {
                  payUserId = byEmail[0].id;
                  const storedCustomer = (byEmail[0] as { stripe_customer_id?: string | null }).stripe_customer_id ?? null;
                  if (!storedCustomer) {
                    // Only FILL a missing id — never replace one. Replacing it
                    // re-pointed three profiles at legacy Stripe customers
                    // (Ron, 2026-11-15): a payment from a SECOND customer with
                    // the same email overwrote the id the app's own checkout
                    // stored, so a later cancellation of the real subscription
                    // could no longer find the profile and would leave
                    // entitlements in place.
                    await supa.from("profiles").update({ stripe_customer_id: customerId }).eq("id", payUserId);
                    console.log(`[webhook] invoice ${invoice.id}: matched user by email fallback, backfilled stripe_customer_id`);
                  } else {
                    console.warn(`[webhook] invoice ${invoice.id}: customer ${customerId} matched ${byEmail[0].email} by email but the profile already holds ${storedCustomer} — kept; this is a SECOND Stripe customer for the same person`);
                    await alertFounder(
                      `Second Stripe customer for an app account: ${byEmail[0].email}`,
                      [
                        `Invoice <strong>${escapeHtml(String(invoice.id))}</strong> (${invoice.billing_reason ?? "?"}, ${((invoice.amount_paid ?? 0) / 100).toFixed(2)} ${String(invoice.currency ?? "").toUpperCase()}) was paid by Stripe customer <strong>${escapeHtml(String(customerId))}</strong>, subscription <strong>${escapeHtml(String(subscriptionId))}</strong>.`,
                        `The profile for ${escapeHtml(String(byEmail[0].email))} is linked to a different customer, <strong>${escapeHtml(String(storedCustomer))}</strong>, which was kept.`,
                        `This usually means a subscription bought outside the app's checkout (an old payment link or a Dashboard subscription). Check both customers in Stripe; the app grants nothing for a subscription with no plan metadata, so the person may be paying for nothing.`,
                      ],
                    );
                  }
                }
              }
            }
          } catch { /* fall through to break */ }
        }
        if (!payUserId) {
          // Recorded without an account (found later by its customer id).
          // What it included is read from the invoice's own price metadata.
          await recordThisInvoice(null, null);
          console.warn(`[webhook] invoice ${invoice.id}: no user found for customer ${customerId} (by id or email) — relying on daily reconcilers`);
          break;
        }

        // Check what entitlements the user has
        const { data: payEntitlements } = await supa
          .from("user_entitlements")
          .select("feature")
          .eq("user_id", payUserId)
          .or("expires_at.is.null,expires_at.gt." + new Date().toISOString());

        const payFeatures = new Set((payEntitlements || []).map(e => e.feature));

        // Which products did THIS invoice bill for a NEW period? Skip proration
        // lines (mid-cycle add / upgrade / downgrade) — those are the same month,
        // not a new one, so a subscription update can't tick a drip forward. Each
        // real line resolves to its features via the price metadata, so a payment
        // for one product never advances another (separate purchases stay
        // independent). All Access bills as a single price whose metadata lists
        // every feature, so its one line advances both branches — as intended.
        const billedFeatures = new Set<string>();
        let sawRealLine = false;
        for (const line of (invoice.lines?.data ?? [])) {
          if (line.proration) continue;
          sawRealLine = true;
          for (const f of await priceFeatures(line.price)) billedFeatures.add(f);
        }
        // Safety net: a real line existed but no features resolved (price missing
        // metadata) — fall back to stored entitlements so delivery never silently
        // stops, and log loudly so the misconfiguration is visible.
        let advance = billedFeatures;
        if (billedFeatures.size === 0 && sawRealLine) {
          console.warn(`[webhook] invoice ${invoice.id}: no features resolved from line metadata; falling back to stored entitlements`);
          advance = payFeatures;
        }
        console.log(`[webhook] invoice ${invoice.id} billing_reason=${invoice.billing_reason} advancing=[${[...advance].join(",")}]`);

        // The account was only just resolved (a first payment racing the
        // checkout event): read the record again by account, so a returner's
        // periods under earlier customer records are in the count below.
        if (knownPayer.user_id !== payUserId) recordRows = await loadPaidPeriods(supa, payUserId, customerId);
        // Record this period with the account and the products it billed.
        const storedRow = await recordThisInvoice(payUserId, advance);
        if (storedRow) recordRows = [...recordRows.filter((r) => r.stripe_invoice_id !== storedRow.stripe_invoice_id), storedRow];

        // The person's periods: the record plus this subscription's own
        // invoices (see mergePeriods for why both, and when the second half
        // can go). paidPeriods is the PER-SUBSCRIPTION number — it must stay
        // per subscription: "first paid period of this subscription" is what
        // tells a brand-new subscription from a renewal below.
        const merged = mergePeriods(recordRows, subInvoices, stripeSub);
        const paidPeriods: number | null = subInvoices ? merged.subscriptionCounted : null;
        // First paid period on this subscription. Falls back to the label only
        // when Stripe could not be read (then subscription_create is at least
        // never a false positive).
        const isFirstPaidPeriod = paidPeriods != null
          ? paidPeriods === 1
          : decision.reason === "first_of_subscription";

        // Programming users: trigger next month generation
        if (advance.has("programming")) {
          // Find the user's most recent generated program
          const { data: programs } = await supa
            .from("programs")
            .select("id, generated_months, created_at")
            .eq("user_id", payUserId)
            .eq("source", "generated")
            .is("archived_at", null) // an archived program does not exist to billing (2026-11-21)
            .order("created_at", { ascending: false })
            .limit(1);

          if (programs && programs.length > 0) {
            const program = programs[0];
            // FIRST PAID PERIOD WITH A PROGRAM ALREADY THERE (2026-11-21). This
            // used to be the "returner pause": flag resume-pending and wait for
            // a "Build my next month" tap. A returner no longer reaches here —
            // their program was archived when access ended, so they have no
            // active program and build a new one themselves. Who does reach it:
            //   * a new subscriber who built Month 1 before this invoice event
            //     landed (events are not ordered, and a delivery can be
            //     retried late). The program was created under THIS
            //     subscription, so this invoice is the payment for the month
            //     they already have: nothing to build.
            //   * an athlete with a live program from before this subscription
            //     (an active subscriber who started a second subscription
            //     through checkout, or a comped athlete who started paying).
            //     Pausing them was wrong — nothing is waiting on a tap. It is
            //     a paid period like any other: build the next month.
            // When Stripe could not be read the subscription's start is
            // unknown; build nothing and leave it to the daily reconciler.
            const subStartSec = (stripeSub?.start_date ?? stripeSub?.created ?? null) as number | null;
            const programCreatedMs = Date.parse(String(program.created_at ?? ""));
            const paysForExistingMonth = isFirstPaidPeriod && (
              typeof subStartSec !== "number" ||
              !Number.isFinite(programCreatedMs) ||
              programCreatedMs >= subStartSec * 1000
            );
            if (paysForExistingMonth) {
              console.log(`[webhook] First paid period on ${subscriptionId}: program ${program.id} was built under this subscription (or its start is unknown) — this invoice pays for the month already delivered, nothing to build`);
            } else {
              const nextMonth = (program.generated_months || 1) + 1;
              console.log(`[webhook] Triggering month ${nextMonth} generation for program ${program.id}`);

              // Call generate-next-month using service role (no user token
              // needed). Fire-and-forget: generation runs well past 30s, so
              // awaiting it here only ever produced a timeout logged as an
              // error while the generation itself completed (5 false alarms
              // the week of 2026-11-03). The daily cron heals a real miss.
              const genUrl = `${SUPABASE_URL}/functions/v1/generate-next-month`;
              const genPromise = fetchWithTimeout(genUrl, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${SUPABASE_SERVICE_KEY}`,
                  "x-webhook-user-id": payUserId,
                },
                body: JSON.stringify({ program_id: program.id, user_id: payUserId }),
              }, 150_000)
                .then((r) => { if (!r.ok) console.warn(`[webhook] generate-next-month responded ${r.status} for program ${program.id}`); })
                .catch((e) => console.warn(`[webhook] generate-next-month kickoff did not complete for program ${program.id}: ${(e as Error).message} — daily cron will heal`));
              // deno-lint-ignore no-explicit-any
              (globalThis as any).EdgeRuntime?.waitUntil?.(genPromise);
            }
          }
        }

        // Engine users: raise engine_months_unlocked to what Stripe says has
        // been PAID FOR — never add one. The old +1 keyed the first invoice on
        // billing_reason=subscription_create, but Checkout's first invoice
        // arrives as subscription_update, so the special case never matched
        // and the checkout seed (month 1) plus this +1 double-granted every
        // new subscriber whose checkout event landed first (2026-11-08 audit:
        // 11 of 16 since Oct 9). Counting paid periods off Stripe's invoice
        // list is independent of event order, retries and labels, and uses
        // the SAME math as reconcile-engine-months and the cron. Also creates
        // the athlete_profiles row if absent — an Engine subscriber who pays
        // before picking a program still gets their first month.
        if (advance.has("engine")) {
          const { data: athleteProfile } = await supa
            .from("athlete_profiles")
            .select("engine_months_unlocked")
            .eq("user_id", payUserId)
            .maybeSingle();
          const currentUnlocked = athleteProfile?.engine_months_unlocked ?? 0;

          let target: number | null = null;
          let lastAt: string | null = null;
          let why = stripeWhy;
          if (stripeSub && subInvoices) {
            // Months of every counted, unrefunded period that included the
            // Engine, across the person's history (2026-11-22) — the quarterly
            // drip on the current quarter only.
            const cadence = subscriptionCadence(stripeSub);
            const ent = cadence ? entitledEngineMonthsFromPeriods(merged.periods, stripeSub) : null;
            if (cadence && ent && ent.entitled > 0) {
              target = ent.entitled;
              lastAt = lastUnlockIso(cadence, stripeSub.current_period_start, ent.monthsIntoCurrentQuarter);
              why = `${cadence}:periods=${ent.periods}:sub=${paidPeriods}:entitled=${ent.entitled}`;
            } else {
              why = cadence ? `no_paid_periods` : `unsupported_interval`;
            }
          }

          if (target == null) {
            // Could not compute entitlement. Never guess upward: make sure the
            // athlete at least has month 1 (this invoice IS a paid period) and
            // leave the exact figure to the nightly reconciler.
            console.warn(`[webhook] invoice ${invoice.id}: engine entitlement not computable (${why}) — ensuring month 1, reconciler will true up`);
            target = Math.max(currentUnlocked, 1);
            lastAt = new Date().toISOString();
          }

          const newUnlocked = Math.min(target, ENGINE_MONTHS_CAP);
          if (newUnlocked > currentUnlocked) {
            console.log(`[webhook] Unlocking engine month ${newUnlocked} for user ${payUserId} (${why || "fallback"}, was ${currentUnlocked})`);
            await supa
              .from("athlete_profiles")
              .upsert(
                {
                  user_id: payUserId,
                  engine_months_unlocked: newUnlocked,
                  engine_months_unlocked_last_at: lastAt,
                },
                { onConflict: "user_id" }
              );
          } else {
            console.log(`[webhook] Engine months already at ${currentUnlocked} for user ${payUserId} (${why || "fallback"}) — no change`);
          }
        }

        break;
      }

      case "charge.refunded": {
        const charge = event.data.object;
        const customerId = charge.customer;
        if (!customerId) break;

        // Look up the user by their Stripe customer id.
        const { data: refundProfiles } = await supa
          .from("profiles")
          .select("id")
          .eq("stripe_customer_id", customerId)
          .limit(1);

        // THE RECORD (2026-11-22). A FULL refund takes the period's months
        // back and marks its row, so no recount hands them back (the nightly
        // sweep used to, within a day: Stripe leaves a refunded invoice
        // "paid"). A partial refund lowers nothing.
        const chargeAmount = typeof charge.amount === "number" ? charge.amount : 0;
        const fullyRefunded = charge.refunded === true ||
          (chargeAmount > 0 && (charge.amount_refunded ?? 0) >= chargeAmount);
        const refundedInvoiceId = fullyRefunded ? await chargeInvoiceId(charge) : null;
        let refundedRow: PaidPeriodRow | null = null;
        if (refundedInvoiceId) {
          const { data: rr, error: rrErr } = await supa
            .from("paid_periods").select("*").eq("stripe_invoice_id", refundedInvoiceId).maybeSingle();
          if (rrErr) console.error(`[webhook] Refund: paid_periods read failed for invoice ${refundedInvoiceId}: ${rrErr.message}`);
          refundedRow = (rr as PaidPeriodRow | null) ?? null;
        }
        // Marks the row and lowers the months in ONE database call, once: a
        // row already refunded changes nothing, so a re-delivered event cannot
        // take a second month. The months taken back are the ones the period
        // had released (a quarter refunded in its first month: one, not three).
        const applyRecordedRefund = async (row: PaidPeriodRow, userId: string | null) => {
          const lowerBy = monthsReleased({ months: row.months, cadence: row.cadence, startedSec: rowStart(row) });
          const { data: out, error: outErr } = await supa.rpc("refund_paid_period", {
            p_invoice_id: row.stripe_invoice_id, p_lower_by: lowerBy, p_user_id: userId,
          });
          if (outErr) console.error(`[webhook] Refund: refund_paid_period FAILED for invoice ${row.stripe_invoice_id}: ${outErr.message}`);
          else console.log(`[webhook] Refund: invoice ${row.stripe_invoice_id} recorded: ${JSON.stringify(out)}`);
        };

        if (!refundProfiles || refundProfiles.length === 0) {
          // A charge under a customer record no profile points at any more (an
          // earlier subscription): the row still knows whose it is.
          if (refundedRow) await applyRecordedRefund(refundedRow, null);
          break;
        }
        const refundUserId = refundProfiles[0].id;

        console.log(`[webhook] Refund: customer=${customerId}, user=${refundUserId}, charge=${charge.id}, amount_refunded=${charge.amount_refunded}`);

        // Ledger + alert (refunds were previously only a log line).
        const { data: refundProfile } = await supa.from("profiles").select("email").eq("id", refundUserId).maybeSingle();
        await recordBillingEvent(supa, {
          user_id: refundUserId, email: refundProfile?.email ?? null,
          stripe_customer_id: customerId,
          event_type: "refunded",
          currency: charge.currency ?? null,
          amount_cents: charge.amount_refunded ?? null,
          details: { charge: charge.id },
        });
        await alertFounder(
          `Refund: ${refundProfile?.email ?? customerId}`,
          [`Refunded ${((charge.amount_refunded ?? 0) / 100).toFixed(2)} ${String(charge.currency ?? "usd").toUpperCase()} to <strong>${escapeHtml(refundProfile?.email ?? String(customerId))}</strong>.`],
        );

        if (!fullyRefunded) {
          console.log(`[webhook] Refund: charge ${charge.id} is partly refunded (${charge.amount_refunded} of ${charge.amount}) — no months taken back`);
          break;
        }
        if (refundedRow) {
          await applyRecordedRefund(refundedRow, refundUserId);
          break;
        }

        // NO RECORD ROW for this invoice (it was paid before the record
        // existed and history is not loaded yet): the months are handled as
        // they always were, below. One addition — a stub row marked refunded,
        // so the recounts leave this invoice out and stop handing the month
        // back. The stub never counts for anything itself.
        if (refundedInvoiceId) {
          await recordPaidPeriod(supa, {
            stripe_invoice_id: refundedInvoiceId, user_id: refundUserId,
            customer_email: refundProfile?.email ?? null, stripe_customer_id: customerId, stripe_subscription_id: null,
            paid_at: null, period_start: null, period_end: null,
            amount_paid: chargeAmount || null, currency: charge.currency ?? null, billing_reason: null,
            cadence: "other", includes_engine: false, includes_programming: false,
            counts: false, count_reason: "refunded_unrecorded", months: 0,
            refunded_at: new Date().toISOString(), source: "webhook",
          });
        }

        // Only decrement if the user currently has an active Engine
        // entitlement. Refund-after-cancel cases: the entitlement is already
        // gone, access is already revoked, so a no-op is correct here. Admin
        // override handles edge cases per product decision.
        const { data: refundEntitlements } = await supa
          .from("user_entitlements")
          .select("feature")
          .eq("user_id", refundUserId)
          .eq("feature", "engine")
          .or("expires_at.is.null,expires_at.gt." + new Date().toISOString())
          .limit(1);
        if (!refundEntitlements || refundEntitlements.length === 0) break;

        // Decrement engine_months_unlocked by 1, floored at 0.
        const { data: refundAthleteProfile } = await supa
          .from("athlete_profiles")
          .select("engine_months_unlocked")
          .eq("user_id", refundUserId)
          .maybeSingle();
        if (!refundAthleteProfile) break;

        const refundCurrent = refundAthleteProfile.engine_months_unlocked ?? 0;
        const refundNew = Math.max(refundCurrent - 1, 0);
        if (refundNew < refundCurrent) {
          console.log(`[webhook] Refund: engine months ${refundCurrent} -> ${refundNew} for user ${refundUserId}`);
          await supa
            .from("athlete_profiles")
            .update({ engine_months_unlocked: refundNew })
            .eq("user_id", refundUserId);
        }

        break;
      }

      default:
        console.log("Unhandled event:", event.type);
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("Webhook error:", (e as Error).message);
    // Release the idempotency claim so Stripe's retry of this failed
    // delivery isn't swallowed as a "duplicate".
    if (claimedEventId && claimSupa) {
      try {
        await claimSupa.from("stripe_webhook_events").delete().eq("event_id", claimedEventId);
      } catch (relErr) {
        console.error("[webhook] claim release failed:", (relErr as Error).message);
      }
    }
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 400 });
  }
});

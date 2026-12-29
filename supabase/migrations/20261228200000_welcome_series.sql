-- The welcome series: three emails that replace the single welcome email
-- (welcome_nudge) for everyone who signs up from go-live on.
--
--   welcome_1  a short note from Matt, minutes after the address is confirmed
--   welcome_2  "The free stuff in your account", 36 hours after signup
--   welcome_3  "Quick question", 7 days after signup
--
-- Who gets which:
--   welcome_1  every new signup, except someone who has already bought (an
--              account made at checkout is confirmed at once, and the note
--              says "you can start for free right now").
--   welcome_2  only someone who has not run an evaluation, opened checkout or
--   welcome_3  bought. Starting a profile or asking the Coach a question does
--              not take them out; someone who started a profile gets wording
--              that says so (profile_started). Both need welcome_1 to have
--              gone out first.
--
-- The 3-day hold (welcome_2 and welcome_3): neither goes out within 3 days of
-- any other email to that person, hand-sent or automatic. welcome_1 does not
-- count. A held email waits and goes out when the 3 days are up, as long as it
-- is still inside its window:
--   welcome_2  36 hours to 7 days after signup; after that welcome_3 is the
--              next email instead.
--   welcome_3  7 to 14 days after signup. The email says "a week ago" through
--              day 9 and "over a week ago" after that; past day 14 it is not
--              sent, because neither is true any more.
--
-- Going forward only: the series reads nothing but accounts created at or
-- after the go-live moment, which is the moment this migration is applied.
-- The old welcome email is narrowed to accounts created before it, so those
-- people still get it and nobody gets both.
--
-- Every rule keeps the shared safety model of the other sweeps: confirmed
-- address, not unsubscribed, not an admin, one of each email per person, and
-- a failed send is not a send (it is tried again on the next run).

-- ── Go-live ─────────────────────────────────────────────────────────────────
-- One row, written once. Applying this file again never moves the moment.

CREATE TABLE IF NOT EXISTS lifecycle_settings (
  key text PRIMARY KEY,
  at  timestamptz NOT NULL
);

-- Service-role only: RLS on with no policies, like checkout_attempts.
ALTER TABLE lifecycle_settings ENABLE ROW LEVEL SECURITY;

INSERT INTO lifecycle_settings (key, at)
VALUES ('welcome_series_go_live', now())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.welcome_series_go_live()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT at FROM lifecycle_settings WHERE key = 'welcome_series_go_live';
$$;

REVOKE ALL ON FUNCTION public.welcome_series_go_live() FROM public, anon, authenticated;

-- ── One of each, even when two runs overlap ─────────────────────────────────
-- welcome_1 is swept every few minutes and again by the hourly run. The
-- sender writes its email_sends row BEFORE sending (status 'queued'), and this
-- index lets only one run write it, so two overlapping runs cannot both send.
-- A failed row is outside the index, so a failed send can be tried again.

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_sends_welcome_series_once
  ON email_sends (user_id, template_key)
  WHERE template_key IN ('welcome_1', 'welcome_2', 'welcome_3')
    AND status <> 'failed';

-- ── welcome_1: the note from Matt ───────────────────────────────────────────
-- Confirmed within the last 3 days (so a stalled job cannot wake up and
-- welcome someone weeks late), signed up since go-live, never sent it.
-- Buyers are left out three ways, because an account made at checkout can be
-- seen here a moment before its purchase is attached: how the account was
-- made, what it holds, and any finished checkout under its address.

CREATE OR REPLACE FUNCTION public.welcome_1_candidates(p_limit int DEFAULT 25)
RETURNS TABLE (user_id uuid, email text, full_name text, signed_up_at timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT au.id, p.email, p.full_name, au.created_at
  FROM auth.users au
  JOIN profiles p ON p.id = au.id
  WHERE au.created_at >= welcome_series_go_live()
    AND au.email_confirmed_at >= now() - interval '3 days'
    AND p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND COALESCE(p.role, 'user') <> 'admin'
    AND COALESCE(au.raw_user_meta_data->>'acquisition', '') <> 'checkout'
    AND p.stripe_customer_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_entitlements ue WHERE ue.user_id = au.id)
    AND NOT EXISTS (
      SELECT 1 FROM checkout_attempts ca
      WHERE (ca.user_id = au.id OR lower(ca.email) = lower(p.email))
        AND ca.status IN ('completed', 'claimed')
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key = 'welcome_1'
        AND es.status <> 'failed'
    )
  ORDER BY au.email_confirmed_at ASC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.welcome_1_candidates(int) FROM public, anon, authenticated;

-- ── welcome_2: the free stuff, at 36 hours ──────────────────────────────────
-- welcome_1 must be at least a day old: someone who confirms their address
-- late gets the note first and this a day later, never both at once.
-- questions_used_up: the email leaves out its Coach section for someone who
-- has already asked all three free questions.

CREATE OR REPLACE FUNCTION public.welcome_2_candidates(p_limit int DEFAULT 25)
RETURNS TABLE (user_id uuid, email text, full_name text, signed_up_at timestamptz, profile_started boolean, questions_used_up boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT au.id, p.email, p.full_name, au.created_at,
         EXISTS (SELECT 1 FROM athlete_profiles ap WHERE ap.user_id = au.id),
         -- all three free Coach questions asked: the same count the
         -- three-questions email goes by
         (SELECT COUNT(*) FROM chat_messages cm WHERE cm.user_id = au.id) >= 3
  FROM auth.users au
  JOIN profiles p ON p.id = au.id
  WHERE au.created_at >= welcome_series_go_live()
    AND au.created_at BETWEEN now() - interval '7 days' AND now() - interval '36 hours'
    AND au.email_confirmed_at IS NOT NULL
    AND p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND COALESCE(p.role, 'user') <> 'admin'
    -- has not run an evaluation, opened checkout or bought
    AND NOT EXISTS (
      SELECT 1 FROM profile_evaluations pe
      WHERE pe.user_id = au.id AND pe.initiated_by = 'user'
    )
    AND NOT EXISTS (
      SELECT 1 FROM checkout_attempts ca
      WHERE ca.user_id = au.id OR lower(ca.email) = lower(p.email)
    )
    AND p.stripe_customer_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_entitlements ue WHERE ue.user_id = au.id)
    -- the note went out, at least a day ago
    AND EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key = 'welcome_1'
        AND es.status <> 'failed'
        AND es.sent_at <= now() - interval '24 hours'
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key = 'welcome_2'
        AND es.status <> 'failed'
    )
    -- the 3-day hold: any other email, hand-sent or automatic, except the note
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key <> 'welcome_1'
        AND es.status <> 'failed'
        AND es.sent_at >= now() - interval '3 days'
    )
  ORDER BY au.created_at ASC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.welcome_2_candidates(int) FROM public, anon, authenticated;

-- ── welcome_3: the quick question, at day 7 ─────────────────────────────────
-- Does not need welcome_2: someone whose welcome_2 was held past day 7 gets
-- this one instead. welcome_2 counts toward the hold, so the two are always
-- at least 3 days apart.

CREATE OR REPLACE FUNCTION public.welcome_3_candidates(p_limit int DEFAULT 25)
RETURNS TABLE (user_id uuid, email text, full_name text, signed_up_at timestamptz, profile_started boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT au.id, p.email, p.full_name, au.created_at,
         EXISTS (SELECT 1 FROM athlete_profiles ap WHERE ap.user_id = au.id)
  FROM auth.users au
  JOIN profiles p ON p.id = au.id
  WHERE au.created_at >= welcome_series_go_live()
    AND au.created_at BETWEEN now() - interval '14 days' AND now() - interval '7 days'
    AND au.email_confirmed_at IS NOT NULL
    AND p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND COALESCE(p.role, 'user') <> 'admin'
    -- has not run an evaluation, opened checkout or bought
    AND NOT EXISTS (
      SELECT 1 FROM profile_evaluations pe
      WHERE pe.user_id = au.id AND pe.initiated_by = 'user'
    )
    AND NOT EXISTS (
      SELECT 1 FROM checkout_attempts ca
      WHERE ca.user_id = au.id OR lower(ca.email) = lower(p.email)
    )
    AND p.stripe_customer_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_entitlements ue WHERE ue.user_id = au.id)
    -- the note went out, at least a day ago
    AND EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key = 'welcome_1'
        AND es.status <> 'failed'
        AND es.sent_at <= now() - interval '24 hours'
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key = 'welcome_3'
        AND es.status <> 'failed'
    )
    -- the 3-day hold: any other email, hand-sent or automatic, except the note
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.template_key <> 'welcome_1'
        AND es.status <> 'failed'
        AND es.sent_at >= now() - interval '3 days'
    )
  ORDER BY au.created_at ASC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.welcome_3_candidates(int) FROM public, anon, authenticated;

-- ── The old welcome email: only for accounts from before go-live ────────────
-- Same rules as before, plus one line. It runs dry by itself 7 days after
-- go-live, when its own window has passed every account it can still see.

CREATE OR REPLACE FUNCTION public.welcome_nudge_candidates(p_limit int DEFAULT 25)
RETURNS TABLE (user_id uuid, email text, full_name text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT au.id, p.email, p.full_name
  FROM auth.users au
  JOIN profiles p ON p.id = au.id
  WHERE au.created_at BETWEEN now() - interval '7 days' AND now() - interval '36 hours'
    AND au.created_at < welcome_series_go_live()
    AND au.email_confirmed_at IS NOT NULL
    AND p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND COALESCE(p.role, 'user') <> 'admin'
    AND NOT EXISTS (SELECT 1 FROM user_entitlements ue WHERE ue.user_id = au.id)
    AND NOT EXISTS (SELECT 1 FROM checkout_attempts ca WHERE ca.user_id = au.id)
    AND NOT EXISTS (SELECT 1 FROM chat_messages cm WHERE cm.user_id = au.id)
    AND NOT EXISTS (SELECT 1 FROM athlete_profiles ap WHERE ap.user_id = au.id)
    AND NOT EXISTS (SELECT 1 FROM workout_logs wl WHERE wl.user_id = au.id)
    -- never emailed — but a FAILED send is not a send; retry next run
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id AND es.status <> 'failed'
    )
  ORDER BY au.created_at ASC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.welcome_nudge_candidates(int) FROM public, anon, authenticated;

-- ── The three-questions email: the note does not delay it ───────────────────
-- Its rule is "no other email in the last 5 days". Every new signup now gets
-- welcome_1 within minutes, which would have pushed this email back 5 days for
-- everyone. welcome_1 is left out of that count, here as in the 3-day hold, so
-- this email goes out when it always did. Who gets it, and when, is unchanged.
--
-- It also now says two things about each person, which choose the wording:
--   has_evaluation   they have finished an evaluation they ran themselves
--                    (the same test the evaluation follow-up uses). Without
--                    one, the email points them to the free evaluation.
--   profile_started  they have a saved profile.
-- A function's columns cannot be changed in place, so it is dropped and made
-- again. The sender deployed before this file reads only the first three
-- columns and keeps working.
--
-- Two more changes (founder, 2026-12-29):
--   - New accounts only: like the welcome series, this email now goes only
--     to accounts created at or after go-live. Accounts from before it are
--     kept separate for now and get none of these emails, whatever they do.
--   - A buyer gets none of these emails. A finished checkout now also counts
--     when it is under their address and not their account (bought signed
--     out), and when it reads 'claimed' (a website buyer who has signed in).

DROP FUNCTION IF EXISTS public.free_limit_candidates(int);

CREATE FUNCTION public.free_limit_candidates(p_limit int DEFAULT 25)
RETURNS TABLE (user_id uuid, email text, full_name text, has_evaluation boolean, profile_started boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH hitters AS (
    SELECT cm.user_id AS uid, MAX(cm.created_at) AS last_q
    FROM chat_messages cm
    GROUP BY cm.user_id
    HAVING COUNT(*) >= 3
       AND MAX(cm.created_at) >= now() - interval '7 days'
  )
  SELECT p.id, p.email, p.full_name,
         EXISTS (
           SELECT 1 FROM profile_evaluations pe
           WHERE pe.user_id = p.id AND pe.initiated_by = 'user' AND pe.status = 'complete'
         ),
         EXISTS (SELECT 1 FROM athlete_profiles ap WHERE ap.user_id = p.id)
  FROM hitters h
  JOIN profiles p ON p.id = h.uid
  JOIN auth.users au ON au.id = p.id
  WHERE au.created_at >= welcome_series_go_live()
    AND p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND COALESCE(p.role, 'user') <> 'admin'
    AND p.stripe_customer_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM user_entitlements ue
      WHERE ue.user_id = p.id
        AND (ue.expires_at IS NULL OR ue.expires_at > now())
    )
    AND NOT EXISTS (
      SELECT 1 FROM checkout_attempts ca
      WHERE (ca.user_id = p.id OR lower(ca.email) = lower(p.email))
        AND ca.status IN ('completed', 'claimed')
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = p.id
        AND es.template_key = 'free_limit_nudge'
        AND es.status <> 'failed'
    )
    -- cadence cap: no successful email in the last 5 days, the note aside
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = p.id
        AND es.template_key <> 'welcome_1'
        AND es.status <> 'failed'
        AND es.sent_at >= now() - interval '5 days'
    )
  ORDER BY h.last_q ASC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.free_limit_candidates(int) FROM public, anon, authenticated;

-- ── The evaluation follow-up: 3 days after the three-questions email ────────
-- Someone can finish their evaluation and use up their three questions in the
-- same few days. The follow-up now waits until 3 days after the
-- three-questions email, if they got one, so the two never land together.
--
-- The follow-up's window is 24 hours to 7 days after the evaluation. A
-- three-questions email sent on days 4 to 7 would hold the follow-up past
-- day 7 and it would never be sent, so for exactly those people the window
-- stays open to day 11 (day 7, plus the 3-day hold, plus a day's slack).
-- Everyone else keeps the 7-day ceiling.
--
-- Two more changes (founder, 2026-12-29):
--   - New accounts only: this email now goes only to accounts created at
--     or after go-live, like the welcome series.
--   - A buyer gets none of these emails. The rule already left out anyone
--     with a live entitlement or any checkout under their account; it now
--     also leaves out anyone who has ever paid (a Stripe customer on the
--     profile) and anyone with a checkout under their address.

CREATE OR REPLACE FUNCTION public.eval_followup_candidates(p_limit int DEFAULT 25)
RETURNS TABLE (user_id uuid, email text, full_name text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH evaluated AS (
    SELECT pe.user_id AS uid, MAX(pe.created_at) AS last_eval
    FROM profile_evaluations pe
    WHERE pe.initiated_by = 'user' AND pe.status = 'complete'
    GROUP BY pe.user_id
    HAVING MAX(pe.created_at) BETWEEN now() - interval '11 days' AND now() - interval '24 hours'
  )
  SELECT p.id, p.email, p.full_name
  FROM evaluated ev
  JOIN profiles p ON p.id = ev.uid
  JOIN auth.users au ON au.id = p.id
  WHERE au.created_at >= welcome_series_go_live()
    AND p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND COALESCE(p.role, 'user') <> 'admin'
    AND NOT EXISTS (
      SELECT 1 FROM user_entitlements ue
      WHERE ue.user_id = p.id
        AND (ue.expires_at IS NULL OR ue.expires_at > now())
    )
    -- a buyer, past or present, gets none of these emails
    AND p.stripe_customer_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM checkout_attempts ca
      WHERE ca.user_id = p.id OR lower(ca.email) = lower(p.email)
    )
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = p.id
        AND es.template_key = 'eval_followup'
        AND es.status <> 'failed'
    )
    -- the hold: 3 days after the three-questions email
    AND NOT EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = p.id
        AND es.template_key = 'free_limit_nudge'
        AND es.status <> 'failed'
        AND es.sent_at >= now() - interval '3 days'
    )
    -- the window: 7 days, or 11 for someone the hold kept past day 7
    AND (
      ev.last_eval >= now() - interval '7 days'
      OR EXISTS (
        SELECT 1 FROM email_sends es
        WHERE es.user_id = p.id
          AND es.template_key = 'free_limit_nudge'
          AND es.status <> 'failed'
          AND es.sent_at BETWEEN ev.last_eval + interval '4 days' AND ev.last_eval + interval '7 days'
      )
    )
  ORDER BY ev.last_eval ASC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.eval_followup_candidates(int) FROM public, anon, authenticated;

-- ── Checkout recovery: once per person ──────────────────────────────────────
-- The recovery email used to go again each time someone left a checkout, at
-- most once in 7 days. It now goes once per person, ever (founder,
-- 2026-12-29).
--
-- email_sends cannot hold that promise: it needs an account, and a signed-out
-- checkout has only an address. So the sender (stripe-webhook) writes a row
-- here BEFORE it sends: one for the address, and one for the account when
-- there is one, in a single insert. If either already exists the insert is
-- refused and nothing is sent. That holds when two of a person's checkouts
-- expire in the same second and when Stripe delivers the same event twice.
-- A send that fails takes its rows back out, so a later checkout can try
-- again. The table starts empty, so the old wording does not count: someone
-- who got that can get the new one once.
--
--   identity   'email:<address, lower case>'  or  'user:<account id>'

CREATE TABLE IF NOT EXISTS checkout_recovery_claims (
  identity   text PRIMARY KEY,
  claimed_at timestamptz NOT NULL DEFAULT now()
);

-- Service-role only: RLS on with no policies, like checkout_attempts.
ALTER TABLE checkout_recovery_claims ENABLE ROW LEVEL SECURITY;

-- ── The three-questions email and the evaluation follow-up: one of each ─────
-- Their rules already send each one once per person. This makes it hold when
-- two runs overlap: the sender writes its email_sends row before sending, and
-- this index lets only one such row exist per person (a failed row is
-- outside it, so a failed send can be tried again).
--
-- It covers rows from 2026-12-29 on. Older rows are left out on purpose: the
-- rules already see them, and a pair of them from the past must not stop this
-- file from applying.

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_sends_followups_once
  ON email_sends (user_id, template_key)
  WHERE template_key IN ('free_limit_nudge', 'eval_followup')
    AND status <> 'failed'
    AND sent_at >= TIMESTAMPTZ '2026-12-29 00:00:00+00';

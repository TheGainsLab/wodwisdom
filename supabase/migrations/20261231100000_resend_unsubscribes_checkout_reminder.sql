-- Two changes before the first outreach email goes out from Resend
-- (founder, 2026-12-31).
--
-- 1. Unsubscribing in Resend unsubscribes in the app.
--    Outreach is sent from Resend, and its unsubscribe link is Resend's own.
--    Until now the app never heard about it: someone who unsubscribed there
--    kept getting the app's automatic emails. Now the app's own flag
--    (profiles.email_opt_out, the one every automatic email already honors)
--    is set for them, two ways:
--      - at once, when Resend reports the change (email-webhook, the
--        contact.created / contact.updated events)
--      - at every sync (sync-resend-audiences), which also catches anyone
--        the report missed
--    One direction only: nothing here ever subscribes anyone again.
--
-- 2. A Resend list is not a list of past users unless it is marked as one.
--    The sync used to tag every app account found in ANY Resend list as a
--    past user. A list made for outreach holds ordinary app members, so they
--    would all have been tagged. Each list now carries a mark; the lists the
--    sync has seen up to now keep it (that is what they were), and a list
--    that appears from now on starts without it. The Ops page shows the lists
--    and lets an admin change the mark.
--
-- 3. The unfinished-checkout reminder goes to older accounts too.
--    It was limited to accounts made since the new emails went live. It now
--    also goes to an older account, for a checkout opened from the moment
--    this file is applied. A checkout left before then gets no reminder.

-- ── Which Resend lists are past-user lists ──────────────────────────────────

CREATE TABLE IF NOT EXISTS public.resend_audiences (
  audience_id   text PRIMARY KEY,
  audience_name text,
  past_platform boolean NOT NULL DEFAULT false,
  first_seen_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.resend_audiences IS
  'One row per Resend list the sync has seen. past_platform = its contacts are customers of the previous platforms (kept in legacy_contacts and tagged as past users). A list without the mark is read for unsubscribes only.';

-- Service-role only: RLS on, no policies, like legacy_contacts.
ALTER TABLE public.resend_audiences ENABLE ROW LEVEL SECURITY;

-- Every list synced so far is a past-user list. Applying this file again
-- changes nothing.
INSERT INTO public.resend_audiences (audience_id, audience_name, past_platform)
SELECT lc.audience_id, max(lc.audience_name), true
FROM public.legacy_contacts lc
GROUP BY lc.audience_id
ON CONFLICT (audience_id) DO NOTHING;

-- ── Unsubscribed in Resend = unsubscribed in the app ────────────────────────
-- Takes addresses Resend reports as unsubscribed and sets the app's flag on
-- the accounts that have them. Returns how many accounts changed. It only
-- ever sets the flag.

CREATE OR REPLACE FUNCTION public.apply_resend_unsubscribes(p_emails text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  changed integer;
BEGIN
  UPDATE profiles p
  SET email_opt_out = true
  WHERE NOT p.email_opt_out
    AND p.email IS NOT NULL
    AND lower(btrim(p.email)) IN (
      SELECT lower(btrim(e)) FROM unnest(p_emails) AS e WHERE btrim(COALESCE(e, '')) <> ''
    );
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_resend_unsubscribes(text[]) FROM public, anon, authenticated;

-- ── The Ops page: see the lists, change the mark ────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_resend_audiences()
RETURNS TABLE (
  audience_id text,
  audience_name text,
  past_platform boolean,
  first_seen_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT ra.audience_id, ra.audience_name, ra.past_platform, ra.first_seen_at
  FROM resend_audiences ra
  ORDER BY ra.first_seen_at, ra.audience_name;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resend_audiences() FROM public;
GRANT EXECUTE ON FUNCTION public.admin_resend_audiences() TO authenticated;

-- Taking the mark off removes that list's contacts from legacy_contacts at
-- once, so the past-user tags it caused go with it. Putting the mark on takes
-- effect at the next sync, which is when the contacts are read again.
CREATE OR REPLACE FUNCTION public.admin_set_resend_audience_past_platform(
  p_audience_id text,
  p_past_platform boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  UPDATE resend_audiences
  SET past_platform = p_past_platform
  WHERE audience_id = p_audience_id;

  IF NOT p_past_platform THEN
    DELETE FROM legacy_contacts WHERE audience_id = p_audience_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_resend_audience_past_platform(text, boolean) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_set_resend_audience_past_platform(text, boolean) TO authenticated;

-- ── The checkout reminder for older accounts: from now on ───────────────────
-- One row, written once, like welcome_series_go_live. Applying this file
-- again never moves the moment.

INSERT INTO lifecycle_settings (key, at)
VALUES ('checkout_reminder_all_accounts_go_live', now())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.checkout_reminder_all_accounts_go_live()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT at FROM lifecycle_settings WHERE key = 'checkout_reminder_all_accounts_go_live';
$$;

REVOKE ALL ON FUNCTION public.checkout_reminder_all_accounts_go_live() FROM public, anon, authenticated;

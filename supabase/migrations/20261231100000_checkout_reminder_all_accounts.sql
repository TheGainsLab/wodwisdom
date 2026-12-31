-- The unfinished-checkout reminder goes to older accounts too
-- (founder, 2026-12-31).
--
-- It was limited to accounts made since the new emails went live
-- (welcome_series_go_live). It now also goes to an older account, for a
-- checkout opened from the moment this file is applied. A checkout an older
-- account left before then gets no reminder. The other automatic emails stay
-- with accounts made since go-live.
--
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

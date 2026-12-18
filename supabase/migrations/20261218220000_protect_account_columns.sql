-- The account row's protected columns (owner ran this 2026-12-18).
--
-- The "Users can update own profile" rule has no check on the new values, so
-- a signed-in member could change any column of their own profiles row from
-- the browser: make themselves an admin (role), take another person's
-- unclaimed pending subscription (email, through on_profile_claim_subscription),
-- point at another billing record (stripe_customer_id) or undo a leaderboard
-- exclusion. No page has ever written these four columns.
--
-- Same pattern as the Engine paywall guard (20260714000000): only the
-- end-user roles are fenced. The server, the SQL editor and the database's
-- own routines are not.
--
-- Tested on the live database 2026-12-18: an update of role as a signed-in
-- member is refused with this message.

CREATE OR REPLACE FUNCTION public.protect_account_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
       OR NEW.leaderboard_excluded IS DISTINCT FROM OLD.leaderboard_excluded THEN
      RAISE EXCEPTION 'this account field is managed by the server'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_account_columns ON public.profiles;
CREATE TRIGGER trg_protect_account_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_account_columns();

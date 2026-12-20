-- NOT APPLIED BY THE BUILD. Prepared for the owner to run in the SQL editor.
--
-- D116 (owner, 2026-12-19): profiles.timezone fills itself with 'UTC' for
-- every new account, so 'UTC' alone does not say a member is on UTC. This
-- adds the mark that the app saved the member's zone. Until it is set, the
-- server treats the zone as not on file. The app sets it the next time the
-- member opens the app signed in (account-settings.ts).
--
-- A zone other than 'UTC' can only have been saved by the app (the column
-- never fills itself with anything else), so those accounts are marked here.
-- The accounts holding 'UTC' (68 when read on 2026-12-19) stay unmarked until
-- their app next saves a zone.
--
-- Safe to run before or after the release: the server reads the row without
-- the column until it exists.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS timezone_set_at timestamptz NULL;
COMMENT ON COLUMN profiles.timezone_set_at IS 'When the app saved this member''s time zone. NULL: no zone is on file, whatever profiles.timezone holds (its default is UTC).';

UPDATE profiles SET timezone_set_at = now() WHERE timezone_set_at IS NULL AND timezone <> 'UTC';

-- Look: how many accounts have no zone on file.
SELECT count(*) AS accounts_with_no_zone_on_file FROM profiles WHERE timezone_set_at IS NULL;

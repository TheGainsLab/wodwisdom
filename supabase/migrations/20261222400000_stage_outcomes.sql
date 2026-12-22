-- What happened after you wrote to someone (2026-12-22).
--
-- The Members tab says, per stage, who you have emailed. This says what came
-- of it: of the people you wrote to while they were at a stage, how many
-- later reached a further one, and how many went on to pay.
--
-- The rule, agreed 2026-12-22: a member "moved on" when they reached a later
-- stage at any time after your first email to them at that stage. It is a
-- count of what followed, not of what the email caused: someone who would
-- have moved anyway counts too.
--
--   "You wrote"   an email from the admin composer (template_key = 'custom'),
--                 not failed. Automatic emails do not count.
--   Stage then    worked out from when each step was first reached:
--                   profile    the first save of an athlete profile
--                              (sign-up date for profiles older than
--                              2026-07-06, when their history begins)
--                   evaluated  the first complete evaluation the member ran
--                   checkout   the first checkout opened
--                   paid       the first purchase, or the first paid access
--                 The stage at the time of an email is the furthest step
--                 reached by then.
--   Stages        the four before paying. An email to someone already paying
--                 (or who has paid before) is about keeping them, and is not
--                 counted here.
--   Members       not admin, as everywhere (member_facts()).
--
-- New function, admin only. The page works before this runs: the stage
-- header shows no outcome line.

CREATE OR REPLACE FUNCTION public.admin_stage_outcomes()
RETURNS TABLE (stage text, emailed bigint, moved_on bigint, subscribed bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $func$
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'admin role required';
  END IF;

  RETURN QUERY
  WITH steps AS (
    SELECT
      mf.user_id,
      CASE WHEN mf.profile_step <> 'none' THEN
        -- Profile history starts 2026-07-06, when every profile then in
        -- existence was copied in on one day. For those the true start is
        -- not known, so the sign-up date stands in.
        (SELECT CASE WHEN MIN(h.changed_at) >= '2026-07-07' THEN MIN(h.changed_at) ELSE mf.signup_at END
          FROM athlete_profile_history h WHERE h.user_id = mf.user_id)
      END AS profile_at,
      (SELECT MIN(pe.created_at) FROM profile_evaluations pe
        WHERE pe.user_id = mf.user_id AND pe.status = 'complete' AND pe.initiated_by = 'user') AS eval_at,
      (SELECT MIN(ca.created_at) FROM checkout_attempts ca WHERE ca.user_id = mf.user_id) AS checkout_at,
      LEAST(
        (SELECT MIN(be.created_at) FROM billing_events be WHERE be.user_id = mf.user_id AND be.event_type = 'purchased'),
        (SELECT MIN(ue.granted_at) FROM user_entitlements ue
          WHERE ue.user_id = mf.user_id AND ue.source NOT IN ('manual', 'admin') AND ue.source_kind <> 'gym_grant')
      ) AS paid_at
    FROM member_facts() mf
  ),
  mail AS (
    SELECT es.user_id, es.sent_at,
      CASE
        WHEN s.paid_at <= es.sent_at THEN NULL
        WHEN s.checkout_at <= es.sent_at THEN 'checkout_started'
        WHEN s.eval_at <= es.sent_at THEN 'evaluated'
        WHEN s.profile_at <= es.sent_at THEN 'profile_started'
        ELSE 'signed_up'
      END AS stage_then,
      s.profile_at, s.eval_at, s.checkout_at, s.paid_at
    FROM email_sends es
    JOIN steps s ON s.user_id = es.user_id
    WHERE es.template_key = 'custom' AND es.status <> 'failed' AND es.sent_at IS NOT NULL
  ),
  first_mail AS (
    SELECT DISTINCT ON (m.user_id, m.stage_then) m.*
    FROM mail m
    WHERE m.stage_then IS NOT NULL
    ORDER BY m.user_id, m.stage_then, m.sent_at
  )
  SELECT
    f.stage_then,
    COUNT(*),
    COUNT(*) FILTER (WHERE
      (f.stage_then = 'signed_up' AND GREATEST(f.profile_at, f.eval_at, f.checkout_at, f.paid_at) > f.sent_at)
      OR (f.stage_then = 'profile_started' AND GREATEST(f.eval_at, f.checkout_at, f.paid_at) > f.sent_at)
      OR (f.stage_then = 'evaluated' AND GREATEST(f.checkout_at, f.paid_at) > f.sent_at)
      OR (f.stage_then = 'checkout_started' AND f.paid_at > f.sent_at)
    ),
    COUNT(*) FILTER (WHERE f.paid_at > f.sent_at)
  FROM first_mail f
  GROUP BY f.stage_then;
END;
$func$;

REVOKE ALL ON FUNCTION public.admin_stage_outcomes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_stage_outcomes() TO authenticated;

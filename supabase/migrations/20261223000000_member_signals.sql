-- What a member did lately that says how warm they are (2026-12-23).
--
-- The Members tab lists who is at a stage. This adds, per member, the recent
-- moments worth knowing before writing to them. Nothing new is recorded:
-- every row here is already in a table, only not where the member list reads.
--
--   paywall         app_events 'paywall_hit'            detail: feature
--   upgrade         app_events 'upgrade_tapped'         detail: plan
--   checkout        a checkout opened and not paid      detail: plan
--                   (status started or expired, and no paid checkout since)
--   billing_portal  app_events 'billing_portal_opened'  (often days before a
--                                                        cancellation)
--   save_failed     app_events 'profile_save', ok false detail: why
--   buying_intent   a coach question labelled buying intent
--
-- One row per member and kind: the latest in the last p_days (default 14),
-- with how many times. Members only (member_facts()). Admin only.
--
-- New function. The page works before this runs: rows show no signals and
-- the "Has a signal" filter is not offered.

CREATE OR REPLACE FUNCTION public.admin_member_signals(p_days int DEFAULT 14)
RETURNS TABLE (user_id uuid, kind text, last_at timestamptz, times bigint, detail text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  since timestamptz := now() - make_interval(days => GREATEST(COALESCE(p_days, 14), 1));
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'admin role required';
  END IF;

  RETURN QUERY
  WITH raw AS (
    SELECT e.user_id AS uid,
      CASE e.event
        WHEN 'paywall_hit' THEN 'paywall'
        WHEN 'upgrade_tapped' THEN 'upgrade'
        WHEN 'billing_portal_opened' THEN 'billing_portal'
        ELSE 'save_failed'
      END AS k,
      e.created_at AS at,
      CASE e.event
        WHEN 'paywall_hit' THEN e.props ->> 'feature'
        WHEN 'upgrade_tapped' THEN e.props ->> 'plan'
        WHEN 'profile_save' THEN e.props ->> 'why'
      END AS d
    FROM app_events e
    WHERE e.created_at >= since
      AND (
        e.event IN ('paywall_hit', 'upgrade_tapped', 'billing_portal_opened')
        OR (e.event = 'profile_save' AND e.props ->> 'ok' = 'false')
      )

    UNION ALL
    SELECT ca.user_id, 'checkout', ca.created_at, ca.plan
    FROM checkout_attempts ca
    WHERE ca.created_at >= since AND ca.status NOT IN ('completed', 'claimed')
      -- not a signal once they went on to pay
      AND NOT EXISTS (
        SELECT 1 FROM checkout_attempts done
        WHERE done.user_id = ca.user_id AND done.status IN ('completed', 'claimed') AND done.created_at >= ca.created_at
      )

    UNION ALL
    SELECT cm.user_id, 'buying_intent', cm.created_at, NULL
    FROM chat_question_insights q
    JOIN chat_messages cm ON cm.id = q.message_id
    WHERE q.buying_intent AND cm.created_at >= since
  ),
  ranked AS (
    SELECT r.uid, r.k, r.at, r.d,
      COUNT(*) OVER (PARTITION BY r.uid, r.k) AS n,
      ROW_NUMBER() OVER (PARTITION BY r.uid, r.k ORDER BY r.at DESC) AS rn
    FROM raw r
    JOIN member_facts() mf ON mf.user_id = r.uid
  )
  SELECT x.uid, x.k, x.at, x.n, x.d
  FROM ranked x
  WHERE x.rn = 1
  ORDER BY x.at DESC;
END;
$func$;

REVOKE ALL ON FUNCTION public.admin_member_signals(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_member_signals(int) TO authenticated;

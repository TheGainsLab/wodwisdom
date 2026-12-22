-- The activity feed knows the member's stage, filters by it and by member,
-- and shows what members did in the app (2026-12-23).
--
-- The feed becomes a tab of the admin page. Three things it could not do:
--
--   stage      each row carries the member's stage and sub-group NOW
--              (member_facts()), and p_stage filters to one stage.
--   member     p_user filters to one member.
--   in the app app_events rows join the feed. They were only in Reports,
--              as totals.
--                app_event   paywall hits, upgrade taps, billing portal
--                            opens, profile saves, timers and logs started,
--                            install prompts, calibration trials
--                page_view   page_view, workout_viewed, eval_viewed: where
--                            someone went. Left out unless asked for by
--                            type (the Navigation filter), so the feed
--                            stays about what people did. Counted either
--                            way, so the filter can show its size.
--              client_error is not shown: it says the app broke, and has
--              its own report.
--
-- The per-member timeline is unchanged: it reads member_events(), which
-- this leaves alone.
--
-- Two parameters are added, so the old four-parameter function is dropped
-- first (two functions with one name cannot be told apart by a call that
-- names only shared parameters). The page works before this runs: it asks
-- the old way when the new parameters are refused.

DROP FUNCTION IF EXISTS public.admin_activity_feed(int, int, timestamptz, text[]);

CREATE OR REPLACE FUNCTION public.admin_activity_feed(
  p_days int DEFAULT 3,
  p_limit int DEFAULT 50,
  p_before timestamptz DEFAULT NULL,
  p_types text[] DEFAULT NULL,
  p_stage text DEFAULT NULL,
  p_user uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  days int := LEAST(GREATEST(COALESCE(p_days, 3), 1), 30);
  cutoff timestamptz;
  result jsonb;
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  cutoff := now() - make_interval(days => days);

  PERFORM log_admin_access(
    COALESCE(p_user, '00000000-0000-0000-0000-000000000000'::uuid),
    'activity_feed',
    jsonb_build_object('days', days, 'limit', p_limit, 'before', p_before, 'types', p_types, 'stage', p_stage, 'user', p_user)
  );

  WITH raw AS (
    SELECT e.user_id, e.event_at, e.type, e.detail FROM member_events(p_user, cutoff) e

    UNION ALL
    SELECT ae.user_id, ae.created_at,
      CASE WHEN ae.event IN ('page_view', 'workout_viewed', 'eval_viewed') THEN 'page_view' ELSE 'app_event' END,
      COALESCE(ae.props, '{}'::jsonb) - 'v' || jsonb_build_object('event', ae.event)
    FROM app_events ae
    WHERE ae.created_at >= cutoff
      AND ae.event <> 'client_error'
      AND (p_user IS NULL OR ae.user_id = p_user)
  ),
  -- Members only. A checkout with no account (user_id NULL) still shows,
  -- unless a stage is asked for: it has none.
  ev AS MATERIALIZED (
    SELECT r.user_id, r.event_at, r.type, r.detail, mf.stage, mf.sub_group
    FROM raw r
    LEFT JOIN member_facts() mf ON mf.user_id = r.user_id
    WHERE r.event_at IS NOT NULL
      AND (r.user_id IS NULL OR r.user_id NOT IN (SELECT a.id FROM profiles a WHERE a.role = 'admin'))
      AND (p_stage IS NULL OR mf.stage = p_stage)
  ),
  page AS (
    SELECT ev.*, pr.full_name AS user_name, pr.email AS user_email
    FROM ev
    LEFT JOIN profiles pr ON pr.id = ev.user_id
    WHERE (p_before IS NULL OR ev.event_at < p_before)
      AND CASE WHEN p_types IS NULL THEN ev.type <> 'page_view' ELSE ev.type = ANY(p_types) END
    ORDER BY ev.event_at DESC
    LIMIT p_limit + 1
  )
  SELECT jsonb_build_object(
    'days', days,
    'counts', (
      SELECT COALESCE(jsonb_object_agg(type, n), '{}'::jsonb)
      FROM (SELECT type, count(*) AS n FROM ev GROUP BY type) c
    ),
    'active_users', (SELECT count(DISTINCT user_id) FROM ev),
    'has_more', (SELECT count(*) FROM page) > p_limit,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'event_at', p.event_at, 'type', p.type, 'detail', p.detail,
        'user_id', p.user_id, 'user_name', p.user_name, 'user_email', p.user_email,
        'stage', p.stage, 'stage_group', p.sub_group
      ) ORDER BY p.event_at DESC)
      FROM (SELECT * FROM page ORDER BY event_at DESC LIMIT p_limit) p
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_activity_feed(int, int, timestamptz, text[], text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_activity_feed(int, int, timestamptz, text[], text, uuid) TO authenticated;

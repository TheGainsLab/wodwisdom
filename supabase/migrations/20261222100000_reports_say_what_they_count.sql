-- Reports that say what they count (2026-12-22).
--
-- 1. Revenue, "chose to leave": the average tenure was pulled up by
--    subscriptions older than the app. November 2026: 30 left, average 150
--    days; two of the 30 had run 1,229 and 1,490 days, and the median was 56.
--    New keys beside the old ones (which the monthly email still reads):
--      voluntary_pre_app   subscriptions that began before the app's first
--                          account (the earliest profiles.created_at)
--      voluntary_app       the rest: people who subscribed in this app
--      median_tenure_days  the median tenure of voluntary_app
--      tenure_bands        voluntary_app by how long they stayed
--    A cancellation with no app account is NOT taken as pre-app by that
--    alone: some are recent buyers who never made their account.
--
-- 2. Behavior, profile row: profile_started is counted only where it carries
--    step_done (the first-edit event of 2026-12-21). The older event of the
--    same name was written when the page opened and was shown as "began
--    editing".
--
-- 3. Behavior, funnels: each step is also counted in members
--    (viewed_users, log_started_users, logged_users).
--
-- Every earlier key keeps its name and shape, so the page that is live works
-- before and after this runs.

CREATE OR REPLACE FUNCTION public.monthly_revenue_stats()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH bounds AS (
    SELECT date_trunc('month', now() - interval '1 month') AS m_start,
           date_trunc('month', now()) AS m_end
  ),
  month_events AS (
    SELECT be.* FROM billing_events be, bounds b
    WHERE be.created_at >= b.m_start AND be.created_at < b.m_end
  ),
  app_start AS (
    SELECT MIN(p.created_at) AS at FROM profiles p
  ),
  -- Each voluntary cancellation, and whether its subscription began before
  -- the app existed. With no tenure recorded it cannot be told: counted as
  -- the app's.
  left_month AS (
    SELECT me.tenure_days,
           (me.tenure_days IS NOT NULL
            AND me.created_at - make_interval(days => me.tenure_days) < (SELECT at FROM app_start)) AS pre_app
    FROM month_events me
    WHERE me.event_type = 'canceled'
  )
  SELECT jsonb_build_object(
    'month', to_char((SELECT m_start FROM bounds), 'YYYY-MM'),
    'purchases', (
      SELECT jsonb_build_object(
        'count', COUNT(*),
        'by_plan', COALESCE((SELECT jsonb_object_agg(t.plan, t.cnt) FROM (
          SELECT COALESCE(plan, '?') AS plan, COUNT(*) AS cnt FROM month_events
          WHERE event_type = 'purchased' GROUP BY 1) t), '{}'::jsonb),
        'by_currency', COALESCE((SELECT jsonb_object_agg(t.cur, t.cnt) FROM (
          SELECT COALESCE(currency, '?') AS cur, COUNT(*) AS cnt FROM month_events
          WHERE event_type = 'purchased' GROUP BY 1) t), '{}'::jsonb)
      )
      FROM month_events WHERE event_type = 'purchased'
    ),
    'churn', (
      SELECT jsonb_build_object(
        'voluntary', COUNT(*) FILTER (WHERE event_type = 'canceled'),
        'involuntary', COUNT(*) FILTER (WHERE event_type = 'payment_churn'),
        'avg_tenure_days', ROUND(AVG(tenure_days) FILTER (WHERE event_type = 'canceled' AND tenure_days IS NOT NULL)),
        'voluntary_pre_app', (SELECT COUNT(*) FROM left_month WHERE pre_app),
        'voluntary_app', (SELECT COUNT(*) FROM left_month WHERE NOT pre_app),
        'median_tenure_days', (SELECT ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY tenure_days))
                               FROM left_month WHERE NOT pre_app AND tenure_days IS NOT NULL),
        'tenure_bands', (SELECT jsonb_build_object(
                           'first_month', COUNT(*) FILTER (WHERE tenure_days <= 35),
                           'one_to_three_months', COUNT(*) FILTER (WHERE tenure_days > 35 AND tenure_days <= 100),
                           'longer', COUNT(*) FILTER (WHERE tenure_days > 100))
                         FROM left_month WHERE NOT pre_app AND tenure_days IS NOT NULL)
      )
      FROM month_events
    ),
    'payment_failures', (SELECT COUNT(*) FROM month_events WHERE event_type = 'payment_failed'),
    'refunds', (
      SELECT jsonb_build_object('count', COUNT(*), 'amount_cents', COALESCE(SUM(amount_cents), 0))
      FROM month_events WHERE event_type = 'refunded'
    ),
    'disputes', (SELECT COUNT(*) FROM month_events WHERE event_type = 'dispute'),
    'plan_changes', (SELECT COUNT(*) FROM month_events WHERE event_type = 'plan_changed')
  );
$$;

REVOKE ALL ON FUNCTION public.monthly_revenue_stats() FROM public, anon, authenticated;

-- ── Behavior report ─────────────────────────────────────────────────────────
-- Reproduced from 20261221100000 with only the changes in 2 and 3 above.

CREATE OR REPLACE FUNCTION public.admin_report_behavior()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  PERFORM log_admin_access(auth.uid(), 'reports', jsonb_build_object('section', 'behavior'));

  WITH admins AS (
    SELECT p.id FROM profiles p WHERE p.role = 'admin'
  ),
  ev AS MATERIALIZED (
    SELECT e.user_id, e.event, e.props, e.created_at
    FROM app_events e
    WHERE e.created_at >= now() - interval '7 days'
      AND e.user_id NOT IN (SELECT id FROM admins)
  )
  SELECT jsonb_build_object(
    'events_total', (SELECT COUNT(*) FROM ev),
    'users_seen', (SELECT COUNT(DISTINCT user_id) FROM ev),
    -- The train-without-log funnel: viewed → started timer → opened the
    -- results form (any way in) → actually submitted (real table, not an
    -- event — the ground truth).
    'engine_funnel', (
      SELECT jsonb_build_object(
        'viewed', COUNT(*) FILTER (WHERE event = 'workout_viewed' AND props->>'kind' = 'engine'),
        'timer_started', COUNT(*) FILTER (WHERE event = 'timer_started'),
        'log_started', COUNT(*) FILTER (WHERE event = 'log_started' AND props->>'kind' = 'engine'),
        'log_no_timer', COUNT(*) FILTER (WHERE event = 'log_started' AND props->>'kind' = 'engine' AND props->>'via' = 'no_timer'),
        'logged', (SELECT COUNT(*) FROM engine_workout_sessions s
                   WHERE s.created_at >= now() - interval '7 days' AND s.completed
                     AND s.user_id NOT IN (SELECT id FROM admins)),
        -- The same steps counted in members: one member opening a day seven
        -- times is one member.
        'viewed_users', COUNT(DISTINCT user_id) FILTER (WHERE event = 'workout_viewed' AND props->>'kind' = 'engine'),
        'log_started_users', COUNT(DISTINCT user_id) FILTER (WHERE event = 'log_started' AND props->>'kind' = 'engine'),
        'logged_users', (SELECT COUNT(DISTINCT s.user_id) FROM engine_workout_sessions s
                   WHERE s.created_at >= now() - interval '7 days' AND s.completed
                     AND s.user_id NOT IN (SELECT id FROM admins))
      )
      FROM ev
    ),
    -- The same question for a programming day: opened → opened a block's
    -- Log → a log exists (real table).
    'program_funnel', (
      SELECT jsonb_build_object(
        'viewed', COUNT(*) FILTER (WHERE event = 'workout_viewed' AND props->>'kind' = 'program'),
        'log_started', COUNT(*) FILTER (WHERE event = 'log_started' AND props->>'kind' = 'program'),
        'logged', (SELECT COUNT(*) FROM workout_logs w
                   WHERE w.created_at >= now() - interval '7 days'
                     AND w.user_id NOT IN (SELECT id FROM admins)),
        'viewed_users', COUNT(DISTINCT user_id) FILTER (WHERE event = 'workout_viewed' AND props->>'kind' = 'program'),
        'log_started_users', COUNT(DISTINCT user_id) FILTER (WHERE event = 'log_started' AND props->>'kind' = 'program'),
        'logged_users', (SELECT COUNT(DISTINCT w.user_id) FROM workout_logs w
                   WHERE w.created_at >= now() - interval '7 days'
                     AND w.user_id NOT IN (SELECT id FROM admins))
      )
      FROM ev
    ),
    'nutrition_methods', (
      SELECT COALESCE(jsonb_object_agg(t.method, t.cnt), '{}'::jsonb)
      FROM (SELECT props->>'method' AS method, COUNT(*) AS cnt
            FROM ev WHERE event = 'nutrition_method' GROUP BY 1) t
    ),
    'paywall_hits', (
      SELECT COALESCE(jsonb_object_agg(t.feature, t.cnt), '{}'::jsonb)
      FROM (SELECT props->>'feature' AS feature, COUNT(*) AS cnt
            FROM ev WHERE event = 'paywall_hit' GROUP BY 1) t
    ),
    -- Which pitch sends people to checkout.
    'upgrade_taps', (
      SELECT COALESCE(jsonb_object_agg(t.k, t.cnt), '{}'::jsonb)
      FROM (SELECT COALESCE(props->>'from', '?') || ' → ' || COALESCE(props->>'plan', '?') AS k, COUNT(*) AS cnt
            FROM ev WHERE event = 'upgrade_tapped' GROUP BY 1) t
    ),
    -- The free profile: who began editing, and whether saves go through.
    'profile', (
      SELECT jsonb_build_object(
        -- Only the first-edit events (they carry step_done). Until
        -- 2026-12-21 the same name was written when the page opened.
        'started_users', COUNT(DISTINCT user_id) FILTER (WHERE event = 'profile_started' AND props ? 'step_done'),
        'saves_ok', COUNT(*) FILTER (WHERE event = 'profile_save' AND props->>'ok' = 'true'),
        'saves_failed', COUNT(*) FILTER (WHERE event = 'profile_save' AND props->>'ok' = 'false'),
        'failed_on', COALESCE((
          SELECT jsonb_object_agg(t.k, t.cnt)
          FROM (SELECT COALESCE(props->>'field', props->>'why', '?') AS k, COUNT(*) AS cnt
                FROM ev WHERE event = 'profile_save' AND props->>'ok' = 'false' GROUP BY 1) t
        ), '{}'::jsonb)
      )
      FROM ev
    ),
    -- Pre-churn intent: WHO opened billing management (worth names, not
    -- just a count — each one is a conversation to have).
    'billing_portal', (
      SELECT COALESCE(jsonb_agg(DISTINCT p.email), '[]'::jsonb)
      FROM ev JOIN profiles p ON p.id = ev.user_id
      WHERE ev.event = 'billing_portal_opened'
    ),
    'client_errors', (
      SELECT jsonb_build_object(
        'count', COUNT(*),
        'recent', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('path', t.path, 'msg', t.msg, 'at', t.at))
          FROM (SELECT props->>'path' AS path, props->>'msg' AS msg, created_at AS at
                FROM ev WHERE event = 'client_error'
                ORDER BY created_at DESC LIMIT 5) t
        ), '[]'::jsonb)
      )
      FROM ev WHERE event = 'client_error'
    ),
    'top_routes', (
      SELECT COALESCE(jsonb_object_agg(t.path, t.cnt), '{}'::jsonb)
      FROM (SELECT props->>'path' AS path, COUNT(*) AS cnt
            FROM ev WHERE event = 'page_view'
            GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 12) t
    ),
    'other', (
      SELECT jsonb_build_object(
        'eval_viewed', COUNT(*) FILTER (WHERE event = 'eval_viewed'),
        'profile_started', COUNT(*) FILTER (WHERE event = 'profile_started' AND props ? 'step_done'),
        'share_used', COUNT(*) FILTER (WHERE event = 'share_used'),
        'install_prompts', COUNT(*) FILTER (WHERE event = 'install_prompt')
      )
      FROM ev
    )
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_report_behavior() FROM public;
GRANT EXECUTE ON FUNCTION public.admin_report_behavior() TO authenticated;

-- Behavior report: members only, and the events added on 2026-12-21.
--
-- 1. Admin accounts are left out. The founder's own account was 11% of every
--    event recorded (6,192 of 57,850 by 2026-12-21), inside a report that
--    counts a few hundred a week. Public-site tracking already leaves an
--    admin's browser out (visitorEvents.ts); this is the signed-in side.
-- 2. workout_viewed now also fires for a programming day, so the Engine
--    funnel reads kind = 'engine' only; it used to read every kind.
-- 3. New keys: program_funnel, profile, upgrade_taps. The earlier keys keep
--    their names and shapes, so the page that is live keeps working.
--
-- Vocabulary added in the app the same day (src/lib/appEvents.ts):
--   log_started.via (engine)  timer_done | timer_skipped | no_timer. "Log
--       without the timer" fired nothing before, so about 62% of saved
--       Engine sessions since October had no start event at all.
--   workout_viewed / log_started with kind = 'program'
--   paywall_hit feature = 'programming' (the locked profile step 3)
--   upgrade_tapped { plan, from }
--   profile_started: the first edit of a visit (was: the page opening)
--   profile_save { ok, ... }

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
        'started_users', COUNT(DISTINCT user_id) FILTER (WHERE event = 'profile_started'),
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
        'profile_started', COUNT(*) FILTER (WHERE event = 'profile_started'),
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

COMMENT ON TABLE app_events IS
  'In-app event log, fixed vocabulary (src/lib/appEvents.ts is the census): page_view, workout_viewed, timer_started, log_started, engine_calibration_trial_started, nutrition_method, eval_viewed, paywall_hit, upgrade_tapped, install_prompt, billing_portal_opened, client_error, profile_started, profile_save, share_used; chat_topic_blocked is written by the chat function. Insert-own from clients; reporting reads via SECURITY DEFINER.';

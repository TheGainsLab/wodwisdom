-- One rule for each word the admin pages use (2026-12-22).
--
-- The admin pages each worked these out for themselves, and disagreed:
--   * "Evaluated" was a completed evaluation the member started (the stage),
--     or any evaluation row at all (the Overview tiles, the Outreach list).
--   * "Active" was chat, food, Engine sessions and workout logs. A member who
--     opened the app every day and logged nothing counted as inactive.
--   * The Outreach list sorted people by a rule the app dropped on 2026-10-05
--     (five lifts, a 2k row and a run). An evaluation has since needed only
--     the basics and the athletic section saved, however sparse.
--   * Admin accounts were counted as members in the member list, the Overview,
--     Engagement, chat insights and the activity feed, and left out of
--     Outreach and Subscriber health.
--   * "Lifts, No Eval" and "Eval, No Program" were one total minus another,
--     subtracted in the page: not a count of anyone.
--   * The feed showed "Athlete profile updated" for the app's own writes to
--     the profile row, and showed nothing of what happened to a subscription.
--   * The feed and the per-member timeline were two copies of one query.
--
-- This migration puts each rule in one function and has the admin functions
-- read it. Nothing is stored; every answer is worked out when asked.
--
--   member_activity()        every moment a member did something
--   member_facts()           one row per member: stage, sub-group, the facts
--   member_profile_fields()  the answers a member gives in their profile
--   member_events(user, since)  the rows of the feed and of the timeline
--
-- THE RULES
--   Member     an account that is not an admin.
--   Active     chat, food, Engine session, workout log, an evaluation they
--              started, or any row in the event log (which includes opening
--              a page).
--   Evaluated  has a complete evaluation they started themselves.
--   Paying     holds access that is not a manual, admin or gym grant.
--   Stage      one per member, the furthest reached:
--                signed_up, profile_started, evaluated, checkout_started,
--                subscriber, leaving, churned.
--              'emailed' is gone: it said what we did, not what the member
--              did. It is now a sub-group of evaluated.
--   Sub-group  signed_up         confirmed | unconfirmed
--              profile_started   basics_missing | athletic_unsaved | eval_ready
--              evaluated         not_emailed | emailed
--              checkout_started  this_week | older
--              subscriber        not_started | active | quiet
--              leaving           active | quiet
--              churned           recent | older
--              quiet: nothing for 14 days. not_started: has never logged an
--              Engine session or a workout. recent: left within 30 days.
--
-- The weekly digest's own figures (digest_stats, subscriber_health) are not
-- changed here.
--
-- The page that is live keeps working before this runs: the member list
-- returns one more column, the Outreach list one new sub-group name, and the
-- other functions keep every key they had.

-- ── Who did something, and when ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.member_activity()
RETURNS TABLE (user_id uuid, at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.user_id, a.at FROM (
    SELECT cm.user_id, cm.created_at AS at FROM chat_messages cm
    UNION ALL SELECT es.user_id, es.created_at FROM engine_workout_sessions es
    UNION ALL SELECT wl.user_id, wl.created_at FROM workout_logs wl
    UNION ALL SELECT fe.user_id, fe.created_at FROM food_entries fe
    UNION ALL SELECT pe.user_id, pe.created_at FROM profile_evaluations pe WHERE pe.initiated_by = 'user'
    UNION ALL SELECT ae.user_id, ae.created_at FROM app_events ae
  ) a
  WHERE a.user_id IS NOT NULL
    AND a.user_id NOT IN (SELECT p.id FROM profiles p WHERE p.role = 'admin');
$$;

REVOKE ALL ON FUNCTION public.member_activity() FROM public, anon, authenticated;

-- ── One row per member ──────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.member_facts()
RETURNS TABLE (
  user_id uuid,
  signup_at timestamptz,
  email_confirmed boolean,
  profile_step text,          -- none | basics_missing | athletic_unsaved | eval_ready
  has_lifts boolean,
  evaluated boolean,
  followup_emailed boolean,
  has_generated_program boolean,
  paying boolean,
  last_active_at timestamptz,
  last_training_at timestamptz,
  stage text,
  sub_group text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH m AS (
    SELECT
      p.id AS user_id,
      au.created_at AS signup_at,
      (au.email_confirmed_at IS NOT NULL) AS email_confirmed,
      -- The profile's own steps (supabase/functions/_shared/tier-status.ts):
      -- step 1 is the five basics; step 2 is the athletic section SAVED
      -- (athletic_reviewed_at), whatever it holds. Those two allow an
      -- evaluation.
      CASE
        WHEN ap.user_id IS NULL THEN 'none'
        WHEN NOT (
          COALESCE(ap.age, 0) > 0
          AND COALESCE(ap.height, 0) > 0
          AND COALESCE(ap.bodyweight, 0) > 0
          AND btrim(COALESCE(ap.gender, '')) <> ''
          AND btrim(COALESCE(ap.units, '')) <> ''
        ) THEN 'basics_missing'
        WHEN ap.athletic_reviewed_at IS NULL THEN 'athletic_unsaved'
        ELSE 'eval_ready'
      END AS profile_step,
      (
        ap.lifts IS NOT NULL AND ap.lifts != '{}'::jsonb
        AND EXISTS (SELECT 1 FROM jsonb_each_text(ap.lifts) l WHERE l.value::numeric > 0)
      ) AS has_lifts,
      EXISTS (
        SELECT 1 FROM profile_evaluations pe
        WHERE pe.user_id = p.id AND pe.status = 'complete' AND pe.initiated_by = 'user'
      ) AS evaluated,
      EXISTS (
        SELECT 1 FROM email_sends es
        WHERE es.user_id = p.id AND es.template_key = 'eval_followup' AND es.status <> 'failed'
      ) AS followup_emailed,
      EXISTS (
        SELECT 1 FROM programs pr WHERE pr.user_id = p.id AND pr.source = 'generated'
      ) AS has_generated_program,
      EXISTS (
        SELECT 1 FROM user_entitlements ue
        WHERE ue.user_id = p.id
          AND (ue.expires_at IS NULL OR ue.expires_at > now())
          AND ue.source NOT IN ('manual', 'admin')
          AND ue.source_kind <> 'gym_grant'
      ) AS paying,
      (
        SELECT be.event_type FROM billing_events be
        WHERE be.user_id = p.id AND be.event_type IN ('cancel_scheduled', 'cancel_unscheduled')
        ORDER BY be.created_at DESC LIMIT 1
      ) AS last_cancel_move,
      (
        SELECT MAX(be.created_at) FROM billing_events be
        WHERE be.user_id = p.id AND be.event_type IN ('canceled', 'payment_churn')
      ) AS left_at,
      (SELECT MAX(ca.created_at) FROM checkout_attempts ca WHERE ca.user_id = p.id) AS last_checkout_at,
      act.last_active_at,
      GREATEST(
        (SELECT MAX(es.created_at) FROM engine_workout_sessions es WHERE es.user_id = p.id),
        (SELECT MAX(wl.created_at) FROM workout_logs wl WHERE wl.user_id = p.id)
      ) AS last_training_at
    FROM profiles p
    JOIN auth.users au ON au.id = p.id
    LEFT JOIN athlete_profiles ap ON ap.user_id = p.id
    LEFT JOIN (
      SELECT a.user_id, MAX(a.at) AS last_active_at FROM member_activity() a GROUP BY a.user_id
    ) act ON act.user_id = p.id
    WHERE COALESCE(p.role, 'user') <> 'admin'
  ),
  s AS (
    SELECT m.*,
      CASE
        WHEN m.paying AND m.last_cancel_move = 'cancel_scheduled' THEN 'leaving'
        WHEN m.paying THEN 'subscriber'
        WHEN m.left_at IS NOT NULL THEN 'churned'
        WHEN m.last_checkout_at IS NOT NULL THEN 'checkout_started'
        WHEN m.evaluated THEN 'evaluated'
        WHEN m.profile_step <> 'none' THEN 'profile_started'
        ELSE 'signed_up'
      END AS stage,
      (m.last_active_at IS NULL OR m.last_active_at < now() - interval '14 days') AS quiet
    FROM m
  )
  SELECT
    s.user_id, s.signup_at, s.email_confirmed, s.profile_step, s.has_lifts, s.evaluated,
    s.followup_emailed, s.has_generated_program, s.paying, s.last_active_at, s.last_training_at,
    s.stage,
    CASE s.stage
      WHEN 'signed_up' THEN CASE WHEN s.email_confirmed THEN 'confirmed' ELSE 'unconfirmed' END
      WHEN 'profile_started' THEN s.profile_step
      WHEN 'evaluated' THEN CASE WHEN s.followup_emailed THEN 'emailed' ELSE 'not_emailed' END
      WHEN 'checkout_started' THEN CASE WHEN s.last_checkout_at >= now() - interval '7 days' THEN 'this_week' ELSE 'older' END
      WHEN 'subscriber' THEN CASE WHEN s.last_training_at IS NULL THEN 'not_started' WHEN s.quiet THEN 'quiet' ELSE 'active' END
      WHEN 'leaving' THEN CASE WHEN s.quiet THEN 'quiet' ELSE 'active' END
      WHEN 'churned' THEN CASE WHEN s.left_at >= now() - interval '30 days' THEN 'recent' ELSE 'older' END
    END AS sub_group
  FROM s;
$$;

REVOKE ALL ON FUNCTION public.member_facts() FROM public, anon, authenticated;

-- ── The feed's and the timeline's rows ──────────────────────────────────────

-- The answers a member gives in their profile. Every other column of
-- athlete_profiles is written by the app. A column a member can edit that is
-- added later belongs in this list, or a change to it alone will not show.
CREATE OR REPLACE FUNCTION public.member_profile_fields()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'age', 'height', 'bodyweight', 'gender', 'units',
    'lifts', 'skills', 'conditioning', 'athletic_reviewed_at',
    'days_per_week', 'session_length_minutes', 'goal', 'equipment', 'gym_type',
    'injuries_constraints', 'coaching_intake_raw',
    'years_training', 'self_perception_level', 'training_split',
    'tdee_override', 'engine_goal', 'competition_athlete_id'
  ];
$$;

-- p_user: one member, or NULL for everyone. p_since: from when, or NULL for
-- all time. Admin accounts are NOT left out here: an admin's own timeline
-- still reads; the cross-member feed leaves them out.
CREATE OR REPLACE FUNCTION public.member_events(p_user uuid, p_since timestamptz)
RETURNS TABLE (user_id uuid, event_at timestamptz, type text, detail jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT u.id, u.created_at, 'signup'::text, '{}'::jsonb
    FROM auth.users u
    WHERE (p_since IS NULL OR u.created_at >= p_since) AND (p_user IS NULL OR u.id = p_user)

    UNION ALL
    SELECT u.id, u.email_confirmed_at, 'email_confirmed', '{}'::jsonb
    FROM auth.users u
    WHERE (p_since IS NULL OR u.email_confirmed_at >= p_since) AND (p_user IS NULL OR u.id = p_user)

    -- A profile change is shown only where the member changed something. The
    -- history keeps every write to the row, and most are the app's own (the
    -- engine curve after each session, credits, "intro seen" stamps): about
    -- two in three of the rows the feed showed as "Athlete profile updated".
    -- fields: which of the member's own answers differ from the snapshot before.
    UNION ALL
    SELECT h.user_id, h.changed_at, 'profile_update',
      jsonb_build_object('op', h.op, 'fields', to_jsonb(c.fields))
    FROM athlete_profile_history h
    LEFT JOIN LATERAL (
      SELECT h2.profile FROM athlete_profile_history h2
      WHERE h2.user_id = h.user_id AND h2.id < h.id
      ORDER BY h2.id DESC LIMIT 1
    ) prev ON true
    CROSS JOIN LATERAL (
      SELECT COALESCE(array_agg(x.k ORDER BY x.ord), '{}'::text[]) AS fields
      FROM unnest(member_profile_fields()) WITH ORDINALITY AS x(k, ord)
      WHERE prev.profile IS NOT NULL
        AND COALESCE(h.profile -> x.k, 'null'::jsonb) IS DISTINCT FROM COALESCE(prev.profile -> x.k, 'null'::jsonb)
    ) c
    WHERE (p_since IS NULL OR h.changed_at >= p_since) AND (p_user IS NULL OR h.user_id = p_user)
      AND (h.op = 'INSERT' OR prev.profile IS NULL OR cardinality(c.fields) > 0)

    UNION ALL
    SELECT e.user_id, e.created_at, 'evaluation_profile', jsonb_build_object('id', e.id)
    FROM profile_evaluations e
    WHERE (p_since IS NULL OR e.created_at >= p_since) AND (p_user IS NULL OR e.user_id = p_user)

    UNION ALL
    SELECT e.user_id, e.created_at, 'evaluation_training', jsonb_build_object('id', e.id)
    FROM training_evaluations e
    WHERE (p_since IS NULL OR e.created_at >= p_since) AND (p_user IS NULL OR e.user_id = p_user)

    UNION ALL
    SELECT e.user_id, e.created_at, 'evaluation_nutrition', jsonb_build_object('id', e.id)
    FROM nutrition_evaluations e
    WHERE (p_since IS NULL OR e.created_at >= p_since) AND (p_user IS NULL OR e.user_id = p_user)

    UNION ALL
    SELECT m.user_id, m.created_at, 'chat_question',
      jsonb_build_object('id', m.id, 'question', left(m.question, 160))
    FROM chat_messages m
    WHERE (p_since IS NULL OR m.created_at >= p_since) AND (p_user IS NULL OR m.user_id = p_user)

    UNION ALL
    SELECT r.user_id, r.created_at, 'chat_rating',
      jsonb_build_object('rating', r.rating, 'message_id', r.message_id)
    FROM chat_message_ratings r
    WHERE (p_since IS NULL OR r.created_at >= p_since) AND (p_user IS NULL OR r.user_id = p_user)

    UNION ALL
    SELECT cm.user_id, cm.created_at, 'coach_message',
      jsonb_build_object(
        'id', cm.id, 'message', left(cm.message, 160),
        'image_count', cm.image_count, 'status', cm.status
      )
    FROM coach_messages cm
    WHERE (p_since IS NULL OR cm.created_at >= p_since) AND (p_user IS NULL OR cm.user_id = p_user)

    UNION ALL
    SELECT s.user_id, s.created_at, 'engine_session',
      jsonb_build_object(
        'id', s.id, 'program_day_number', s.program_day_number,
        'day_type', s.day_type, 'modality', s.modality,
        'performance_ratio', s.performance_ratio, 'completed', s.completed
      )
    FROM engine_workout_sessions s
    WHERE (p_since IS NULL OR s.created_at >= p_since) AND (p_user IS NULL OR s.user_id = p_user)

    UNION ALL
    SELECT t.user_id, t.created_at, 'time_trial',
      jsonb_build_object('modality', t.modality, 'total_output', t.total_output, 'units', t.units)
    FROM engine_time_trials t
    WHERE (p_since IS NULL OR t.created_at >= p_since) AND (p_user IS NULL OR t.user_id = p_user)

    UNION ALL
    SELECT w.user_id, w.created_at, 'workout_log',
      jsonb_build_object(
        'id', w.id, 'workout_type', w.workout_type, 'source_type', w.source_type,
        'score', (
          SELECT b.score FROM workout_log_blocks b
          WHERE b.log_id = w.id AND b.score IS NOT NULL
          ORDER BY b.sort_order LIMIT 1
        ),
        'workout_date', w.workout_date
      )
    FROM workout_logs w
    WHERE (p_since IS NULL OR w.created_at >= p_since) AND (p_user IS NULL OR w.user_id = p_user)

    UNION ALL
    SELECT f.user_id, max(f.logged_at), 'nutrition_day',
      jsonb_build_object(
        'day', (f.logged_at AT TIME ZONE 'UTC')::date,
        'entries', count(*), 'calories', round(coalesce(sum(f.calories), 0))
      )
    FROM food_entries f
    WHERE (p_since IS NULL OR f.logged_at >= p_since) AND (p_user IS NULL OR f.user_id = p_user)
    GROUP BY f.user_id, (f.logged_at AT TIME ZONE 'UTC')::date

    UNION ALL
    SELECT p.user_id, p.created_at, 'program_created', jsonb_build_object('id', p.id, 'name', p.name)
    FROM programs p
    WHERE (p_since IS NULL OR p.created_at >= p_since) AND (p_user IS NULL OR p.user_id = p_user)

    UNION ALL
    SELECT g.user_id, g.granted_at, 'entitlement',
      jsonb_build_object(
        'feature', g.feature, 'source', g.source,
        'source_kind', g.source_kind, 'expires_at', g.expires_at
      )
    FROM user_entitlements g
    WHERE (p_since IS NULL OR g.granted_at >= p_since) AND (p_user IS NULL OR g.user_id = p_user)

    -- user_id may be NULL for a checkout with no account; the row still shows.
    UNION ALL
    SELECT c.user_id, c.created_at, 'checkout',
      jsonb_build_object(
        'plan', c.plan, 'interval', c.billing_interval,
        'status', c.status, 'completed_at', c.completed_at
      )
    FROM checkout_attempts c
    WHERE (p_since IS NULL OR c.created_at >= p_since) AND (p_user IS NULL OR c.user_id = p_user)

    UNION ALL
    SELECT s.user_id, s.sent_at, 'email',
      jsonb_build_object(
        'id', s.id, 'subject', s.subject, 'template_key', s.template_key,
        'status', s.status, 'last_event_at', s.last_event_at
      )
    FROM email_sends s
    WHERE (p_since IS NULL OR s.sent_at >= p_since) AND (p_user IS NULL OR s.user_id = p_user)

    -- What happened to a subscription. Not shown before: "Leaving" was worked
    -- out from these rows and the rows themselves were nowhere. Left out:
    -- purchased (the access row already says it) and plan_changed (863 rows,
    -- nearly all the monthly renewal).
    UNION ALL
    SELECT be.user_id, be.created_at, 'billing',
      jsonb_build_object('event', be.event_type, 'plan', be.plan, 'tenure_days', be.tenure_days)
    FROM billing_events be
    WHERE (p_since IS NULL OR be.created_at >= p_since) AND (p_user IS NULL OR be.user_id = p_user)
      AND be.user_id IS NOT NULL
      AND be.event_type IN ('cancel_scheduled', 'cancel_unscheduled', 'canceled',
                            'payment_failed', 'payment_churn', 'refunded', 'dispute')
$$;

REVOKE ALL ON FUNCTION public.member_events(uuid, timestamptz) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_user_timeline(
  target_user_id uuid,
  p_limit int DEFAULT 30,
  p_before timestamptz DEFAULT NULL,
  p_types text[] DEFAULT NULL
) RETURNS jsonb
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

  PERFORM log_admin_access(
    target_user_id,
    'timeline',
    jsonb_build_object('limit', p_limit, 'before', p_before, 'types', p_types)
  );

  WITH ev AS MATERIALIZED (
    SELECT e.event_at, e.type, e.detail FROM member_events(target_user_id, NULL) e
  ),
  page AS (
    SELECT * FROM ev
    WHERE event_at IS NOT NULL
      AND (p_before IS NULL OR event_at < p_before)
      AND (p_types IS NULL OR type = ANY(p_types))
    ORDER BY event_at DESC
    LIMIT p_limit + 1
  )
  SELECT jsonb_build_object(
    'counts', (
      SELECT COALESCE(jsonb_object_agg(type, n), '{}'::jsonb)
      FROM (SELECT type, count(*) AS n FROM ev WHERE event_at IS NOT NULL GROUP BY type) c
    ),
    'has_more', (SELECT count(*) FROM page) > p_limit,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'event_at', p.event_at, 'type', p.type, 'detail', p.detail
      ) ORDER BY p.event_at DESC)
      FROM (SELECT * FROM page ORDER BY event_at DESC LIMIT p_limit) p
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_activity_feed(
  p_days int DEFAULT 3,
  p_limit int DEFAULT 50,
  p_before timestamptz DEFAULT NULL,
  p_types text[] DEFAULT NULL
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
    '00000000-0000-0000-0000-000000000000'::uuid,
    'activity_feed',
    jsonb_build_object('days', days, 'limit', p_limit, 'before', p_before, 'types', p_types)
  );

  -- Members only. A checkout with no account (user_id NULL) still shows.
  WITH ev AS MATERIALIZED (
    SELECT e.user_id, e.event_at, e.type, e.detail FROM member_events(NULL, cutoff) e
    WHERE e.user_id IS NULL
       OR e.user_id NOT IN (SELECT a.id FROM profiles a WHERE a.role = 'admin')
  ),
  page AS (
    SELECT ev.*, pr.full_name AS user_name, pr.email AS user_email
    FROM ev
    LEFT JOIN profiles pr ON pr.id = ev.user_id
    WHERE ev.event_at IS NOT NULL
      AND (p_before IS NULL OR ev.event_at < p_before)
      AND (p_types IS NULL OR ev.type = ANY(p_types))
    ORDER BY ev.event_at DESC
    LIMIT p_limit + 1
  )
  SELECT jsonb_build_object(
    'days', days,
    'counts', (
      SELECT COALESCE(jsonb_object_agg(type, n), '{}'::jsonb)
      FROM (SELECT type, count(*) AS n FROM ev WHERE event_at IS NOT NULL GROUP BY type) c
    ),
    'active_users', (SELECT count(DISTINCT user_id) FROM ev WHERE event_at IS NOT NULL),
    'has_more', (SELECT count(*) FROM page) > p_limit,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'event_at', p.event_at, 'type', p.type, 'detail', p.detail,
        'user_id', p.user_id, 'user_name', p.user_name, 'user_email', p.user_email
      ) ORDER BY p.event_at DESC)
      FROM (SELECT * FROM page ORDER BY event_at DESC LIMIT p_limit) p
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

-- ── The member list ─────────────────────────────────────────────────────────
-- Reproduced from 20260928020000. Changed: last_active, has_evaluation and
-- pipeline_stage are read from member_facts(); stage_group is new. An admin
-- account is still returned (the page leaves it out unless asked) and has no
-- stage.

DROP FUNCTION IF EXISTS admin_user_list_v2();

CREATE OR REPLACE FUNCTION admin_user_list_v2()
RETURNS TABLE(
  id uuid,
  email text,
  full_name text,
  role text,
  signup_date timestamptz,
  last_active timestamptz,
  entitlements text[],
  question_count bigint,
  total_tokens bigint,
  engine_day integer,
  engine_sessions_count bigint,
  nutrition_days_logged bigint,
  workouts_logged bigint,
  programs_count bigint,
  has_profile boolean,
  email_count bigint,
  last_email_at timestamptz,
  is_paid_subscriber boolean,
  competition_linked boolean,
  competition_athlete_label text,
  email_confirmed boolean,
  has_lifts boolean,
  has_evaluation boolean,
  has_generated_program boolean,
  pipeline_stage text,
  stage_group text,
  past_user boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM profiles p2 WHERE p2.id = auth.uid() AND p2.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'admin role required';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.email,
    p.full_name,
    p.role,
    au.created_at as signup_date,
    mf.last_active_at as last_active,
    (
      SELECT ARRAY_AGG(DISTINCT ue.feature)
      FROM user_entitlements ue
      WHERE ue.user_id = p.id
        AND (ue.expires_at IS NULL OR ue.expires_at > NOW())
    ) as entitlements,
    (SELECT COUNT(*) FROM chat_messages cm WHERE cm.user_id = p.id) as question_count,
    (SELECT COALESCE(SUM(cm.input_tokens + cm.output_tokens), 0) FROM chat_messages cm WHERE cm.user_id = p.id) as total_tokens,
    ap.engine_current_day as engine_day,
    (SELECT COUNT(*) FROM engine_workout_sessions es WHERE es.user_id = p.id) as engine_sessions_count,
    (SELECT COUNT(DISTINCT dn.date) FROM daily_nutrition dn WHERE dn.user_id = p.id) as nutrition_days_logged,
    (SELECT COUNT(*) FROM workout_logs wl WHERE wl.user_id = p.id) as workouts_logged,
    (SELECT COUNT(*) FROM programs pr WHERE pr.user_id = p.id) as programs_count,
    (ap.user_id IS NOT NULL) as has_profile,
    (SELECT COUNT(*) FROM email_sends es WHERE es.user_id = p.id) as email_count,
    (SELECT MAX(es.sent_at) FROM email_sends es WHERE es.user_id = p.id) as last_email_at,
    EXISTS (
      SELECT 1
      FROM user_entitlements ue
      WHERE ue.user_id = p.id
        AND (ue.expires_at IS NULL OR ue.expires_at > NOW())
        AND ue.source NOT IN ('manual', 'admin')
        AND ue.source_kind <> 'gym_grant'
    ) as is_paid_subscriber,
    (ap.competition_athlete_id IS NOT NULL) as competition_linked,
    ap.competition_athlete_label as competition_athlete_label,
    (au.email_confirmed_at IS NOT NULL) as email_confirmed,
    (
      ap.lifts IS NOT NULL AND ap.lifts != '{}'::jsonb
      AND EXISTS (SELECT 1 FROM jsonb_each_text(ap.lifts) WHERE value::numeric > 0)
    ) as has_lifts,
    COALESCE(mf.evaluated, false) as has_evaluation,
    EXISTS (
      SELECT 1 FROM programs pr WHERE pr.user_id = p.id AND pr.source = 'generated'
    ) as has_generated_program,
    mf.stage as pipeline_stage,
    mf.sub_group as stage_group,
    EXISTS (
      SELECT 1 FROM legacy_contacts lc WHERE lc.email = lower(p.email)
    ) as past_user
  FROM profiles p
  JOIN auth.users au ON au.id = p.id
  LEFT JOIN athlete_profiles ap ON ap.user_id = p.id
  LEFT JOIN member_facts() mf ON mf.user_id = p.id
  ORDER BY last_active DESC NULLS LAST;
END;
$func$;

REVOKE ALL ON FUNCTION admin_user_list_v2() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_user_list_v2() TO authenticated;

-- ── The Outreach list ───────────────────────────────────────────────────────
-- Reproduced from 20260928010000. Changed: the sub-group is the profile's own
-- step (needs_lifts and needs_conditioning are gone; needs_athletic is the
-- athletic section not yet saved), and "no evaluation" is the one rule, so a
-- member whose only evaluation failed is listed.

-- Dropped first: the function on the live database did not return the columns
-- the repo's latest definition (20260928010000) says it does, so replacing it
-- in place was refused ("cannot change return type of existing function").
DROP FUNCTION IF EXISTS public.admin_outreach_list();

CREATE FUNCTION public.admin_outreach_list()
RETURNS TABLE (
  user_id uuid,
  email text,
  full_name text,
  signup_date timestamptz,
  email_confirmed boolean,
  stage text,
  last_email_at timestamptz,
  handled boolean,
  handled_at timestamptz,
  past_user boolean,
  past_user_unsubscribed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM log_admin_access(
    '00000000-0000-0000-0000-000000000000'::uuid,
    'outreach_list',
    '{}'::jsonb
  );

  RETURN QUERY
  SELECT
    au.id,
    p.email,
    p.full_name,
    au.created_at,
    (au.email_confirmed_at IS NOT NULL),
    CASE mf.profile_step
      WHEN 'none' THEN 'no_activity'
      WHEN 'basics_missing' THEN 'started_basics'
      WHEN 'athletic_unsaved' THEN 'needs_athletic'
      ELSE 'eval_ready'
    END,
    (SELECT MAX(es.sent_at) FROM email_sends es
      WHERE es.user_id = au.id AND es.status <> 'failed'),
    EXISTS (
      SELECT 1 FROM email_sends es
      WHERE es.user_id = au.id
        AND es.status <> 'failed'
        AND (es.campaign_key = 'eval_outreach' OR es.template_key = 'eval_reminder')
    ),
    (SELECT MAX(es.sent_at) FROM email_sends es
      WHERE es.user_id = au.id
        AND es.status <> 'failed'
        AND (es.campaign_key = 'eval_outreach' OR es.template_key = 'eval_reminder')),
    EXISTS (
      SELECT 1 FROM legacy_contacts lc WHERE lc.email = lower(p.email)
    ),
    EXISTS (
      SELECT 1 FROM legacy_contacts lc
      WHERE lc.email = lower(p.email) AND lc.unsubscribed
    )
  FROM auth.users au
  JOIN profiles p ON p.id = au.id
  JOIN member_facts() mf ON mf.user_id = au.id
  WHERE p.email IS NOT NULL
    AND NOT p.email_opt_out
    AND p.stripe_customer_id IS NULL
    AND NOT mf.evaluated
    AND NOT EXISTS (SELECT 1 FROM user_entitlements ue WHERE ue.user_id = au.id)
    AND NOT EXISTS (
      SELECT 1 FROM checkout_attempts ca
      WHERE ca.user_id = au.id AND ca.status = 'completed'
    )
  -- unhandled first; within each group, newest signups first (warmer leads)
  ORDER BY 8 ASC, 4 DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_outreach_list() FROM public;
GRANT EXECUTE ON FUNCTION public.admin_outreach_list() TO authenticated;

-- ── Overview ────────────────────────────────────────────────────────────────
-- Members only, and "active" by the one rule. lifts_no_eval and
-- eval_no_program are counts of members (they were subtracted in the page).

CREATE OR REPLACE FUNCTION public.admin_overview_stats(tz text DEFAULT 'UTC')
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result json;
  today date := (NOW() AT TIME ZONE tz)::date;
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_current_user_admin()) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  WITH f AS MATERIALIZED (SELECT * FROM member_facts()),
  act AS MATERIALIZED (SELECT * FROM member_activity()),
  ent AS (
    SELECT ue.* FROM user_entitlements ue
    WHERE (ue.expires_at IS NULL OR ue.expires_at > NOW())
      AND ue.user_id IN (SELECT f.user_id FROM f)
  )
  SELECT json_build_object(
    'active_today', (SELECT COUNT(DISTINCT user_id) FROM act WHERE at >= today),
    'active_7d', (SELECT COUNT(DISTINCT user_id) FROM act WHERE at >= today - INTERVAL '7 days'),
    'active_30d', (SELECT COUNT(DISTINCT user_id) FROM act WHERE at >= today - INTERVAL '30 days'),
    'total_users', (SELECT COUNT(*) FROM f),
    'new_signups_7d', (SELECT COUNT(*) FROM f WHERE signup_at >= today - INTERVAL '7 days'),
    'new_signups_30d', (SELECT COUNT(*) FROM f WHERE signup_at >= today - INTERVAL '30 days'),
    'subscribers', (
      SELECT json_agg(row_to_json(s)) FROM (
        SELECT feature, COUNT(DISTINCT user_id) as count
        FROM ent
        WHERE source NOT IN ('manual', 'admin') AND source_kind <> 'gym_grant'
        GROUP BY feature
        ORDER BY count DESC
      ) s
    ),
    'entitled_users', (
      SELECT json_agg(row_to_json(s)) FROM (
        SELECT feature, COUNT(DISTINCT user_id) as count
        FROM ent
        GROUP BY feature
        ORDER BY count DESC
      ) s
    ),
    'users_with_entitlements', (SELECT COUNT(DISTINCT user_id) FROM ent),
    'profiles_with_lifts', (SELECT COUNT(*) FROM f WHERE has_lifts),
    'profiles_with_evaluation', (SELECT COUNT(*) FROM f WHERE evaluated),
    'profiles_with_program', (SELECT COUNT(*) FROM f WHERE has_generated_program),
    'lifts_no_eval', (SELECT COUNT(*) FROM f WHERE has_lifts AND NOT evaluated),
    'eval_no_program', (SELECT COUNT(*) FROM f WHERE evaluated AND NOT has_generated_program)
  ) INTO result;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_overview_stats(text) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_overview_stats(text) TO authenticated;

-- ── Engagement ──────────────────────────────────────────────────────────────
-- Reproduced from 20260506300000 (with the gate 20260827100000 added).
-- Changed: admin accounts are left out of every figure.

CREATE OR REPLACE FUNCTION public.admin_feature_usage(days_back int DEFAULT 30, tz text DEFAULT 'UTC')
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result json;
  today date := (NOW() AT TIME ZONE tz)::date;
  since timestamptz := today - (days_back || ' days')::interval;
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_current_user_admin()) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  WITH admins AS (SELECT p.id FROM profiles p WHERE p.role = 'admin'),
  cm AS (SELECT * FROM chat_messages WHERE created_at >= since AND user_id NOT IN (SELECT id FROM admins)),
  es AS (SELECT * FROM engine_workout_sessions WHERE created_at >= since AND user_id NOT IN (SELECT id FROM admins)),
  fe AS (SELECT * FROM food_entries WHERE created_at >= since AND user_id NOT IN (SELECT id FROM admins)),
  wl AS (SELECT * FROM workout_logs WHERE created_at >= since AND user_id NOT IN (SELECT id FROM admins))
  SELECT json_build_object(
    'chat_questions', (SELECT COUNT(*) FROM cm),
    'chat_users', (SELECT COUNT(DISTINCT user_id) FROM cm),
    'chat_by_day', (
      SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM (
        SELECT (created_at AT TIME ZONE tz)::date as day,
               COUNT(*) as questions,
               COUNT(DISTINCT user_id) as users
        FROM cm
        GROUP BY 1
      ) d
    ),
    'total_input_tokens', (SELECT COALESCE(SUM(input_tokens), 0) FROM cm),
    'total_output_tokens', (SELECT COALESCE(SUM(output_tokens), 0) FROM cm),
    'engine_sessions', (SELECT COUNT(*) FROM es),
    'engine_users', (SELECT COUNT(DISTINCT user_id) FROM es),
    'nutrition_entries', (SELECT COUNT(*) FROM fe),
    'nutrition_users', (SELECT COUNT(DISTINCT user_id) FROM fe),
    'nutrition_days_logged', (
      SELECT COUNT(DISTINCT (user_id, date)) FROM daily_nutrition
      WHERE date >= today - days_back AND user_id NOT IN (SELECT id FROM admins)
    ),
    'programs_generated', (
      SELECT COUNT(*) FROM programs
      WHERE source = 'generated' AND created_at >= since AND user_id NOT IN (SELECT id FROM admins)
    ),
    'evaluations_run', (
      SELECT COUNT(*) FROM profile_evaluations
      WHERE created_at >= since AND user_id NOT IN (SELECT id FROM admins)
    ),
    'workouts_logged', (SELECT COUNT(*) FROM wl),
    'workout_users', (SELECT COUNT(DISTINCT user_id) FROM wl)
  ) INTO result;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_feature_usage(int, text) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_feature_usage(int, text) TO authenticated;

-- ── Chat insights ───────────────────────────────────────────────────────────
-- Reproduced from 20260718100000. Changed: admin accounts' questions are
-- left out.

CREATE OR REPLACE FUNCTION public.admin_chat_insights(
  days_back int DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  cutoff timestamptz := CASE WHEN days_back IS NULL THEN NULL
                             ELSE now() - make_interval(days => LEAST(GREATEST(days_back, 1), 3650)) END;
  result jsonb;
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM log_admin_access(
    '00000000-0000-0000-0000-000000000000'::uuid,
    'chat_insights',
    jsonb_build_object('days_back', days_back)
  );

  WITH admins AS (SELECT p.id FROM profiles p WHERE p.role = 'admin'),
  scoped AS (
    SELECT i.*, m.question, m.created_at AS asked_at
    FROM chat_question_insights i
    JOIN chat_messages m ON m.id = i.message_id
    WHERE (cutoff IS NULL OR m.created_at >= cutoff)
      AND m.user_id NOT IN (SELECT id FROM admins)
  )
  SELECT jsonb_build_object(
    'total_classified', (SELECT count(*) FROM scoped),
    'unclassified', (
      SELECT count(*) FROM chat_messages m
      LEFT JOIN chat_question_insights i ON i.message_id = m.id
      WHERE i.message_id IS NULL AND m.question IS NOT NULL AND m.question <> ''
        AND (cutoff IS NULL OR m.created_at >= cutoff)
        AND m.user_id NOT IN (SELECT id FROM admins)
    ),
    'topics', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('topic', topic, 'n', n) ORDER BY n DESC)
      FROM (SELECT topic, count(*) AS n FROM scoped GROUP BY topic) t
    ), '[]'::jsonb),
    'intents', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('intent', intent, 'n', n) ORDER BY n DESC)
      FROM (SELECT intent, count(*) AS n FROM scoped GROUP BY intent) t
    ), '[]'::jsonb),
    'buying_intent_n', (SELECT count(*) FROM scoped WHERE buying_intent),
    'review_worthy_n', (SELECT count(*) FROM scoped WHERE review_worthy),
    'feature_requests', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'question', left(question, 160), 'asked_at', asked_at, 'user_id', user_id
      ) ORDER BY asked_at DESC)
      FROM (SELECT * FROM scoped WHERE intent = 'feature_request' ORDER BY asked_at DESC LIMIT 15) f
    ), '[]'::jsonb),
    'review_queue', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'question', left(question, 160), 'asked_at', asked_at, 'user_id', user_id
      ) ORDER BY asked_at DESC)
      FROM (SELECT * FROM scoped WHERE review_worthy ORDER BY asked_at DESC LIMIT 15) r
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

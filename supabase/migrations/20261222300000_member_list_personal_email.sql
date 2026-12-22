-- The member list says who you have written to yourself (2026-12-22).
--
-- The Members tab works a stage as a list to get through: who is still to
-- contact, who has been. email_count and last_email_at count every send, and
-- nearly everyone has had an automatic one (the welcome nudge, the evaluation
-- follow-up, checkout recovery), so they cannot tell the two apart.
--
--   personal_email_count     emails written in the admin composer
--   last_personal_email_at   (email_sends.template_key = 'custom'), not failed
--
-- Reproduced from 20261222200000 with only those two columns added. The
-- returned columns change, so the function is dropped first. The page works
-- before this runs: without the columns it does not split a stage into
-- "to go" and "emailed by you".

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
  past_user boolean,
  personal_email_count bigint,
  last_personal_email_at timestamptz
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
    ) as past_user,
    (SELECT COUNT(*) FROM email_sends es
      WHERE es.user_id = p.id AND es.template_key = 'custom' AND es.status <> 'failed') as personal_email_count,
    (SELECT MAX(es.sent_at) FROM email_sends es
      WHERE es.user_id = p.id AND es.template_key = 'custom' AND es.status <> 'failed') as last_personal_email_at
  FROM profiles p
  JOIN auth.users au ON au.id = p.id
  LEFT JOIN athlete_profiles ap ON ap.user_id = p.id
  LEFT JOIN member_facts() mf ON mf.user_id = p.id
  ORDER BY last_active DESC NULLS LAST;
END;
$func$;

REVOKE ALL ON FUNCTION admin_user_list_v2() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_user_list_v2() TO authenticated;

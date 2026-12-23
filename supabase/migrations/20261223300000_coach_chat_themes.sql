-- Coach chat: what members ask, by theme and by member (2026-12-23).
--
-- A read of every typed coach question (April to December 2026) produced a
-- finer set of themes than the six broad topics: what the member wants in that
-- message. This stores them beside the existing labels and gives the admin
-- page two reads over them.
--
--   chat_question_insights.theme          one of the codes below (NULL = not sorted yet)
--   chat_question_insights.mentions_pain  the member's own pain, injury or condition
--   chat_question_insights.disputes       the member says the coach or app got it wrong
--   chat_question_insights.not_english    the message is not in English
--
-- topic, intent, buying_intent and review_worthy are untouched: the weekly
-- digest and the member signals still read them.
--
-- Themes (the names shown to admins live in src/components/admin/chatThemes.ts;
-- the labelling instruction lives in functions/classify-chat-questions):
--   D1 pace and targets          D2 targets in my units     D3 what the workout means
--   D4 why this session          D5 warm-up
--   C1 swap: equipment           C2 swap: pain              C3 swap or add: preference
--   C4 doesn't fit me            C5 doesn't match my goal   C6 one-off workout
--   A1 review what I did         A2 how do I compare
--   B1 pain, injury, medical     B2 fatigue, recovery, food
--   L1 combining with other training                        L2 which program or track
--   P1 where is it, how do I     P2 something is wrong or locked
--   K1 what can you see          K2 you're wrong
--   G1 concepts and technique    G2 for my gym or athletes
--   O1 telling the coach about me  O2 thanks and small talk  O3 unclear
--
-- A "tap" is a preset button or a one- or two-word reply. It says little on
-- its own, so both reads leave taps out of themes and marks, and the question
-- list hides them unless asked.
--
-- New functions and new columns: nothing to drop. Safe to run twice.

ALTER TABLE public.chat_question_insights
  ADD COLUMN IF NOT EXISTS theme text,
  ADD COLUMN IF NOT EXISTS mentions_pain boolean,
  ADD COLUMN IF NOT EXISTS disputes boolean,
  ADD COLUMN IF NOT EXISTS not_english boolean;

ALTER TABLE public.chat_question_insights DROP CONSTRAINT IF EXISTS cqi_theme_check;
ALTER TABLE public.chat_question_insights ADD CONSTRAINT cqi_theme_check CHECK (
  theme IS NULL OR theme IN (
    'D1','D2','D3','D4','D5','C1','C2','C3','C4','C5','C6','A1','A2','B1','B2',
    'L1','L2','P1','P2','K1','K2','G1','G2','O1','O2','O3'
  )
);

CREATE INDEX IF NOT EXISTS idx_cqi_theme ON public.chat_question_insights(theme) WHERE theme IS NOT NULL;

-- A preset button or a one- or two-word reply.
CREATE OR REPLACE FUNCTION public.coach_chat_is_tap(q text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(regexp_replace(btrim(COALESCE(q, '')), '\s+', ' ', 'g')) IN (
           'how should i pace this?', 'can you please suggest a warmup for today?'
         )
      OR COALESCE(array_length(regexp_split_to_array(btrim(COALESCE(q, '')), '\s+'), 1), 0) <= 2;
$$;

-- One row per member who has asked the coach anything. Admin accounts are
-- left out. Stage is the member's stage now (member_facts()).
CREATE OR REPLACE FUNCTION public.admin_coach_chat_members()
RETURNS TABLE (
  user_id uuid,
  user_name text,
  user_email text,
  stage text,
  stage_group text,
  questions_7d int,
  questions_30d int,
  questions_total int,
  last_asked_at timestamptz,
  disputes int,
  pain int,
  top_themes jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM log_admin_access('00000000-0000-0000-0000-000000000000'::uuid, 'coach_chat_members', '{}'::jsonb);

  RETURN QUERY
  WITH msgs AS (
    SELECT m.id, m.user_id, m.created_at, coach_chat_is_tap(m.question) AS tap,
           i.theme, i.mentions_pain, i.disputes
    FROM chat_messages m
    LEFT JOIN chat_question_insights i ON i.message_id = m.id
    WHERE m.question IS NOT NULL AND m.question <> ''
      AND m.user_id NOT IN (SELECT a.id FROM profiles a WHERE a.role = 'admin')
  ),
  per AS (
    SELECT s.user_id,
      count(*) FILTER (WHERE s.created_at >= now() - interval '7 days')::int AS q7,
      count(*) FILTER (WHERE s.created_at >= now() - interval '30 days')::int AS q30,
      count(*)::int AS q_all,
      max(s.created_at) AS last_at,
      count(*) FILTER (WHERE NOT s.tap AND s.disputes)::int AS n_disputes,
      count(*) FILTER (WHERE NOT s.tap AND s.mentions_pain)::int AS n_pain
    FROM msgs s
    GROUP BY s.user_id
  ),
  themes AS (
    SELECT t.user_id, jsonb_agg(jsonb_build_object('theme', t.theme, 'n', t.n) ORDER BY t.n DESC, t.theme) AS top
    FROM (
      SELECT c.user_id, c.theme, c.n, row_number() OVER (PARTITION BY c.user_id ORDER BY c.n DESC, c.theme) AS rn
      FROM (
        SELECT s.user_id, s.theme, count(*)::int AS n
        FROM msgs s
        WHERE NOT s.tap AND s.theme IS NOT NULL
        GROUP BY s.user_id, s.theme
      ) c
    ) t
    WHERE t.rn <= 3
    GROUP BY t.user_id
  )
  SELECT per.user_id, pr.full_name, pr.email, mf.stage, mf.sub_group,
         per.q7, per.q30, per.q_all, per.last_at, per.n_disputes, per.n_pain,
         COALESCE(themes.top, '[]'::jsonb)
  FROM per
  LEFT JOIN profiles pr ON pr.id = per.user_id
  LEFT JOIN member_facts() mf ON mf.user_id = per.user_id
  LEFT JOIN themes ON themes.user_id = per.user_id
  ORDER BY per.q7 DESC, per.q30 DESC, per.last_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_coach_chat_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_coach_chat_members() TO authenticated;

-- Questions newest first, each with the coach's answer, filtered by theme,
-- member, stage, a mark ('dispute' or 'pain') and a search over the question.
-- Taps are left out unless p_taps is true.
CREATE OR REPLACE FUNCTION public.admin_coach_chat_questions(
  p_limit int DEFAULT 50,
  p_before timestamptz DEFAULT NULL,
  p_theme text DEFAULT NULL,
  p_user uuid DEFAULT NULL,
  p_stage text DEFAULT NULL,
  p_mark text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_taps boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  lim int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  needle text := NULLIF(btrim(COALESCE(p_search, '')), '');
  result jsonb;
BEGIN
  IF NOT is_current_user_admin() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM log_admin_access(
    COALESCE(p_user, '00000000-0000-0000-0000-000000000000'::uuid),
    'coach_chat_questions',
    jsonb_build_object('theme', p_theme, 'user', p_user, 'stage', p_stage, 'mark', p_mark, 'search', needle IS NOT NULL, 'before', p_before)
  );

  WITH matched AS MATERIALIZED (
    SELECT m.id, m.user_id, m.created_at, m.question, m.answer, m.context_type,
           coach_chat_is_tap(m.question) AS tap,
           i.theme, i.mentions_pain, i.disputes, i.not_english,
           mf.stage, mf.sub_group
    FROM chat_messages m
    LEFT JOIN chat_question_insights i ON i.message_id = m.id
    LEFT JOIN member_facts() mf ON mf.user_id = m.user_id
    WHERE m.question IS NOT NULL AND m.question <> ''
      AND m.user_id NOT IN (SELECT a.id FROM profiles a WHERE a.role = 'admin')
      AND (p_user IS NULL OR m.user_id = p_user)
      AND (p_stage IS NULL OR mf.stage = p_stage)
      AND (COALESCE(p_taps, false) OR NOT coach_chat_is_tap(m.question))
      AND (p_theme IS NULL OR (i.theme = p_theme AND NOT coach_chat_is_tap(m.question)))
      AND (p_mark IS NULL
           OR (p_mark = 'dispute' AND i.disputes AND NOT coach_chat_is_tap(m.question))
           OR (p_mark = 'pain' AND i.mentions_pain AND NOT coach_chat_is_tap(m.question)))
      AND (needle IS NULL OR m.question ILIKE '%' || needle || '%')
  ),
  page AS (
    SELECT x.*, pr.full_name AS user_name, pr.email AS user_email
    FROM matched x
    LEFT JOIN profiles pr ON pr.id = x.user_id
    WHERE p_before IS NULL OR x.created_at < p_before
    ORDER BY x.created_at DESC
    LIMIT lim + 1
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM matched),
    'members', (SELECT count(DISTINCT user_id) FROM matched),
    'has_more', (SELECT count(*) FROM page) > lim,
    'questions', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', q.id, 'user_id', q.user_id, 'user_name', q.user_name, 'user_email', q.user_email,
        'stage', q.stage, 'stage_group', q.sub_group,
        'asked_at', q.created_at, 'question', q.question, 'answer', q.answer,
        'screen', q.context_type, 'tap', q.tap,
        'theme', CASE WHEN q.tap THEN NULL ELSE q.theme END,
        'dispute', COALESCE(q.disputes, false) AND NOT q.tap,
        'pain', COALESCE(q.mentions_pain, false) AND NOT q.tap,
        'not_english', COALESCE(q.not_english, false)
      ) ORDER BY q.created_at DESC)
      FROM (SELECT * FROM page ORDER BY created_at DESC LIMIT lim) q
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_coach_chat_questions(int, timestamptz, text, uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_coach_chat_questions(int, timestamptz, text, uuid, text, text, text, boolean) TO authenticated;

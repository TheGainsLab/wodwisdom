-- Lasting requests the coach did not keep (owner, 2026-12-24).
--
-- A member who tells the coach "from now on..." expects it to hold. The
-- nightly labelling job now marks those messages
-- (chat_question_insights.lasting_request). This lets an admin list the ones
-- with NO saved request beside them, to see whether the coach is dropping any.
--
-- "Kept" is worked out when the list is read, not stored: something was saved
-- for that member from 5 minutes before the message was saved (the coach saves
-- during its answer, and the message row is written when the answer ends) to
-- 60 minutes after it (a card the member taps later). Any of:
--   a saved request for the coach or the writer      (coach_notes)
--   a profile change the member applied              (profile_update_proposals)
--   a change to the kinds of block hidden from now on (member_hidden_block_types)
--
-- It is a list to read, not a verdict. A request the coach had ALREADY saved
-- is not saved twice, so a repeat of it shows here as not kept.
--
-- Only messages labelled from 24 December 2026 carry the mark; older ones are
-- marked as the nightly job reaches them. Nothing a member sees changes.
--
-- Run before deploying classify-chat-questions. Safe to run twice.

ALTER TABLE public.chat_question_insights
  ADD COLUMN IF NOT EXISTS lasting_request boolean;

CREATE OR REPLACE FUNCTION public.coach_chat_request_kept(p_user uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
           SELECT 1 FROM coach_notes n
           WHERE n.user_id = p_user
             AND n.created_at BETWEEN p_at - interval '5 minutes' AND p_at + interval '60 minutes')
      OR EXISTS (
           SELECT 1 FROM profile_update_proposals u
           WHERE u.user_id = p_user AND u.outcome = 'applied'
             AND u.created_at BETWEEN p_at - interval '5 minutes' AND p_at + interval '60 minutes')
      OR EXISTS (
           SELECT 1 FROM member_hidden_block_types h
           WHERE h.user_id = p_user
             AND h.updated_at BETWEEN p_at - interval '5 minutes' AND p_at + interval '60 minutes');
$$;

REVOKE ALL ON FUNCTION public.coach_chat_request_kept(uuid, timestamptz) FROM PUBLIC;
-- Only the admin read below calls it: no member or signed-out caller can.
REVOKE ALL ON FUNCTION public.coach_chat_request_kept(uuid, timestamptz) FROM anon, authenticated;

-- Questions newest first, each with the coach's answer, filtered by theme,
-- member, stage, a mark ('dispute', 'pain' or 'not_kept') and a search over
-- the question.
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
           COALESCE(i.lasting_request, false) AS lasting,
           coach_chat_request_kept(m.user_id, m.created_at) AS kept,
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
           OR (p_mark = 'pain' AND i.mentions_pain AND NOT coach_chat_is_tap(m.question))
           OR (p_mark = 'not_kept' AND i.lasting_request AND NOT coach_chat_is_tap(m.question)
               AND NOT coach_chat_request_kept(m.user_id, m.created_at)))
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
        'not_english', COALESCE(q.not_english, false),
        'lasting', q.lasting AND NOT q.tap,
        'kept', q.kept
      ) ORDER BY q.created_at DESC)
      FROM (SELECT * FROM page ORDER BY created_at DESC LIMIT lim) q
    ), '[]'::jsonb)
  ) INTO result;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_coach_chat_questions(int, timestamptz, text, uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_coach_chat_questions(int, timestamptz, text, uuid, text, text, text, boolean) TO authenticated;

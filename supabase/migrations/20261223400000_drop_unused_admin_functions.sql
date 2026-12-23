-- Clean-up after the admin page was reorganised (2026-12-23): three admin
-- functions that no screen and no server function calls any more.
--
--   admin_outreach_list()             the Outreach page; its facts are on the
--                                     Members tab (admin_user_list_v2)
--   admin_report_subscriber_health()  the Subscriber health table on Reports;
--                                     same
--   admin_chat_insights(int)          the topic bars, count tiles and lists on
--                                     Engagement; replaced by the Coach chat
--                                     tab (admin_coach_chat_members,
--                                     admin_coach_chat_questions)
--
-- Nothing else is touched: the chat labels those functions read
-- (chat_question_insights) stay, and the weekly digest and member signals
-- still use them. Safe to run twice.

DROP FUNCTION IF EXISTS public.admin_outreach_list();
DROP FUNCTION IF EXISTS public.admin_report_subscriber_health();
DROP FUNCTION IF EXISTS public.admin_chat_insights(int);

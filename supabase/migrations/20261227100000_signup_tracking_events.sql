-- Signup path tracking (2026-12-27). Four moments the app did not record, so
-- the size of each stall between sign-up and a first purchase could not be
-- measured (src/lib/appEvents.ts is the census):
--   welcome_choice     which door a new account takes on the welcome screen
--   eval_run_tapped    the evaluation is started once it is offered
--   eval_blank_answer  what the member answers when numbers are still blank
--   offer_seen         the offer under an evaluation comes into view
--
-- app_events.event is free text with no check constraint, so the events are
-- stored before and after this runs: it only brings the table's comment up to
-- date. Nothing else changes.

COMMENT ON TABLE app_events IS
  'In-app event log, fixed vocabulary (src/lib/appEvents.ts is the census): page_view, workout_viewed, timer_started, log_started, engine_calibration_trial_started, nutrition_method, eval_viewed, paywall_hit, upgrade_tapped, welcome_choice, eval_run_tapped, eval_blank_answer, offer_seen, install_prompt, billing_portal_opened, client_error, profile_started, profile_save, share_used; chat_topic_blocked is written by the chat function. Insert-own from clients; reporting reads via SECURITY DEFINER.';

-- Stage 7e: the database lock (owner agreed 2026-12-18).
--
-- The app's pages no longer write a member's rows; the server does. These 65
-- rules let a signed-in browser write 27 member tables directly, past every
-- server check. They are removed. Reading is not changed.
--
-- Kept on purpose: the three event logs (add-only), signature_fit_log,
-- the nutrition tables, the gym tables and the admin-only knowledge rules.
--
-- The rules as they were, read from the live database on 2026-12-18, are in
-- supabase/lock/browser-write-rules-removed.json. To put them back, run
-- supabase/lock/undo_browser_write_lock.sql.

BEGIN;

DROP POLICY IF EXISTS "Users insert own ai_edit_log" ON public.ai_edit_log;
DROP POLICY IF EXISTS "Users update own ai_edit_log" ON public.ai_edit_log;
DROP POLICY IF EXISTS "aa_delete_own" ON public.athlete_activities;
DROP POLICY IF EXISTS "aa_insert_own" ON public.athlete_activities;
DROP POLICY IF EXISTS "aa_update_own" ON public.athlete_activities;
DROP POLICY IF EXISTS "ab_insert_own" ON public.athlete_benchmarks;
DROP POLICY IF EXISTS "ab_update_own" ON public.athlete_benchmarks;
DROP POLICY IF EXISTS "insert own" ON public.athlete_profiles;
DROP POLICY IF EXISTS "update own" ON public.athlete_profiles;
DROP POLICY IF EXISTS "Users can manage own bookmarks" ON public.bookmarks;
DROP POLICY IF EXISTS "chat_message_ratings_delete_own" ON public.chat_message_ratings;
DROP POLICY IF EXISTS "chat_message_ratings_insert_own" ON public.chat_message_ratings;
DROP POLICY IF EXISTS "chat_message_ratings_update_own" ON public.chat_message_ratings;
DROP POLICY IF EXISTS "Users can insert own messages" ON public.chat_messages;
DROP POLICY IF EXISTS "own notes delete" ON public.coach_notes;
DROP POLICY IF EXISTS "own notes insert" ON public.coach_notes;
DROP POLICY IF EXISTS "own notes update" ON public.coach_notes;
DROP POLICY IF EXISTS "delete own" ON public.competition_workout_results;
DROP POLICY IF EXISTS "update own" ON public.competition_workout_results;
DROP POLICY IF EXISTS "Users can delete own time trials" ON public.engine_time_trials;
DROP POLICY IF EXISTS "Users can insert own time trials" ON public.engine_time_trials;
DROP POLICY IF EXISTS "Users can update own time trials" ON public.engine_time_trials;
DROP POLICY IF EXISTS "Users delete own engine overrides" ON public.engine_user_day_overrides;
DROP POLICY IF EXISTS "Users insert own engine overrides" ON public.engine_user_day_overrides;
DROP POLICY IF EXISTS "Users update own engine overrides" ON public.engine_user_day_overrides;
DROP POLICY IF EXISTS "Users can delete own preferences" ON public.engine_user_modality_preferences;
DROP POLICY IF EXISTS "Users can insert own preferences" ON public.engine_user_modality_preferences;
DROP POLICY IF EXISTS "Users can update own preferences" ON public.engine_user_modality_preferences;
DROP POLICY IF EXISTS "Users can delete own metrics" ON public.engine_user_performance_metrics;
DROP POLICY IF EXISTS "Users can insert own metrics" ON public.engine_user_performance_metrics;
DROP POLICY IF EXISTS "Users can update own metrics" ON public.engine_user_performance_metrics;
DROP POLICY IF EXISTS "Users can delete own sessions" ON public.engine_workout_sessions;
DROP POLICY IF EXISTS "Users can insert own sessions" ON public.engine_workout_sessions;
DROP POLICY IF EXISTS "Users can update own sessions" ON public.engine_workout_sessions;
DROP POLICY IF EXISTS "insert own" ON public.profile_evaluations;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can delete v2 blocks for own programs" ON public.program_blocks_v2;
DROP POLICY IF EXISTS "Users can insert v2 blocks for own programs" ON public.program_blocks_v2;
DROP POLICY IF EXISTS "Users can update v2 blocks for own programs" ON public.program_blocks_v2;
DROP POLICY IF EXISTS "Users can delete v2 movements for own programs" ON public.program_movements_v2;
DROP POLICY IF EXISTS "Users can insert v2 movements for own programs" ON public.program_movements_v2;
DROP POLICY IF EXISTS "Users can update v2 movements for own programs" ON public.program_movements_v2;
DROP POLICY IF EXISTS "Users can delete blocks for own programs" ON public.program_workout_blocks;
DROP POLICY IF EXISTS "Users can insert blocks for own programs" ON public.program_workout_blocks;
DROP POLICY IF EXISTS "Users can update blocks for own programs" ON public.program_workout_blocks;
DROP POLICY IF EXISTS "Admins can delete program workouts" ON public.program_workouts;
DROP POLICY IF EXISTS "Users can insert program workouts for own programs" ON public.program_workouts;
DROP POLICY IF EXISTS "Users can update program workouts for own programs" ON public.program_workouts;
DROP POLICY IF EXISTS "Admins can delete programs" ON public.programs;
DROP POLICY IF EXISTS "Users can insert own programs" ON public.programs;
DROP POLICY IF EXISTS "Users can update own programs" ON public.programs;
DROP POLICY IF EXISTS "insert own" ON public.training_evaluations;
DROP POLICY IF EXISTS "Users delete own training_schedule" ON public.training_schedule;
DROP POLICY IF EXISTS "Users insert own training_schedule" ON public.training_schedule;
DROP POLICY IF EXISTS "Users update own training_schedule" ON public.training_schedule;
DROP POLICY IF EXISTS "Users can delete own workout log blocks" ON public.workout_log_blocks;
DROP POLICY IF EXISTS "Users can insert own workout log blocks" ON public.workout_log_blocks;
DROP POLICY IF EXISTS "Users can update own workout log blocks" ON public.workout_log_blocks;
DROP POLICY IF EXISTS "Users can delete own workout log entries" ON public.workout_log_entries;
DROP POLICY IF EXISTS "Users can insert own workout log entries" ON public.workout_log_entries;
DROP POLICY IF EXISTS "Users can update own workout log entries" ON public.workout_log_entries;
DROP POLICY IF EXISTS "Users can delete own workout logs" ON public.workout_logs;
DROP POLICY IF EXISTS "Users can insert own workout logs" ON public.workout_logs;
DROP POLICY IF EXISTS "Users can update own workout logs" ON public.workout_logs;
DROP POLICY IF EXISTS "Users can insert own" ON public.workout_reviews;

-- The bookmarks rule covered reading as well as writing. Members still read
-- their own bookmarks.
DROP POLICY IF EXISTS "Users can read own bookmarks" ON public.bookmarks;
CREATE POLICY "Users can read own bookmarks" ON public.bookmarks FOR SELECT TO public USING ((auth.uid() = user_id));

COMMIT;

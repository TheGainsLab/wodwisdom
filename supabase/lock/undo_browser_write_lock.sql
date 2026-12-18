-- Undo of 20261218200000_browser_write_lock.sql: puts back the 65 rules
-- exactly as they were read from the live database on 2026-12-18.
-- Run in the SQL editor only if the lock refuses something it should not.

BEGIN;

DROP POLICY IF EXISTS "Users can read own bookmarks" ON public.bookmarks;
DROP POLICY IF EXISTS "Users insert own ai_edit_log" ON public.ai_edit_log;
CREATE POLICY "Users insert own ai_edit_log" ON public.ai_edit_log FOR INSERT TO public
  WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users update own ai_edit_log" ON public.ai_edit_log;
CREATE POLICY "Users update own ai_edit_log" ON public.ai_edit_log FOR UPDATE TO public
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "aa_delete_own" ON public.athlete_activities;
CREATE POLICY "aa_delete_own" ON public.athlete_activities FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "aa_insert_own" ON public.athlete_activities;
CREATE POLICY "aa_insert_own" ON public.athlete_activities FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "aa_update_own" ON public.athlete_activities;
CREATE POLICY "aa_update_own" ON public.athlete_activities FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "ab_insert_own" ON public.athlete_benchmarks;
CREATE POLICY "ab_insert_own" ON public.athlete_benchmarks FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "ab_update_own" ON public.athlete_benchmarks;
CREATE POLICY "ab_update_own" ON public.athlete_benchmarks FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "insert own" ON public.athlete_profiles;
CREATE POLICY "insert own" ON public.athlete_profiles FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "update own" ON public.athlete_profiles;
CREATE POLICY "update own" ON public.athlete_profiles FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can manage own bookmarks" ON public.bookmarks;
CREATE POLICY "Users can manage own bookmarks" ON public.bookmarks FOR ALL TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "chat_message_ratings_delete_own" ON public.chat_message_ratings;
CREATE POLICY "chat_message_ratings_delete_own" ON public.chat_message_ratings FOR DELETE TO public
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "chat_message_ratings_insert_own" ON public.chat_message_ratings;
CREATE POLICY "chat_message_ratings_insert_own" ON public.chat_message_ratings FOR INSERT TO public
  WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "chat_message_ratings_update_own" ON public.chat_message_ratings;
CREATE POLICY "chat_message_ratings_update_own" ON public.chat_message_ratings FOR UPDATE TO public
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users can insert own messages" ON public.chat_messages;
CREATE POLICY "Users can insert own messages" ON public.chat_messages FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "own notes delete" ON public.coach_notes;
CREATE POLICY "own notes delete" ON public.coach_notes FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "own notes insert" ON public.coach_notes;
CREATE POLICY "own notes insert" ON public.coach_notes FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "own notes update" ON public.coach_notes;
CREATE POLICY "own notes update" ON public.coach_notes FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "delete own" ON public.competition_workout_results;
CREATE POLICY "delete own" ON public.competition_workout_results FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "update own" ON public.competition_workout_results;
CREATE POLICY "update own" ON public.competition_workout_results FOR UPDATE TO public
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own time trials" ON public.engine_time_trials;
CREATE POLICY "Users can delete own time trials" ON public.engine_time_trials FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own time trials" ON public.engine_time_trials;
CREATE POLICY "Users can insert own time trials" ON public.engine_time_trials FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own time trials" ON public.engine_time_trials;
CREATE POLICY "Users can update own time trials" ON public.engine_time_trials FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users delete own engine overrides" ON public.engine_user_day_overrides;
CREATE POLICY "Users delete own engine overrides" ON public.engine_user_day_overrides FOR DELETE TO public
  USING ((user_id = auth.uid()) AND (archived_at IS NULL));
DROP POLICY IF EXISTS "Users insert own engine overrides" ON public.engine_user_day_overrides;
CREATE POLICY "Users insert own engine overrides" ON public.engine_user_day_overrides FOR INSERT TO public
  WITH CHECK ((user_id = auth.uid()) AND (archived_at IS NULL));
DROP POLICY IF EXISTS "Users update own engine overrides" ON public.engine_user_day_overrides;
CREATE POLICY "Users update own engine overrides" ON public.engine_user_day_overrides FOR UPDATE TO public
  USING ((user_id = auth.uid()) AND (archived_at IS NULL))
  WITH CHECK ((user_id = auth.uid()) AND (archived_at IS NULL));
DROP POLICY IF EXISTS "Users can delete own preferences" ON public.engine_user_modality_preferences;
CREATE POLICY "Users can delete own preferences" ON public.engine_user_modality_preferences FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own preferences" ON public.engine_user_modality_preferences;
CREATE POLICY "Users can insert own preferences" ON public.engine_user_modality_preferences FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own preferences" ON public.engine_user_modality_preferences;
CREATE POLICY "Users can update own preferences" ON public.engine_user_modality_preferences FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own metrics" ON public.engine_user_performance_metrics;
CREATE POLICY "Users can delete own metrics" ON public.engine_user_performance_metrics FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own metrics" ON public.engine_user_performance_metrics;
CREATE POLICY "Users can insert own metrics" ON public.engine_user_performance_metrics FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own metrics" ON public.engine_user_performance_metrics;
CREATE POLICY "Users can update own metrics" ON public.engine_user_performance_metrics FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own sessions" ON public.engine_workout_sessions;
CREATE POLICY "Users can delete own sessions" ON public.engine_workout_sessions FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own sessions" ON public.engine_workout_sessions;
CREATE POLICY "Users can insert own sessions" ON public.engine_workout_sessions FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own sessions" ON public.engine_workout_sessions;
CREATE POLICY "Users can update own sessions" ON public.engine_workout_sessions FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "insert own" ON public.profile_evaluations;
CREATE POLICY "insert own" ON public.profile_evaluations FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles FOR UPDATE TO public
  USING (auth.uid() = id);
DROP POLICY IF EXISTS "Users can delete v2 blocks for own programs" ON public.program_blocks_v2;
CREATE POLICY "Users can delete v2 blocks for own programs" ON public.program_blocks_v2 FOR DELETE TO public
  USING (EXISTS ( SELECT 1
   FROM (program_workouts pw
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((pw.id = program_blocks_v2.program_workout_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can insert v2 blocks for own programs" ON public.program_blocks_v2;
CREATE POLICY "Users can insert v2 blocks for own programs" ON public.program_blocks_v2 FOR INSERT TO public
  WITH CHECK (EXISTS ( SELECT 1
   FROM (program_workouts pw
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((pw.id = program_blocks_v2.program_workout_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can update v2 blocks for own programs" ON public.program_blocks_v2;
CREATE POLICY "Users can update v2 blocks for own programs" ON public.program_blocks_v2 FOR UPDATE TO public
  USING (EXISTS ( SELECT 1
   FROM (program_workouts pw
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((pw.id = program_blocks_v2.program_workout_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can delete v2 movements for own programs" ON public.program_movements_v2;
CREATE POLICY "Users can delete v2 movements for own programs" ON public.program_movements_v2 FOR DELETE TO public
  USING (EXISTS ( SELECT 1
   FROM ((program_blocks_v2 b
     JOIN program_workouts pw ON ((pw.id = b.program_workout_id)))
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((b.id = program_movements_v2.block_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can insert v2 movements for own programs" ON public.program_movements_v2;
CREATE POLICY "Users can insert v2 movements for own programs" ON public.program_movements_v2 FOR INSERT TO public
  WITH CHECK (EXISTS ( SELECT 1
   FROM ((program_blocks_v2 b
     JOIN program_workouts pw ON ((pw.id = b.program_workout_id)))
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((b.id = program_movements_v2.block_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can update v2 movements for own programs" ON public.program_movements_v2;
CREATE POLICY "Users can update v2 movements for own programs" ON public.program_movements_v2 FOR UPDATE TO public
  USING (EXISTS ( SELECT 1
   FROM ((program_blocks_v2 b
     JOIN program_workouts pw ON ((pw.id = b.program_workout_id)))
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((b.id = program_movements_v2.block_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can delete blocks for own programs" ON public.program_workout_blocks;
CREATE POLICY "Users can delete blocks for own programs" ON public.program_workout_blocks FOR DELETE TO public
  USING (EXISTS ( SELECT 1
   FROM (program_workouts pw
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((pw.id = program_workout_blocks.program_workout_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can insert blocks for own programs" ON public.program_workout_blocks;
CREATE POLICY "Users can insert blocks for own programs" ON public.program_workout_blocks FOR INSERT TO public
  WITH CHECK (EXISTS ( SELECT 1
   FROM (program_workouts pw
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((pw.id = program_workout_blocks.program_workout_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can update blocks for own programs" ON public.program_workout_blocks;
CREATE POLICY "Users can update blocks for own programs" ON public.program_workout_blocks FOR UPDATE TO public
  USING (EXISTS ( SELECT 1
   FROM (program_workouts pw
     JOIN programs p ON ((p.id = pw.program_id)))
  WHERE ((pw.id = program_workout_blocks.program_workout_id) AND (p.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Admins can delete program workouts" ON public.program_workouts;
CREATE POLICY "Admins can delete program workouts" ON public.program_workouts FOR DELETE TO public
  USING (is_current_user_admin());
DROP POLICY IF EXISTS "Users can insert program workouts for own programs" ON public.program_workouts;
CREATE POLICY "Users can insert program workouts for own programs" ON public.program_workouts FOR INSERT TO public
  WITH CHECK (EXISTS ( SELECT 1
   FROM programs
  WHERE ((programs.id = program_workouts.program_id) AND (programs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can update program workouts for own programs" ON public.program_workouts;
CREATE POLICY "Users can update program workouts for own programs" ON public.program_workouts FOR UPDATE TO public
  USING (EXISTS ( SELECT 1
   FROM programs
  WHERE ((programs.id = program_workouts.program_id) AND (programs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Admins can delete programs" ON public.programs;
CREATE POLICY "Admins can delete programs" ON public.programs FOR DELETE TO public
  USING (is_current_user_admin());
DROP POLICY IF EXISTS "Users can insert own programs" ON public.programs;
CREATE POLICY "Users can insert own programs" ON public.programs FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own programs" ON public.programs;
CREATE POLICY "Users can update own programs" ON public.programs FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "insert own" ON public.training_evaluations;
CREATE POLICY "insert own" ON public.training_evaluations FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users delete own training_schedule" ON public.training_schedule;
CREATE POLICY "Users delete own training_schedule" ON public.training_schedule FOR DELETE TO public
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users insert own training_schedule" ON public.training_schedule;
CREATE POLICY "Users insert own training_schedule" ON public.training_schedule FOR INSERT TO public
  WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS "Users update own training_schedule" ON public.training_schedule;
CREATE POLICY "Users update own training_schedule" ON public.training_schedule FOR UPDATE TO public
  USING (user_id = auth.uid());
DROP POLICY IF EXISTS "Users can delete own workout log blocks" ON public.workout_log_blocks;
CREATE POLICY "Users can delete own workout log blocks" ON public.workout_log_blocks FOR DELETE TO public
  USING (EXISTS ( SELECT 1
   FROM workout_logs
  WHERE ((workout_logs.id = workout_log_blocks.log_id) AND (workout_logs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can insert own workout log blocks" ON public.workout_log_blocks;
CREATE POLICY "Users can insert own workout log blocks" ON public.workout_log_blocks FOR INSERT TO public
  WITH CHECK (EXISTS ( SELECT 1
   FROM workout_logs
  WHERE ((workout_logs.id = workout_log_blocks.log_id) AND (workout_logs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can update own workout log blocks" ON public.workout_log_blocks;
CREATE POLICY "Users can update own workout log blocks" ON public.workout_log_blocks FOR UPDATE TO public
  USING (EXISTS ( SELECT 1
   FROM workout_logs
  WHERE ((workout_logs.id = workout_log_blocks.log_id) AND (workout_logs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can delete own workout log entries" ON public.workout_log_entries;
CREATE POLICY "Users can delete own workout log entries" ON public.workout_log_entries FOR DELETE TO public
  USING (EXISTS ( SELECT 1
   FROM workout_logs
  WHERE ((workout_logs.id = workout_log_entries.log_id) AND (workout_logs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can insert own workout log entries" ON public.workout_log_entries;
CREATE POLICY "Users can insert own workout log entries" ON public.workout_log_entries FOR INSERT TO public
  WITH CHECK (EXISTS ( SELECT 1
   FROM workout_logs
  WHERE ((workout_logs.id = workout_log_entries.log_id) AND (workout_logs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can update own workout log entries" ON public.workout_log_entries;
CREATE POLICY "Users can update own workout log entries" ON public.workout_log_entries FOR UPDATE TO public
  USING (EXISTS ( SELECT 1
   FROM workout_logs
  WHERE ((workout_logs.id = workout_log_entries.log_id) AND (workout_logs.user_id = auth.uid()))));
DROP POLICY IF EXISTS "Users can delete own workout logs" ON public.workout_logs;
CREATE POLICY "Users can delete own workout logs" ON public.workout_logs FOR DELETE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own workout logs" ON public.workout_logs;
CREATE POLICY "Users can insert own workout logs" ON public.workout_logs FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own workout logs" ON public.workout_logs;
CREATE POLICY "Users can update own workout logs" ON public.workout_logs FOR UPDATE TO public
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own" ON public.workout_reviews;
CREATE POLICY "Users can insert own" ON public.workout_reviews FOR INSERT TO public
  WITH CHECK (auth.uid() = user_id);

COMMIT;

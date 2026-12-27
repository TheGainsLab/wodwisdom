import { APP_VERSION } from './appVersion';
import { supabase } from './supabase';

/**
 * appEvents — stage D capture: track(event, props), fire-and-forget.
 *
 * THE VOCABULARY IS FIXED. Each event answers a standing question; adding
 * one means naming the question it answers (and updating the migration
 * comment). Never put free text, full URLs, or identifiers beyond route
 * patterns into props.
 *
 *   page_view             { path }        feature touch + session depth
 *   workout_viewed        { kind }        the train-without-log numerator.
 *                                         kind: engine | program (a day
 *                                         that can be logged, once per open)
 *   timer_started         { kind }        did the workout happen in-app
 *   log_started           { kind, via?, block? }
 *                                         friction: started vs submitted is
 *                                         derivable by joining real logs.
 *                                         engine: via = timer_done |
 *                                         timer_skipped | no_timer, so every
 *                                         way into the results form is
 *                                         counted. program: block = the
 *                                         block type whose Log was opened
 *   engine_calibration_trial_started { kind }
 *                                         is the calibration trial taken up
 *   nutrition_method      { method }      photo/barcode/search earn-keep
 *   eval_viewed           {}              does the eval have a shelf life
 *   paywall_hit           { feature, at? } which locked doors get knocked on.
 *                                         feature: engine | nutrition |
 *                                         programming (at: step3, the locked
 *                                         profile step, when it is opened)
 *   upgrade_tapped        { plan, from }  which pitch sends people to
 *                                         checkout. from: step3 | evaluation
 *   welcome_choice        { choice }      which door a new account takes on
 *                                         the welcome screen. choice:
 *                                         evaluation | engine | programming |
 *                                         all_access
 *   eval_run_tapped       { blank }       is the evaluation started once it
 *                                         is offered. blank: how many numbers
 *                                         were still blank at the tap
 *   eval_blank_answer     { answer }      what the blank-numbers question
 *                                         costs. answer: add | run
 *   offer_seen            { from }        does the offer under an evaluation
 *                                         come into view. from: evaluation
 *   install_prompt        { outcome }     shown/accepted/dismissed
 *   billing_portal_opened {}              pre-churn intent, days early
 *   client_error          { path, msg }   silent breakage made visible
 *   profile_started       { step_done }   the eval funnel's missing middle:
 *                                         the FIRST EDIT of a visit to the
 *                                         profile (it was the page opening
 *                                         until 2026-12-21, which only
 *                                         repeated page_view). step_done =
 *                                         the saved profile's highest
 *                                         finished step, 0-3
 *   profile_save          { ok, step_done?, review?, why?, field? }
 *                                         does a save go through, and what
 *                                         stops it. why: refused | network;
 *                                         field: the one the server named
 *   share_used            { kind }        word-of-mouth machinery usage
 *
 * Written by the server, not from here: chat_topic_blocked (chat function).
 *
 * Fire-and-forget: failures are swallowed, offline events drop (v1 —
 * the derivable-by-join design keeps the important truths intact).
 * Signed-out calls are no-ops.
 */

type AppEvent =
  | 'page_view'
  | 'workout_viewed'
  | 'timer_started'
  | 'log_started'
  | 'engine_calibration_trial_started'
  | 'nutrition_method'
  | 'eval_viewed'
  | 'paywall_hit'
  | 'upgrade_tapped'
  | 'welcome_choice'
  | 'eval_run_tapped'
  | 'eval_blank_answer'
  | 'offer_seen'
  | 'install_prompt'
  | 'billing_portal_opened'
  | 'client_error'
  | 'profile_started'
  | 'profile_save'
  | 'share_used';

export function track(event: AppEvent, props: Record<string, string | number | boolean> = {}): void {
  try {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) return;
      // v: which copy of the app sent this (see appVersion.ts).
      supabase.from('app_events')
        .insert({ user_id: session.user.id, event, props: { ...props, v: APP_VERSION } })
        .then(() => {}, () => {});
    }, () => {});
  } catch { /* tracking must never break the app */ }
}

/** Normalize a location pathname to a low-cardinality route pattern. */
export function routePattern(pathname: string): string {
  return pathname
    // uuids / numeric ids / tokens → :id
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:id');
}

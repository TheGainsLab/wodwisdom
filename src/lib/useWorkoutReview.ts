// Hook that loads/generates the "Coach" briefing for one day of a member's
// program. Shared by the day view's per-block inline coaching.
//
// Owner, 2026-12-19:
//  - The server reads the day itself. This hook sends the day's id and
//    nothing of the day: no text of the workout leaves the page.
//  - No copy of a briefing is kept on the phone. When the day opens, the
//    server is asked for the briefing it has saved for the day as written
//    now; an edited day has none until one is written.
// Writing a briefing is LAZY: nothing is written until generate() is called
// (e.g. the first time a member opens a block's "Coach ▾").
//
// `enabled` is false for a day that takes no coaching (an archived program):
// nothing is asked. `dayAsShown` is the day as this page shows it. It is used only to notice
// an edit made on this page, so that a briefing for the day as it was is not
// shown under the edited day. It is not sent and not stored.
import { useCallback, useEffect, useState } from 'react';
import { supabase, FunctionsHttpError } from './supabase';
import type { WorkoutReview } from '../components/reviewCoaching';

/** The server's message from a refused call, when it sent one. */
async function messageOf(err: unknown): Promise<string> {
  if (err instanceof FunctionsHttpError && err.context) {
    try {
      const body = await err.context.json();
      const msg = body?.message || body?.error;
      if (typeof msg === 'string' && msg.trim()) return msg;
    } catch { /* no body */ }
  }
  return (err as { message?: string }).message || 'Something went wrong';
}

export function useWorkoutReview(sourceId: string | null, dayAsShown: string, enabled = true) {
  const shown = dayAsShown.trim();
  // The briefing, with the day it belongs to: an edit drops it from the page.
  const [held, setHeld] = useState<{ sourceId: string; forDay: string; review: WorkoutReview } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const review = held && held.sourceId === sourceId && held.forDay === shown ? held.review : null;

  // When the day opens, or is edited: the briefing the server has saved for
  // the day as written now, if any. Nothing is written for this question.
  useEffect(() => {
    if (!enabled || !sourceId || !shown) return;
    let cancelled = false;
    (async () => {
      const { data, error: err } = await supabase.functions.invoke('workout-review', { body: { source_id: sourceId, saved_only: true } });
      if (cancelled || err || !data?.review) return;
      setHeld({ sourceId, forDay: shown, review: data.review as WorkoutReview });
    })();
    return () => { cancelled = true; };
  }, [enabled, sourceId, shown]);

  const generate = useCallback(async () => {
    if (loading || !sourceId || !shown || review) return;

    setError(null);
    setLoading(true);
    const finalize = (reviewData: WorkoutReview) => setHeld({ sourceId, forDay: shown, review: reviewData });

    try {
      const { data: kickoff, error: kickoffErr } = await supabase.functions.invoke('workout-review', {
        body: { source_id: sourceId },
      });
      if (kickoffErr) throw new Error(await messageOf(kickoffErr));
      if (kickoff?.error) throw new Error(kickoff.error);
      if (kickoff?.review) { finalize(kickoff.review as WorkoutReview); return; }

      const reviewId: string | null = kickoff?.review_id ?? null;
      if (!reviewId) throw new Error('No review id returned');

      let delay = 3000;
      const maxDelay = 8000;
      for (let i = 0; i < 80; i++) {
        await new Promise(r => setTimeout(r, delay));
        const { data: status, error: statusErr } = await supabase.functions.invoke('workout-review-status', {
          body: { review_id: reviewId },
        });
        if (statusErr) { delay = Math.min(delay + 1000, maxDelay); continue; }
        if (status?.status === 'complete' && status?.review) { finalize(status.review as WorkoutReview); return; }
        if (status?.status === 'failed') throw new Error(status.error || 'Coaching failed');
        delay = Math.min(delay + 1000, maxDelay);
      }
      throw new Error('Coaching timed out');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load coaching');
    } finally {
      setLoading(false);
    }
  }, [loading, sourceId, shown, review]);

  return { review, loading, error, generate };
}

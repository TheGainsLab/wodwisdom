/**
 * week-retry — when a program week that failed to write is tried again.
 *
 * The weekly job's own rule (weekly-fill.ts re-exports these), kept in a file
 * with no imports so the program page and the Coach's text can state the same
 * time the job will act on (D124, owner 2026-12-19): a member is told "the
 * next attempt is on <date>" only from here.
 *
 * Pure. No I/O.
 */

/** Hours to wait after the 1st, 2nd, 3rd, 4th failure in a row; 24 after that. */
export const FILL_BACKOFF_HOURS = [1, 2, 4, 8];
export const FILL_BACKOFF_MAX_HOURS = 24;
/** The job runs hourly: without a little slack a "1 hour" wait measured from
 *  a kick at :00:05 would skip the tick at :00:02 and become two hours. */
export const FILL_BACKOFF_SLACK_MS = 5 * 60 * 1000;

export function fillBackoffMs(failStreak: number): number {
  if (failStreak <= 0) return 0;
  const hours = FILL_BACKOFF_HOURS[failStreak - 1] ?? FILL_BACKOFF_MAX_HOURS;
  return hours * 60 * 60 * 1000;
}

export interface WeekJobRecord {
  status: string | null;
  created_at: string;
  /** resume_state.continuation.monthNumber */
  month: number | null;
  /** True when the job is a week job (resume_state.weeklyFill is set). */
  isWeekJob: boolean;
}

/**
 * Pure: how many week jobs in a row have failed for one month, newest first,
 * and when the newest of them was started. No counter column exists, so the
 * streak is read from the jobs themselves (program_jobs): the run of failed
 * week jobs for this month since the month was built and since the last one
 * that did not fail.
 */
export function failStreakOf(
  jobs: WeekJobRecord[],
  month: number,
  monthBuiltAt: string | null | undefined,
): { streak: number; lastFailedAt: string | null } {
  const since = monthBuiltAt ? new Date(monthBuiltAt).getTime() : NaN;
  const mine = jobs
    .filter((j) => j.isWeekJob && j.month === month)
    .filter((j) => !Number.isFinite(since) || new Date(j.created_at).getTime() >= since)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  let streak = 0;
  for (const j of mine) {
    if (j.status !== "failed") break;
    streak += 1;
  }
  return { streak, lastFailedAt: streak > 0 ? mine[0].created_at : null };
}

/** What is on file about a month's attempts to write its next week. */
export interface FillAttempts {
  lastFillError: string | null;
  lastFillAttemptAt: string | null;
  failStreak: number;
  lastFailedAt: string | null;
}

/** Pure: when a month whose last attempt failed may be tried again; null when
 *  it is not backing off. A recorded error with no failed job on file (the
 *  kick itself was refused) counts as one failure. */
export function fillRetryAt(m: FillAttempts): Date | null {
  const streak = Math.max(m.failStreak, m.lastFillError ? 1 : 0);
  if (streak <= 0) return null;
  const times = [m.lastFillAttemptAt, m.lastFailedAt]
    .map((t) => (t ? new Date(t).getTime() : NaN))
    .filter((t) => Number.isFinite(t));
  if (times.length === 0) return null; // no attempt time on file: nothing to wait from
  return new Date(Math.max(...times) + fillBackoffMs(streak) - FILL_BACKOFF_SLACK_MS);
}

/** Pure: the retry time of each month, from the month rows and the week jobs
 *  as stored. A month that is not waiting after a failure is not in the map. */
export function retryTimesByMonth(
  months: Array<{ month_number: number; created_at?: string | null; last_fill_error?: string | null; last_fill_attempt_at?: string | null }>,
  jobs: WeekJobRecord[],
): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of months) {
    const streak = failStreakOf(jobs, m.month_number, m.created_at ?? null);
    const at = fillRetryAt({ lastFillError: m.last_fill_error ?? null, lastFillAttemptAt: m.last_fill_attempt_at ?? null, failStreak: streak.streak, lastFailedAt: streak.lastFailedAt });
    if (at) out.set(m.month_number, at.toISOString());
  }
  return out;
}

/** The stored week jobs of a program as the rule reads them (program_jobs rows, newest first). */
export function weekJobRecords(rows: Array<{ status: string | null; created_at: string; month: unknown; fill: unknown }>): WeekJobRecord[] {
  return rows.map((j) => ({ status: j.status, created_at: j.created_at, month: typeof j.month === "number" ? j.month : Number(j.month) || null, isWeekJob: j.fill != null }));
}
export const WEEK_JOB_COLUMNS = "status, created_at, month:resume_state->continuation->monthNumber, fill:resume_state->weeklyFill";
export const WEEK_JOB_READ_LIMIT = 20;

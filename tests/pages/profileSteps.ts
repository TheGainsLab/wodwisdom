/**
 * The account-status function's "which profile steps are done" answer for a
 * page test, worked out by the server's own rule
 * (supabase/functions/_shared/tier-status.ts) from the test's profile row.
 * A fixed answer the test gives has the steps added; a function the test
 * gives answers alone (so a test can make the server say what it likes).
 */
import { getTierStatus } from '../../supabase/functions/_shared/tier-status.ts';

type Row = Record<string, unknown>;

export function accountStatusWithSteps(tables: Record<string, Row[]>, userId: string, given: unknown) {
  return (sent: unknown, ctx?: unknown) => {
    if (typeof given === 'function') return (given as (b: unknown, c: unknown) => unknown)(sent, ctx);
    const row = (tables.athlete_profiles ?? []).find((r) => r.user_id === userId) ?? null;
    const profile_steps = JSON.parse(JSON.stringify(getTierStatus(row)));
    if ((sent as { want?: unknown } | null)?.want === 'profile_steps') return { signed_in: true, profile_steps };
    const said = given;
    return said && typeof said === 'object' ? { ...(said as Row), profile_steps } : said ?? null;
  };
}

/**
 * The account-status function's "which profile steps are done" answer for a
 * page test, worked out by the server's own rule
 * (supabase/functions/_shared/tier-status.ts) from the test's profile row.
 * A fixed answer the test gives has the steps added; a function the test
 * gives answers alone (so a test can make the server say what it likes).
 */
import { getTierStatus } from '../../supabase/functions/_shared/tier-status.ts';
import { profilePageAnswer } from '../../supabase/functions/_shared/profile-page-answer.ts';

type Row = Record<string, unknown>;

/** The profile page's answer, by the server's own rule, from the test's rows. */
export function profilePageOf(tables: Record<string, Row[]>, userId: string) {
  const mine = (t: string, key = 'user_id') => (tables[t] ?? []).filter((r) => r[key] === userId);
  const now = Date.now();
  const { steps, ...page } = profilePageAnswer({
    profile: mine('athlete_profiles')[0] ?? null,
    role: ((mine('profiles', 'id')[0]?.role as string | null | undefined) ?? null),
    features: mine('user_entitlements').filter((e) => e.expires_at == null || Date.parse(String(e.expires_at)) > now).map((e) => String(e.feature)),
    evaluations: mine('profile_evaluations').map((e) => ({ id: String(e.id), created_at: (e.created_at as string | null) ?? null, status: (e.status as string | null) ?? null, visible: (e.visible as boolean | null) ?? null })),
    otherEvaluations: [...mine('training_evaluations'), ...mine('nutrition_evaluations')].map((e) => ({ id: String(e.id), created_at: (e.created_at as string | null) ?? null })),
    newestEvaluation: mine('profile_evaluations')
      .filter((e) => e.visible === true && e.status === 'complete')
      .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
      .map((e) => ({ id: String(e.id), structured_evaluation: e.structured_evaluation ?? null }))[0] ?? null,
    hasProgram: mine('programs').some((p) => p.source === 'generated' && p.archived_at == null),
  });
  return JSON.parse(JSON.stringify({ profile_steps: steps, profile_page: page }));
}

export function accountStatusWithSteps(tables: Record<string, Row[]>, userId: string, given: unknown) {
  return (sent: unknown, ctx?: unknown) => {
    if (typeof given === 'function') return (given as (b: unknown, c: unknown) => unknown)(sent, ctx);
    const row = (tables.athlete_profiles ?? []).find((r) => r.user_id === userId) ?? null;
    const profile_steps = JSON.parse(JSON.stringify(getTierStatus(row)));
    if ((sent as { want?: unknown } | null)?.want === 'profile_steps') return { signed_in: true, profile_steps };
    if ((sent as { want?: unknown } | null)?.want === 'profile_page') return { signed_in: true, ...profilePageOf(tables, userId) };
    const said = given;
    return said && typeof said === 'object' ? { ...(said as Row), profile_steps } : said ?? null;
  };
}

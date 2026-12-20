/**
 * Programming archive, app side (2026-11-21).
 *
 * A generated program is archived when the athlete's Programming access ends
 * (or by an admin). An archived program is view only, and to everything that
 * asks "does this athlete have a program?" it does not exist — a returner
 * sees what a new subscriber sees. athlete_profiles.programs_archived_at is
 * the moment of their most recent archive: an evaluation only counts toward
 * a new program if it was run after it.
 */

// Which rows count after an archive is the server's rule
// (supabase/functions/_shared/since-archive.ts); pages read its answers.

/** "Mar 3, 2026" */
export function formatArchiveDate(s: string | null | undefined): string {
  if (!s) return '';
  return new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

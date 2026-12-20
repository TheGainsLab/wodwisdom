/**
 * since-archive.ts — which rows count after a member's most recent archive.
 * The only copy of the rule. An archived program is view only; an evaluation
 * counts toward a new program only if it was run after the archive.
 */

/** Was this row created after the cut-off? No cut-off: always. */
export function isSinceArchive(createdAt: string | null | undefined, archivedAt: string | null): boolean {
  if (!archivedAt) return true;
  return typeof createdAt === "string" && Date.parse(createdAt) > Date.parse(archivedAt);
}

/** Keep only rows created after the cut-off. No cut-off keeps everything. */
export function sinceArchive<R extends { created_at?: string | null }>(rows: R[], archivedAt: string | null): R[] {
  if (!archivedAt) return rows;
  return rows.filter((r) => isSinceArchive(r.created_at, archivedAt));
}

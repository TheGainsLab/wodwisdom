/**
 * What a member logged for a block, as text. The lines are written in one
 * place, on the server's side of the code (logged-block-summary.ts); this
 * file only passes them on to the pages that still show them.
 */
export { loggedHead, loggedLines, benchmarkLine, loggedOneLine } from '../../supabase/functions/_shared/logged-block-summary.ts';

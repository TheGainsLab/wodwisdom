// One way for a screen to ask the server to save something and to show what
// the server said. A refusal comes back with a status other than 200 and the
// server's own words in its body; those words are what the member sees.
import { supabase, FunctionsHttpError } from './supabase';

export type ServerAnswer = { ok?: boolean; error?: string } & Record<string, unknown>;

/** Ask a save function. Returns its answer, or throws an Error carrying the
 *  server's words (or `fallback` when the server could not be reached). */
export async function askServer(fn: string, body: Record<string, unknown>, fallback: string): Promise<ServerAnswer> {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  let said = data as ServerAnswer | null;
  if (error instanceof FunctionsHttpError && error.context) {
    said = await (error.context as Response).json().catch(() => null) as ServerAnswer | null;
  }
  if (!said?.ok) throw new Error(said?.error || fallback);
  return said;
}

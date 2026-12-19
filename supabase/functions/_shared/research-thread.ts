/**
 * research-thread.ts: the conversation so far in a research thread, as the
 * AI is given it. It is the saved thread, read on the server (owner,
 * 2026-12-19); what a browser says the conversation was is never used.
 */

/** How many saved messages the AI is given (a question and its answer are two). */
export const RESEARCH_HISTORY_TURNS = 10;

/**
 * The latest turns of a saved thread, as the model is given them. Only whole
 * turns with text; the cut is the latest RESEARCH_HISTORY_TURNS, each to 4,000
 * characters.
 */
export function savedTurns(messages: unknown): { role: "user" | "assistant"; content: string }[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content !== "")
    .slice(-RESEARCH_HISTORY_TURNS)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, 4000) }));
}


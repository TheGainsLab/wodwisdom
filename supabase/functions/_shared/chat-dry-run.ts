/**
 * chat-dry-run — reading the chat's reply stream in a dry run
 * (metcon-dry-run step "chat"; the chat function's dry-run mode).
 */

/** Pure: the chat's stream, read as the app reads it: the coach's words in
 *  order (a blank line where a card or receipt sat), and every other event. */
export function readChatEvents(stream: string): { reply: string; byType: (t: string) => Array<Record<string, unknown>> } {
  const events: Array<Record<string, unknown>> = [];
  let reply = "";
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    try {
      const e = JSON.parse(line.slice(6)) as Record<string, unknown>;
      if (e.type === "delta" && typeof e.text === "string") reply += e.text;
      else {
        events.push(e);
        if (e.type === "change_applied" || e.type === "profile_proposal" || e.type === "note_proposal") reply += reply && !reply.endsWith("\n\n") ? "\n\n" : "";
      }
    } catch { /* not an event */ }
  }
  return { reply: reply.trim(), byType: (t) => events.filter((e) => e.type === t) };
}


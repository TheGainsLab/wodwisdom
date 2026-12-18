// A member's hand edits to their written program. The server saves them
// (program-edit) and decides whether the day can still be changed; a refusal
// arrives as an Error carrying the server's words.
import { askServer, type ServerAnswer } from './serverSave';

export function programEdit(body: Record<string, unknown>): Promise<ServerAnswer> {
  return askServer('program-edit', body, 'Your change could not be saved. Try again.');
}

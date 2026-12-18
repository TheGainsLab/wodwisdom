// The small things an account remembers. The server saves each one
// (account-settings); a refusal arrives as an Error carrying its words.
import { askServer, type ServerAnswer } from './serverSave';

export function accountSetting(body: Record<string, unknown>): Promise<ServerAnswer> {
  return askServer('account-settings', body, 'That could not be saved. Try again.');
}

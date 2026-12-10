/**
 * The coach's cards, as the server sends them in ANY chat (2026-11-24).
 *
 * The server can send a profile-update card and a note card in every chat.
 * Only the main chat showed both: the program-day and workout-review chats
 * dropped the note card, and the Engine-day chat dropped both. The coach was
 * still told the card was "on the athlete's screen", so it asked members to
 * tap Save on a card that was not there, and nothing was saved.
 *
 * Every chat screen now reads the events with these two functions and shows
 * the cards with components/CoachCards.tsx. tests/coachCards.test.ts fails if
 * a screen that talks to the coach does not handle both.
 */
import type { ProfileProposalData } from '../components/ProfileUpdateCard';
import type { NoteProposalData } from '../components/CoachNoteCard';

type ChatEvent = Record<string, unknown> | null | undefined;

/** A `profile_proposal` event → the card's data, or null for any other event. */
export function profileProposalFromEvent(event: ChatEvent): ProfileProposalData | null {
  if (!event || event.type !== 'profile_proposal' || typeof event.proposal_id !== 'string' || !event.proposal_id) return null;
  return {
    proposal_id: event.proposal_id,
    rationale: typeof event.rationale === 'string' ? event.rationale : '',
    current: event.current as ProfileProposalData['current'],
    proposal: event.proposal as ProfileProposalData['proposal'],
  };
}

/** A `note_proposal` event → the card's data, or null for any other event. */
export function noteProposalFromEvent(event: ChatEvent): NoteProposalData | null {
  if (!event || event.type !== 'note_proposal' || typeof event.proposal_id !== 'string' || !event.proposal_id) return null;
  return {
    proposal_id: event.proposal_id,
    text: typeof event.text === 'string' ? event.text : '',
    horizon: event.horizon === 'until_removed' ? 'until_removed' : 'next_week',
    rationale: typeof event.rationale === 'string' ? event.rationale : '',
    ...(typeof event.read_by === 'string' && event.read_by ? { readBy: event.read_by } : {}),
  };
}

// ── The change receipt (2026-11-29) ──────────────────────────────────────────
// The member says what they want; the coach changes the blocks out of sight
// and says so in a sentence. This is the line under that sentence: which
// blocks changed, and Undo. (For one day, 2026-11-28, this was a
// before-and-after card with tick boxes and an Apply button.)

export interface ChangeReceiptItem {
  ai_edit_log_id: string;
  block_type: string;
  /** Which day the block is on; null when the server did not say. */
  week_num: number | null;
  day_num: number | null;
}

export type ChangeScope = 'today' | 'this_week' | 'next_week' | 'this_month' | 'forever';

/** How long the member's request is kept for weeks not written yet. */
export type ChangeKept = 'next_week' | 'this_month' | 'until_removed';

export interface ChangeReceiptData {
  title: string;
  scope: ChangeScope | null;
  items: ChangeReceiptItem[];
  /** The request saved for later weeks with the change; Undo removes it. */
  note_id: string | null;
  /** How long that request is kept; null when nothing was kept. */
  kept: ChangeKept | null;
}

/** A `change_applied` event → the receipt's data, or null for any other event. */
export function changeReceiptFromEvent(event: ChatEvent): ChangeReceiptData | null {
  if (!event || event.type !== 'change_applied' || !Array.isArray(event.items)) return null;
  const items = (event.items as unknown[]).map((raw): ChangeReceiptItem | null => {
    const e = (raw ?? {}) as Record<string, unknown>;
    if (typeof e.ai_edit_log_id !== 'string' || !e.ai_edit_log_id) return null;
    return {
      ai_edit_log_id: e.ai_edit_log_id,
      block_type: typeof e.block_type === 'string' ? e.block_type : '',
      week_num: typeof e.week_num === 'number' ? e.week_num : null,
      day_num: typeof e.day_num === 'number' ? e.day_num : null,
    };
  }).filter((i): i is ChangeReceiptItem => i !== null);
  const note_id = typeof event.note_id === 'string' && event.note_id ? event.note_id : null;
  // A receipt needs something that happened: a changed block or a kept request.
  if (items.length === 0 && !note_id) return null;
  const s = event.scope === 'from_now_on' ? 'forever' : event.scope;
  const scope = s === 'today' || s === 'this_week' || s === 'next_week' || s === 'this_month' || s === 'forever' ? s : null;
  const k = event.kept;
  const kept = !note_id ? null : k === 'next_week' || k === 'this_month' || k === 'until_removed' ? k : 'until_removed';
  return { title: typeof event.title === 'string' ? event.title : '', scope, items, note_id, kept };
}

/** "Week 2 · Day 3 · Metcon" — where a changed block is. */
export function changeItemWhere(item: Pick<ChangeReceiptItem, 'week_num' | 'day_num' | 'block_type'>): string {
  const type = item.block_type ? item.block_type.charAt(0).toUpperCase() + item.block_type.slice(1) : 'Block';
  return item.week_num != null && item.day_num != null ? `Week ${item.week_num} · Day ${item.day_num} · ${type}` : type;
}

const KEPT_LABEL: Record<ChangeKept, string> = {
  next_week: 'next week',
  this_month: 'the rest of this month',
  until_removed: 'every week from now on',
};

/** The receipt's line: what changed, and what is kept for later weeks. */
export function changeReceiptText(data: Pick<ChangeReceiptData, 'items' | 'kept'>): string {
  const changed = data.items.length ? `Changed: ${data.items.map(changeItemWhere).join(', ')}` : '';
  const kept = data.kept ? `Saved for ${KEPT_LABEL[data.kept]}` : '';
  return `✓ ${[changed, kept].filter(Boolean).join('. ')}`;
}

/** What became of a receipt after the member tapped Undo. */
export type ChangeUndone = 'undone' | 'partly';

/** The receipt as the coach is given it on the member's next message. The
 *  conversation used to go back as text alone, so the coach could not tell a
 *  change it had made was saved: it said "I haven't actually saved it yet"
 *  and made it again (founder, 2026-12-10). */
export function changeReceiptForCoach(data: Pick<ChangeReceiptData, 'items' | 'kept'>, undone?: ChangeUndone | null): string {
  const after = undone === 'undone'
    ? ' The athlete then tapped Undo: it was put back to how it was.'
    : undone === 'partly'
      ? ' The athlete then tapped Undo: it was partly put back; a block that was changed again since was left as it is.'
      : '';
  return `[The app's receipt, shown to the athlete here: ${changeReceiptText(data)}. This was saved.${after}]`;
}

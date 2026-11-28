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

// ── The change card (2026-11-28) ─────────────────────────────────────────────
// The member says what is wrong; the coach lists every block it touches and
// proposes them on ONE card. It used to be one block, in the day chat only.

export interface ChangeCardBlock {
  movements: Array<Record<string, unknown> & { movement: string }>;
  block_scheme?: string | null;
  [k: string]: unknown;
}

export interface ChangeCardItem {
  ai_edit_log_id: string;
  block_id: string;
  block_type: string;
  /** Which day the block is on; null when the server did not say. */
  week_num: number | null;
  day_num: number | null;
  rationale: string;
  original: ChangeCardBlock;
  proposal: ChangeCardBlock;
}

export type ChangeScope = 'today' | 'this_week' | 'from_now_on';

export interface ChangeCardData {
  title: string;
  scope: ChangeScope | null;
  items: ChangeCardItem[];
}

function changeItem(raw: unknown): ChangeCardItem | null {
  const e = (raw ?? {}) as Record<string, unknown>;
  if (typeof e.ai_edit_log_id !== 'string' || !e.ai_edit_log_id) return null;
  const block = (b: unknown): ChangeCardBlock | null => {
    const o = b as ChangeCardBlock | null;
    return o && Array.isArray(o.movements) ? o : null;
  };
  const original = block(e.original), proposal = block(e.proposal);
  if (!original || !proposal) return null;
  return {
    ai_edit_log_id: e.ai_edit_log_id,
    block_id: typeof e.block_id === 'string' ? e.block_id : '',
    block_type: typeof e.block_type === 'string' ? e.block_type : '',
    week_num: typeof e.week_num === 'number' ? e.week_num : null,
    day_num: typeof e.day_num === 'number' ? e.day_num : null,
    rationale: typeof e.rationale === 'string' ? e.rationale : '',
    original,
    proposal,
  };
}

/** A `proposal` (one block) or `proposal_set` (several) event → the change
 *  card's data, or null for any other event. */
export function changeCardFromEvent(event: ChatEvent): ChangeCardData | null {
  if (!event || (event.type !== 'proposal' && event.type !== 'proposal_set')) return null;
  const raw = event.type === 'proposal_set' ? (Array.isArray(event.items) ? event.items : []) : [event];
  const items = raw.map(changeItem).filter((i): i is ChangeCardItem => i !== null);
  if (items.length === 0) return null;
  const scope = event.scope === 'today' || event.scope === 'this_week' || event.scope === 'from_now_on' ? event.scope : null;
  return { title: typeof event.title === 'string' ? event.title : '', scope, items };
}

/** "Week 2 · Day 3 · Metcon" — where a block on the card is. */
export function changeItemWhere(item: Pick<ChangeCardItem, 'week_num' | 'day_num' | 'block_type'>): string {
  const type = item.block_type ? item.block_type.charAt(0).toUpperCase() + item.block_type.slice(1) : 'Block';
  return item.week_num != null && item.day_num != null ? `Week ${item.week_num} · Day ${item.day_num} · ${type}` : type;
}

export const CHANGE_SCOPE_LABEL: Record<ChangeScope, string> = {
  today: 'Today only',
  this_week: 'This week',
  from_now_on: 'From now on',
};

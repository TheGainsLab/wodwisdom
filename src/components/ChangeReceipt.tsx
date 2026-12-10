/**
 * The change receipt (2026-11-29): the line under the coach's message after it
 * changed the member's program — which blocks changed, and Undo.
 *
 * The coach makes the change out of sight; the member is not asked to read a
 * before-and-after or approve it (founder: a member who tells their coach in
 * the gym they do not want a movement trusts the coach to come up with the
 * answer). Undo puts the blocks back and removes the standing note saved
 * with the change.
 *
 * Self-contained like the other coach cards: it owns its status and its
 * request. Used by the Chat tab and the program-day chat.
 */
import { useState } from 'react';
import { APPLY_BLOCK_EDIT_ENDPOINT, getAuthHeaders } from '../lib/supabase';
import { changeReceiptText, type ChangeReceiptData, type ChangeUndone } from '../lib/coachCards';

type Status = 'changed' | 'undoing' | 'undone' | 'partly' | 'error';

export default function ChangeReceipt({ data, onChanged, onUndone }: { data: ChangeReceiptData; onChanged?: () => void; /** Told what the Undo did, so the coach can be told on the next message. */ onUndone?: (how: ChangeUndone) => void }) {
  const [status, setStatus] = useState<Status>('changed');

  const undo = async () => {
    setStatus('undoing');
    try {
      const resp = await fetch(APPLY_BLOCK_EDIT_ENDPOINT, {
        method: 'POST',
        headers: await getAuthHeaders(),
        body: JSON.stringify({ ai_edit_log_ids: data.items.map((i) => i.ai_edit_log_id), note_id: data.note_id, action: 'undo' }),
      });
      const body = await resp.json();
      if (!resp.ok) throw new Error(body?.error || `Failed (${resp.status})`);
      const undone: string[] = Array.isArray(body?.undone) ? body.undone : [];
      if (undone.length > 0) onChanged?.();
      // With no block changed, the Undo was the saved request alone.
      const noteOnly = data.items.length === 0;
      const next: Status = noteOnly
        ? (body?.note_removed ? 'undone' : 'error')
        : undone.length === data.items.length ? 'undone' : undone.length > 0 ? 'partly' : 'error';
      setStatus(next);
      if (next === 'undone' || next === 'partly') onUndone?.(next);
    } catch {
      setStatus('error');
    }
  };

  const done = status === 'undone' || status === 'partly';
  return (
    <div data-testid="change-receipt" style={{
      alignSelf: 'flex-start', display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap',
      fontSize: 12, color: 'var(--text-dim)', padding: '2px 4px',
    }}>
      <span>
        {status === 'undone'
          ? 'Undone — back to how it was.'
          : status === 'partly'
            ? 'Partly undone — a block that was changed again since was left as it is.'
            : changeReceiptText(data)}
      </span>
      {!done && (
        <button
          type="button"
          onClick={undo}
          disabled={status === 'undoing'}
          style={{
            background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 12, fontWeight: 600,
            color: 'var(--accent)', textDecoration: 'underline', fontFamily: "'Outfit', sans-serif",
          }}
        >
          {status === 'undoing' ? 'Undoing…' : 'Undo'}
        </button>
      )}
      {status === 'error' && <span style={{ color: 'var(--accent)' }}>Could not undo — try again</span>}
    </div>
  );
}

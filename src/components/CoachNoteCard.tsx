import { useState } from 'react';

/**
 * The Coach's note card (founder, 2026-11-12): the AI drafts a "tell your
 * coach" note from conversation; the athlete taps Save or Not now. Nothing is
 * saved otherwise. Mirrors ProfileUpdateCard.
 *
 * How long the note lasts is the member's choice, made in the tap that saves
 * it (owner, 2026-12-19): "Next week only" or "Until I remove it". The Coach
 * names a length only when the member said one, and that one is then the
 * highlighted button; it never picks one for them.
 */
export type NoteLength = 'next_week' | 'until_removed';
export interface NoteProposalData {
  proposal_id: string;
  text: string;
  /** The length the member said, when they said one; null when they did not. */
  horizon: NoteLength | null;
  rationale: string;
  /** Who reads the note and when, for THIS member (from the server). */
  readBy?: string;
}
export type NoteCardStatus = 'pending' | 'saving' | 'saved' | 'declined' | 'error';

export default function CoachNoteCard({ data, status, onResolve }: {
  data: NoteProposalData;
  status: NoteCardStatus;
  onResolve: (action: 'save' | 'decline', length?: NoteLength) => void;
}) {
  // The length the member tapped: what the "Saved" line states.
  const [chosen, setChosen] = useState<NoteLength | null>(null);
  const save = (length: NoteLength) => { setChosen(length); onResolve('save', length); };
  const done = status === 'saved' || status === 'declined';
  const lengths: Array<{ value: NoteLength; label: string }> = [
    { value: 'next_week', label: 'Next week only' },
    { value: 'until_removed', label: 'Until I remove it' },
  ];
  return (
    <div style={{ border: '1px solid var(--accent)', borderRadius: 12, background: 'var(--surface)', padding: '14px 16px', margin: '6px 0', opacity: status === 'declined' ? 0.6 : 1 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color: 'var(--accent)', marginBottom: 8 }}>
        Note for your coach?
      </div>
      <div style={{ fontSize: 14, color: 'var(--text)', borderLeft: '2px solid var(--border)', paddingLeft: 10, marginBottom: 6 }}>
        {data.text}
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
        {data.rationale}
      </div>
      {done ? (
        <div style={{ fontSize: 12.5, color: status === 'saved' ? '#2ec486' : 'var(--text-muted)' }}>
          {status === 'saved' ? `Saved${chosen === 'until_removed' ? ' until you remove it' : chosen === 'next_week' ? ' for your next week only' : ''}. ${data.readBy || 'AI Programming reads it the next time it writes a week for you.'}` : 'Not saved.'}
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {lengths.map((l) => (data.horizon === l.value ? (
            <button key={l.value} type="button" className="auth-btn" onClick={() => save(l.value)} disabled={status === 'saving'} style={{ padding: '8px 14px', fontSize: 13, width: 'auto' }}>
              {status === 'saving' && chosen === l.value ? 'Saving…' : `Save: ${l.label}`}
            </button>
          ) : (
            <button key={l.value} type="button" onClick={() => save(l.value)} disabled={status === 'saving'}
              style={{ background: 'none', border: '1px solid var(--accent)', borderRadius: 8, padding: '8px 14px', fontFamily: 'inherit', fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
              {status === 'saving' && chosen === l.value ? 'Saving…' : `Save: ${l.label}`}
            </button>
          )))}
          <button type="button" onClick={() => onResolve('decline')} disabled={status === 'saving'}
            style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px', fontFamily: 'inherit', fontSize: 13, color: 'var(--text-dim)', cursor: 'pointer' }}>
            Not now
          </button>
          {status === 'error' && <span style={{ fontSize: 12, color: 'var(--accent)', alignSelf: 'center' }}>Could not save — try again.</span>}
        </div>
      )}
    </div>
  );
}

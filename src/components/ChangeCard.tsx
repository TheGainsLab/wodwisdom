/**
 * The change card (2026-11-28): the blocks the coach proposes to change, each
 * before and after, with a tick box, and Apply / Keep as is. Nothing changes
 * unless the member taps Apply; unticked blocks are left as they are.
 *
 * Self-contained like the other coach cards (components/CoachCards.tsx): it
 * owns its status and its save, so a chat screen only has to render it. Used
 * by the Chat tab and the program-day chat.
 */
import { useState } from 'react';
import { APPLY_BLOCK_EDIT_ENDPOINT, getAuthHeaders } from '../lib/supabase';
import { movementToLine, type BlockProposal } from '../pages/ProgramDetailPage';
import { CHANGE_SCOPE_LABEL, changeItemWhere, type ChangeCardBlock, type ChangeCardData } from '../lib/coachCards';

type Status = 'pending' | 'applying' | 'applied' | 'kept' | 'error';

function BlockLines({ block }: { block: ChangeCardBlock }) {
  const b = block as unknown as BlockProposal;
  return (
    <>
      {b.block_scheme && (
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>{b.block_scheme}</div>
      )}
      {b.movements.map((m, i) => (
        <div key={i} style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>{movementToLine(m)}</div>
      ))}
    </>
  );
}

const label = { fontSize: 11, fontWeight: 600, textTransform: 'uppercase' as const, color: 'var(--text-dim)', marginBottom: 4 };

export default function ChangeCard({ data, onApplied }: { data: ChangeCardData; onApplied?: () => void }) {
  const [status, setStatus] = useState<Status>('pending');
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(data.items.map((i) => i.ai_edit_log_id)));
  // After Apply: which blocks changed, and which the server could not save.
  const [applied, setApplied] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const many = data.items.length > 1;
  const busy = status === 'applying';
  const open = status === 'pending' || status === 'applying' || status === 'error';

  const resolve = async (action: 'apply' | 'decline') => {
    const all = data.items.map((i) => i.ai_edit_log_id);
    const chosen = action === 'apply' ? all.filter((id) => ticked.has(id)) : all;
    if (chosen.length === 0) return;
    if (action === 'apply') setStatus('applying');
    try {
      const resp = await fetch(APPLY_BLOCK_EDIT_ENDPOINT, {
        method: 'POST',
        headers: await getAuthHeaders(),
        // One block keeps the request the server has always taken.
        body: JSON.stringify(many
          ? { ai_edit_log_ids: chosen, decline_ids: action === 'apply' ? all.filter((id) => !ticked.has(id)) : [], action }
          : { ai_edit_log_id: chosen[0], action }),
      });
      const body = await resp.json();
      if (!resp.ok) throw new Error(body?.error || `Failed (${resp.status})`);
      if (action === 'decline') { setStatus('kept'); return; }
      const ok: string[] = Array.isArray(body?.applied) ? body.applied : chosen;
      const bad: string[] = Array.isArray(body?.failed) ? body.failed.map((f: { ai_edit_log_id: string }) => f.ai_edit_log_id) : [];
      setApplied(ok);
      setFailed(bad);
      setStatus('applied');
      if (ok.length > 0) onApplied?.();
    } catch {
      setStatus('error');
    }
  };

  const toggle = (id: string) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div data-testid="change-card" style={{
      alignSelf: 'stretch', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px',
    }}>
      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--accent)', marginBottom: 4 }}>
        Proposed change{data.scope ? ` · ${CHANGE_SCOPE_LABEL[data.scope]}` : ''}
      </div>
      {data.title && (
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)', marginBottom: 10 }}>{data.title}</div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {data.items.map((item) => {
          const id = item.ai_edit_log_id;
          const on = ticked.has(id);
          const where = changeItemWhere(item);
          return (
            <div key={id} style={{ borderTop: '1px solid var(--border)', paddingTop: 10, opacity: open && !on ? 0.5 : 1 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 6, cursor: many && open ? 'pointer' : 'default' }}>
                {many && open && (
                  <input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(id)} aria-label={`Change ${where}`} />
                )}
                <span>{where}</span>
                {status === 'applied' && (
                  <span style={{ fontWeight: 600, color: 'var(--text-dim)' }}>
                    {applied.includes(id) ? '✓ changed' : failed.includes(id) ? 'not changed — could not save' : 'left as it was'}
                  </span>
                )}
              </label>
              {item.rationale && (
                <div style={{ fontSize: 13, color: 'var(--text-dim)', fontStyle: 'italic', marginBottom: 8 }}>{item.rationale}</div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={label}>Now</div>
                  <BlockLines block={item.original} />
                </div>
                <div>
                  <div style={label}>Proposed</div>
                  <BlockLines block={item.proposal} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 12 }}>
        {open ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => resolve('apply')}
              disabled={busy || ticked.size === 0}
              style={{
                padding: '8px 18px', borderRadius: 8, border: 'none', cursor: 'pointer',
                background: 'var(--accent)', color: 'white', fontSize: 13, fontWeight: 600,
                fontFamily: "'Outfit', sans-serif", opacity: busy || ticked.size === 0 ? 0.6 : 1,
              }}
            >
              {busy ? 'Applying…' : many ? `Apply ${ticked.size} of ${data.items.length}` : 'Apply'}
            </button>
            <button
              type="button"
              onClick={() => resolve('decline')}
              disabled={busy}
              style={{
                padding: '8px 18px', borderRadius: 8, cursor: 'pointer',
                background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)',
                fontSize: 13, fontWeight: 600, fontFamily: "'Outfit', sans-serif",
              }}
            >
              Keep as is
            </button>
            {status === 'error' && (
              <span style={{ fontSize: 12, color: 'var(--accent)' }}>Failed — try again</span>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-dim)' }}>
            {status === 'kept'
              ? 'Kept as it was'
              : failed.length > 0
                ? `Changed ${applied.length} of ${applied.length + failed.length} — see above`
                : many ? `✓ Changed ${applied.length} block${applied.length === 1 ? '' : 's'}` : '✓ Applied to your day'}
          </div>
        )}
      </div>
    </div>
  );
}

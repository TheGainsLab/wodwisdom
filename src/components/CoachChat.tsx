import { useState, useEffect, useRef, useCallback } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, CHAT_ENDPOINT, APPLY_PROFILE_UPDATE_ENDPOINT, getAuthHeaders } from '../lib/supabase';
import ProfileUpdateCard, { type ProfileProposalData, type ProfileCardStatus, type ProfileCardTyped } from './ProfileUpdateCard';
import type { NoteProposalData } from './CoachNoteCard';
import { NoteCardHost } from './CoachCards';
import HumanCoachButton from './HumanCoachButton';
import { changeReceiptFromEvent, noteProposalFromEvent, type ChangeReceiptData } from '../lib/coachCards';
import ChangeReceipt from './ChangeReceipt';

type CoachMessage =
  | { kind: 'text'; role: 'user' | 'assistant'; content: string; streaming?: boolean }
  // What the coach changed, with Undo (components/ChangeReceipt.tsx).
  | { kind: 'change'; data: ChangeReceiptData }
  | { kind: 'profile_proposal'; data: ProfileProposalData; status: ProfileCardStatus; effect?: string; error?: string }
  // The note card (2026-11-24): this chat used to drop it, so the coach asked
  // the member to tap Save on a card that was not there. See lib/coachCards.ts.
  | { kind: 'note_proposal'; data: NoteProposalData };

function formatMarkdown(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/\n\n/g, '</p><p>')
    .replace(/\n- /g, '<br>• ')
    .replace(/\n/g, '<br>')
    .replace(/^/, '<p>')
    .replace(/$/, '</p>')
    .replace(/<p><\/p>/g, '');
}

/**
 * Day-context AI Coach chat. Asks the `chat` edge fn with the workout passed as
 * context (workout_id) and persists/rehydrates the thread from chat_messages
 * (context_type='workout', context_id=workout.id). Shared by the standalone
 * Coach page and the inline day surface.
 *
 * The coach's hands (2026-08-12; out of sight since 2026-11-29): the coach
 * changes written blocks itself. A `change_applied` event says which blocks
 * changed; it renders as a one-line receipt with Undo, and bumps
 * `onDayChanged` so the page refetches its blocks. Cards are in-session
 * only (the thread rehydrates text; the applied change lives in the day).
 */
export default function CoachChat({ session, workoutId, onDayChanged, ask }: {
  session: Session;
  workoutId: string | null;
  onDayChanged?: () => void;
  /** A question the page asks for the member (the "Review this session"
   *  button). Sent once for each new object handed over; the text is what
   *  the member would have typed. */
  ask?: { text: string } | null;
}) {
  const [messages, setMessages] = useState<CoachMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => { scrollToBottom(); }, [messages]);

  // Rehydrate this day's prior coach conversation so it's there in context when
  // the user returns to the workout. The chat fn already persists each message
  // to chat_messages tagged context_type='workout' + context_id=workout.id; we
  // just reload that thread (oldest-first) into the box.
  useEffect(() => {
    if (!workoutId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('chat_messages')
        .select('question, answer, created_at')
        .eq('user_id', session.user.id)
        .eq('context_type', 'workout')
        .eq('context_id', workoutId)
        .order('created_at', { ascending: true })
        .limit(50);
      if (cancelled || !data) return;
      const prior: CoachMessage[] = [];
      for (const row of data as { question: string; answer: string }[]) {
        if (row.question) prior.push({ kind: 'text', role: 'user', content: row.question });
        if (row.answer) prior.push({ kind: 'text', role: 'assistant', content: row.answer });
      }
      if (prior.length) setMessages(prior);
    })();
    return () => { cancelled = true; };
  }, [workoutId, session.user.id]);

  const resolveProfileProposal = useCallback(async (proposalId: string, action: 'apply' | 'decline', typed?: ProfileCardTyped) => {
    setMessages(prev => prev.map(m =>
      m.kind === 'profile_proposal' && m.data.proposal_id === proposalId
        ? { ...m, status: action === 'apply' ? 'applying' as const : m.status }
        : m
    ));
    try {
      const resp = await fetch(APPLY_PROFILE_UPDATE_ENDPOINT, {
        method: 'POST',
        headers: await getAuthHeaders(),
        body: JSON.stringify({ proposal_id: proposalId, action, ...(action === 'apply' ? typed : {}) }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        const why = typeof data?.message === 'string' ? data.message : undefined;
        setMessages(prev => prev.map(m =>
          m.kind === 'profile_proposal' && m.data.proposal_id === proposalId ? { ...m, status: 'error' as const, error: why } : m
        ));
        return;
      }
      setMessages(prev => prev.map(m =>
        m.kind === 'profile_proposal' && m.data.proposal_id === proposalId
          ? { ...m, status: action === 'apply' ? 'applied' as const : 'declined' as const, effect: typeof data?.effect === 'string' ? data.effect : undefined }
          : m
      ));
    } catch {
      setMessages(prev => prev.map(m =>
        m.kind === 'profile_proposal' && m.data.proposal_id === proposalId ? { ...m, status: 'error' as const } : m
      ));
    }
  }, []);

  const sendMessage = useCallback(async (preset?: unknown) => {
    // The Send button hands over its click event: only a string is a question.
    const question = (typeof preset === 'string' ? preset : input).trim();
    if (!question || isLoading) return;

    const userMsg: CoachMessage = { kind: 'text', role: 'user', content: question };
    setMessages(prev => [...prev, userMsg]);
    if (typeof preset !== 'string') setInput(''); // a draft the member is typing is left alone
    setIsLoading(true);

    // The server reads the conversation from its own saved messages; this
    // page says only whether this is the first message on the screen.
    const firstOnScreen = messages.length === 0;

    try {
      const resp = await fetch(CHAT_ENDPOINT, {
        method: 'POST',
        headers: await getAuthHeaders(),
        body: JSON.stringify({
          question,
          first_on_screen: firstOnScreen,
          source_filter: 'all',
          include_profile: true,
          workout_id: workoutId,
        }),
      });

      if (!resp.ok) {
        const err = await resp.json();
        setMessages(prev => [...prev, { kind: 'text', role: 'assistant', content: err.error || 'Failed to get response' }]);
        setIsLoading(false);
        return;
      }

      // Stream the response. Text deltas accumulate into ONE assistant bubble;
      // a `proposal` event splices a card after the text so far (the coach's
      // wrap-up continues into the same bubble below the card visually).
      setMessages(prev => [...prev, { kind: 'text', role: 'assistant', content: '', streaming: true }]);
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';

      const updateStreamingText = (text: string) => {
        setMessages(prev => {
          const updated = [...prev];
          for (let i = updated.length - 1; i >= 0; i--) {
            const m = updated[i];
            if (m.kind === 'text' && m.role === 'assistant' && m.streaming) {
              updated[i] = { ...m, content: text };
              break;
            }
          }
          return updated;
        });
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'delta' && event.text) {
              fullText += event.text;
              updateStreamingText(fullText);
            }
            if (event.type === 'profile_proposal' && event.proposal_id && event.shown) {
              const card: CoachMessage = {
                kind: 'profile_proposal',
                status: 'pending',
                data: {
                  proposal_id: event.proposal_id,
                  rationale: event.rationale || '',
                  current: event.current,
                  // The server's own lines for the card (build 19).
                  shown: event.shown,
                  proposal: event.proposal,
                },
              };
              fullText = '';
              setMessages(prev => {
                const updated = [...prev];
                for (let i = updated.length - 1; i >= 0; i--) {
                  const m = updated[i];
                  if (m.kind === 'text' && m.role === 'assistant' && m.streaming) {
                    if (m.content.trim()) updated[i] = { ...m, streaming: false };
                    else updated.splice(i, 1);
                    break;
                  }
                }
                updated.push(card);
                updated.push({ kind: 'text', role: 'assistant', content: '', streaming: true });
                return updated;
              });
            }
            {
              // 'note_proposal' → the note card, placed like the other cards:
              // after the current text, with the coach's wrap-up beneath it.
              const note = noteProposalFromEvent(event);
              if (note) {
                fullText = '';
                setMessages(prev => {
                  const updated = [...prev];
                  for (let i = updated.length - 1; i >= 0; i--) {
                    const m = updated[i];
                    if (m.kind === 'text' && m.role === 'assistant' && m.streaming) {
                      if (m.content.trim()) updated[i] = { ...m, streaming: false };
                      else updated.splice(i, 1);
                      break;
                    }
                  }
                  updated.push({ kind: 'note_proposal', data: note });
                  updated.push({ kind: 'text', role: 'assistant', content: '', streaming: true });
                  return updated;
                });
              }
            }
            // The coach hid or showed a block: the day reads its blocks again.
            if (event.type === 'blocks_hidden') onDayChanged?.();
            const change = changeReceiptFromEvent(event);
            if (change) {
              // The change is already saved: refresh the day now. The receipt
              // lands after the current text; the coach's sentence about what
              // changed streams into a fresh bubble beneath it.
              onDayChanged?.();
              const card: CoachMessage = { kind: 'change', data: change };
              fullText = '';
              setMessages(prev => {
                const updated = [...prev];
                // Close the current streaming bubble (drop it if empty).
                for (let i = updated.length - 1; i >= 0; i--) {
                  const m = updated[i];
                  if (m.kind === 'text' && m.role === 'assistant' && m.streaming) {
                    if (m.content.trim()) updated[i] = { ...m, streaming: false };
                    else updated.splice(i, 1);
                    break;
                  }
                }
                updated.push(card);
                updated.push({ kind: 'text', role: 'assistant', content: '', streaming: true });
                return updated;
              });
            }
            if (event.type === 'done') {
              setMessages(prev => {
                const updated = [...prev];
                for (let i = updated.length - 1; i >= 0; i--) {
                  const m = updated[i];
                  if (m.kind === 'text' && m.role === 'assistant' && m.streaming) {
                    if (m.content.trim()) updated[i] = { ...m, streaming: false };
                    else updated.splice(i, 1);
                    break;
                  }
                }
                return updated;
              });
            }
          } catch { /* ignore malformed SSE line */ }
        }
      }
    } catch {
      setMessages(prev => [...prev, { kind: 'text', role: 'assistant', content: 'Failed to connect.' }]);
    }
    setIsLoading(false);
  }, [input, isLoading, messages, workoutId, onDayChanged]);

  // The page's question is sent as if typed, once per tap. The newest send
  // function is read from a ref so a re-render does not send it again.
  const sendRef = useRef(sendMessage);
  useEffect(() => { sendRef.current = sendMessage; }, [sendMessage]);
  const lastAsk = useRef<{ text: string } | null>(null);
  useEffect(() => {
    if (!ask || ask === lastAsk.current) return;
    lastAsk.current = ask;
    void sendRef.current(ask.text);
  }, [ask]);


  return (
    <div style={{ marginTop: 24, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
      <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--accent)', marginBottom: 12 }}>
        AI Coach
      </div>

      {/* Messages */}
      {messages.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16, maxHeight: 400, overflowY: 'auto' }}>
          {messages.map((m, i) => m.kind === 'profile_proposal' ? (
            <ProfileUpdateCard
              key={i}
              data={m.data}
              status={m.status}
              effect={m.effect}
              error={m.error}
              onResolve={(action, typed) => resolveProfileProposal(m.data.proposal_id, action, typed)}
            />
          ) : m.kind === 'note_proposal' ? (
            <NoteCardHost key={m.data.proposal_id} data={m.data} />
          ) : m.kind === 'text' ? (
            <div key={i} style={{
              alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
              maxWidth: '85%',
              background: m.role === 'user' ? 'var(--accent)' : 'var(--surface2)',
              color: m.role === 'user' ? 'white' : 'var(--text-dim)',
              padding: '10px 14px',
              borderRadius: m.role === 'user' ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
              fontSize: 14,
              lineHeight: 1.6,
            }}>
              <div dangerouslySetInnerHTML={{ __html: formatMarkdown(m.content || '...') }} />
            </div>
          ) : (
            <ChangeReceipt key={m.data.items[0]?.ai_edit_log_id ?? m.data.note_id ?? i} data={m.data} onChanged={onDayChanged} />
          ))}
          <div ref={messagesEndRef} />
        </div>
      )}

      {/* Input */}
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          type="text"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
          placeholder={workoutId
            ? "Ask about pacing, scaling — or tell me what to change"
            : "Ask about pacing, scaling, substitutions..."}
          style={{
            flex: 1, padding: '12px 14px', fontSize: 14,
            background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
            color: 'var(--text)', fontFamily: "'Outfit', sans-serif",
          }}
          disabled={isLoading}
        />
        <button
          onClick={sendMessage}
          disabled={isLoading || !input.trim()}
          style={{
            width: 44, height: 44, borderRadius: 8, border: 'none',
            background: 'var(--accent)', color: 'white', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            opacity: isLoading || !input.trim() ? 0.5 : 1,
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
        </button>
      </div>
      {/* The coach points members to this button "here in the chat". */}
      <HumanCoachButton />
    </div>
  );
}

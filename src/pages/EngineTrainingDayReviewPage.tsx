import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase, CHAT_ENDPOINT, getAuthHeaders } from '../lib/supabase';
import Nav from '../components/Nav';
import { formatMarkdown } from '../lib/formatMarkdown';
import {
  loadUserProgress,
  getProgramMapping,
  loadWorkoutForDay,
  getWorkoutSessionByDay,
  isPersonalBestSession,
  type EngineWorkoutSession,
} from '../lib/engineService';
import { buildEngineShareCardData } from '../lib/shareCard';
import ShareCardModal from '../components/competitionHistory/ShareCardModal';
import { ChevronLeft, Share2 } from 'lucide-react';
import type { ProfileProposalData } from '../components/ProfileUpdateCard';
import type { NoteProposalData } from '../components/CoachNoteCard';
import { NoteCardHost, ProfileCardHost } from '../components/CoachCards';
import HumanCoachButton from '../components/HumanCoachButton';
import { noteProposalFromEvent, profileProposalFromEvent } from '../lib/coachCards';
import { PACE_BY_FEEL_QUESTION } from '../../supabase/functions/_shared/engine-no-time-trial.ts';

/** "Pace this" pressed with no time trial on the machine and unit picked: the
 *  app's fixed answer, and the time-trial day it points to (EngineTrainingDayPage). */
interface PaceWithoutTrial { answer: string; trialDay: number | null }

interface CoachMessage {
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  /** A coach card in place of text (2026-11-24): this chat used to show
   *  neither, so a profile change or note the coach offered could not be
   *  saved from here. See lib/coachCards.ts. */
  card?: { kind: 'profile'; data: ProfileProposalData } | { kind: 'note'; data: NoteProposalData };
}

function CoachChat({ engineProgramDay, autoQuestion, modality, units, targetPace, screenTargets, paceWithoutTrial }: { engineProgramDay: number; autoQuestion?: string; modality?: string; units?: string; targetPace?: number | null; screenTargets?: string[] | null; paceWithoutTrial?: PaceWithoutTrial | null }) {
  const navigate = useNavigate();
  // With no time trial, "Pace this" is answered by the app, not the AI: the
  // question and the fixed answer open the chat, so a follow-up to the coach
  // carries both.
  const [messages, setMessages] = useState<CoachMessage[]>(() => paceWithoutTrial
    ? [{ role: 'user', content: 'How should I pace this?' }, { role: 'assistant', content: paceWithoutTrial.answer }]
    : []);
  // The two choices under the fixed answer, until one is taken or a question is typed.
  const [showTrialChoices, setShowTrialChoices] = useState(!!paceWithoutTrial);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const autoFiredRef = useRef(false);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = useCallback(async (questionArg?: string) => {
    const question = (questionArg ?? input).trim();
    if (!question || isLoading) return;

    const userMsg: CoachMessage = { role: 'user', content: question };
    setShowTrialChoices(false);
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setIsLoading(true);

    try {
      const resp = await fetch(CHAT_ENDPOINT, {
        method: 'POST',
        headers: await getAuthHeaders(),
        body: JSON.stringify({
          question,
          history: [...messages, userMsg].filter((m) => !m.card).map(({ role, content }) => ({ role, content })).slice(-10),
          // Sequence identity: the scoped position. (engine_program_day is
          // the legacy field name pre-refactor bundles used for catalog days;
          // this bundle sends only the sequence.)
          engine_sequence_position: engineProgramDay,
          engine_modality: modality,
          engine_units: units,
          // The app-computed target the athlete sees on screen — the coach
          // treats it as authoritative instead of re-deriving pace from the
          // raw baseline (which contradicted the UI).
          engine_target_pace: targetPace ?? undefined,
          // The Workout Details rows exactly as the day page shows them (2026-11-26):
          // the coach quotes these, part by part, and nothing else.
          engine_screen_targets: screenTargets && screenTargets.length > 0 ? screenTargets : undefined,
        }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        setMessages((prev) => [...prev, { role: 'assistant', content: err?.error || 'Failed to get response' }]);
        setIsLoading(false);
        return;
      }

      setMessages((prev) => [...prev, { role: 'assistant', content: '', streaming: true }]);
      const reader = resp.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';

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
              setMessages((prev) => {
                const updated = [...prev];
                updated[updated.length - 1] = { role: 'assistant', content: fullText, streaming: true };
                return updated;
              });
            }
            {
              // 'profile_proposal' / 'note_proposal' → a card after the current
              // text; the coach's wrap-up streams into a new bubble under it.
              const profile = profileProposalFromEvent(event);
              const note = noteProposalFromEvent(event);
              const card: CoachMessage['card'] = profile ? { kind: 'profile', data: profile } : note ? { kind: 'note', data: note } : undefined;
              if (card) {
                const closed = fullText;
                fullText = '';
                setMessages((prev) => {
                  const updated = [...prev];
                  const last = updated[updated.length - 1];
                  if (last && last.role === 'assistant' && last.streaming) {
                    if (closed.trim()) updated[updated.length - 1] = { role: 'assistant', content: closed };
                    else updated.pop();
                  }
                  updated.push({ role: 'assistant', content: '', card });
                  updated.push({ role: 'assistant', content: '', streaming: true });
                  return updated;
                });
              }
            }
            if (event.type === 'done') {
              setMessages((prev) => {
                const updated = [...prev];
                // An empty trailing bubble (nothing said after a card) is removed.
                if (fullText.trim()) updated[updated.length - 1] = { role: 'assistant', content: fullText };
                else if (updated[updated.length - 1]?.streaming) updated.pop();
                return updated;
              });
            }
          } catch {
            // ignore malformed SSE lines
          }
        }
      }
    } catch {
      setMessages((prev) => [...prev, { role: 'assistant', content: 'Failed to connect.' }]);
    }
    setIsLoading(false);
  }, [input, isLoading, messages, engineProgramDay, modality, units, targetPace, screenTargets]);

  // Quick-action entry (Warm-up / Pace this from the start page): auto-ask once.
  useEffect(() => {
    if (autoQuestion && !autoFiredRef.current) {
      autoFiredRef.current = true;
      sendMessage(autoQuestion);
    }
  }, [autoQuestion, sendMessage]);

  return (
    <div style={{ marginTop: 24, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
      <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--accent)', marginBottom: 12 }}>
        AI Coach
      </div>

      {messages.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16, maxHeight: 480, overflowY: 'auto' }}>
          {messages.map((m, i) => m.card ? (
            m.card.kind === 'profile'
              ? <ProfileCardHost key={m.card.data.proposal_id} data={m.card.data} />
              : <NoteCardHost key={m.card.data.proposal_id} data={m.card.data} />
          ) : (
            <div
              key={i}
              style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '85%',
                background: m.role === 'user' ? 'var(--accent)' : 'var(--surface2)',
                color: m.role === 'user' ? 'white' : 'var(--text-dim)',
                padding: '10px 14px',
                borderRadius: m.role === 'user' ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                fontSize: 14,
                lineHeight: 1.6,
              }}
            >
              <div dangerouslySetInnerHTML={{ __html: formatMarkdown(m.content || '…') }} />
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>
      )}

      {showTrialChoices && paceWithoutTrial && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
          {paceWithoutTrial.trialDay != null && (
            <button
              className="engine-btn engine-btn-primary"
              onClick={() => navigate(`/engine/training/${paceWithoutTrial.trialDay}`)}
              style={{ flex: 1, minWidth: 180 }}
            >
              Do the time trial (Day {paceWithoutTrial.trialDay})
            </button>
          )}
          <button
            className="engine-btn engine-btn-secondary"
            onClick={() => sendMessage(PACE_BY_FEEL_QUESTION)}
            disabled={isLoading}
            style={{ flex: 1, minWidth: 180, color: '#ffffff' }}
          >
            Pace today by feel
          </button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
          placeholder="Ask about pacing, the day type, recent sessions…"
          style={{
            flex: 1,
            padding: '12px 14px',
            fontSize: 14,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            color: 'var(--text)',
            fontFamily: "'Outfit', sans-serif",
          }}
          disabled={isLoading}
        />
        <button
          onClick={() => sendMessage()}
          disabled={isLoading || !input.trim()}
          style={{
            width: 44,
            height: 44,
            borderRadius: 8,
            border: 'none',
            background: 'var(--accent)',
            color: 'white',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: isLoading || !input.trim() ? 0.5 : 1,
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="22" y1="2" x2="11" y2="13" />
            <polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
        </button>
      </div>
      {/* The coach points members to this button "here in the chat". */}
      <HumanCoachButton />
    </div>
  );
}

export default function EngineTrainingDayReviewPage({ session: _session }: { session: Session }) {
  const { dayNumber } = useParams<{ dayNumber: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = location.state as { autoQuestion?: string; modality?: string; units?: string; targetPace?: number | null; screenTargets?: string[] | null; paceWithoutTrial?: PaceWithoutTrial | null } | null;
  const autoQuestion = navState?.autoQuestion;
  const selectedModality = navState?.modality;
  const selectedUnits = navState?.units;
  const targetPace = navState?.targetPace ?? null;
  const screenTargets = navState?.screenTargets ?? null;
  const [navOpen, setNavOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [programVersion, setProgramVersion] = useState<string | null>(null);
  const [dayTypeName, setDayTypeName] = useState<string>('');
  const [completedSession, setCompletedSession] = useState<EngineWorkoutSession | null>(null);
  const [completedIsPR, setCompletedIsPR] = useState(false);
  const [showShare, setShowShare] = useState(false);

  const programDay = Number(dayNumber);

  useEffect(() => {
    (async () => {
      try {
        const progress = await loadUserProgress();
        const version = progress?.engine_program_version || null;
        setProgramVersion(version);
        if (!version) {
          setLoading(false);
          return;
        }

        const mapping = await getProgramMapping(version);
        const entry = mapping.find((m) => m.program_sequence_order === programDay);
        if (!entry) {
          setLoading(false);
          return;
        }

        const w = await loadWorkoutForDay(entry.engine_workout_day_number);

        if (w?.day_type) {
          const { data: dt } = await supabase
            .from('engine_day_types')
            .select('name')
            .eq('id', w.day_type)
            .maybeSingle();
          setDayTypeName(dt?.name || w.day_type);
        }

        // A completed session for this day (if any) → enable re-sharing its card.
        const s = await getWorkoutSessionByDay(programDay).catch(() => null);
        if (s?.completed && s.total_output != null && s.day_type !== 'time_trial') {
          setCompletedSession(s);
          setCompletedIsPR(await isPersonalBestSession(s).catch(() => false));
        }
      } finally {
        setLoading(false);
      }
    })();
  }, [programDay]);

  if (!Number.isFinite(programDay) || programDay <= 0) {
    return (
      <div className="app-layout">
        <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
        <div className="main-content">
          <header className="page-header">
            <button className="menu-btn" onClick={() => navigate('/engine')}>
              <ChevronLeft size={20} />
            </button>
            <h1>Coach</h1>
          </header>
          <div className="page-body">
            <p style={{ color: 'var(--text-dim)' }}>Invalid day.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => navigate(`/engine/training/${programDay}`)}>
            <ChevronLeft size={20} />
          </button>
          <h1>Coach</h1>
        </header>
        <div className="page-body">
          <div style={{ maxWidth: 720, margin: '0 auto' }}>
            {loading ? (
              <div className="page-loading">
                <div className="loading-pulse" />
              </div>
            ) : !programVersion ? (
              <p style={{ color: 'var(--text-dim)' }}>
                You don't have an active Engine program. Start one from the{' '}
                <button
                  onClick={() => navigate('/engine')}
                  style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', padding: 0, fontSize: 'inherit' }}
                >
                  Engine dashboard
                </button>
                .
              </p>
            ) : (
              <>
                {/* The header's back arrow is hidden at phone width, which left
                    this page with no way back but the tab bar (2026-12-11). */}
                <button
                  type="button"
                  className="engine-btn engine-btn-secondary engine-btn-sm"
                  onClick={() => navigate(`/engine/training/${programDay}`)}
                  style={{ marginBottom: 12 }}
                >
                  <ChevronLeft size={16} /> Back to Day {programDay}
                </button>
                <div className="settings-card">
                  <h2 className="settings-card-title" style={{ marginBottom: 4 }}>
                    Day {programDay}
                    {dayTypeName ? ` — ${dayTypeName.replace(/_/g, ' ')}` : ''}
                  </h2>
                  <p style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 4 }}>
                    Ask the coach about pacing, the day type's purpose, how this session fits your recent training, or what's coming next.
                  </p>
                  {completedSession && (
                    <button
                      className="engine-btn engine-btn-secondary"
                      onClick={() => setShowShare(true)}
                      style={{ marginTop: 12 }}
                    >
                      <Share2 size={16} /> Share this session
                    </button>
                  )}
                </div>

                <CoachChat engineProgramDay={programDay} autoQuestion={autoQuestion} modality={selectedModality} units={selectedUnits} targetPace={targetPace} screenTargets={screenTargets} paceWithoutTrial={navState?.paceWithoutTrial ?? null} />
              </>
            )}
          </div>
        </div>
      </div>

      {showShare && completedSession && (
        <ShareCardModal
          data={buildEngineShareCardData(completedSession, {
            dayTypeLabel: dayTypeName || completedSession.day_type || 'Engine',
            isPR: completedIsPR,
          })}
          cacheId={completedSession.id}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import Nav from '../components/Nav';
import ProgramSelection from '../components/engine/ProgramSelection';
import EngineSetup from '../components/engine/EngineSetup';
import EnginePaywall from '../components/engine/EnginePaywall';
import { saveEngineGoal } from '../lib/engineService';
import { supabase } from '../lib/supabase';
// ONE WORKING, ON THE SERVER (stage 3d, 2026-12-16): the tiles, the ticks,
// each day's status, each month's percent and whether Start is locked come
// from the engine-dashboard function. This page draws them. It reads no
// table and adds nothing up.
import type { DashboardAnswer } from '../../supabase/functions/_shared/engine-dashboard-answer.ts';
import { GOAL_BOX_MAX_CHARS } from '../lib/profileFormRules';
import { useEntitlements } from '../hooks/useEntitlements';
import CoachNotesBox from '../components/CoachNotesBox';
import { loadCoachNotes, type CoachNote } from '../lib/coachNotes';
import { noteReadBy } from '../../supabase/functions/_shared/note-readers.ts';
import { ChevronLeft, ChevronRight, Lock, Check, Play, Settings, BarChart3, Calendar, Trophy, Target } from 'lucide-react';

// ── Helpers ──────────────────────────────────────────────────────────

function dayTypeBadge(dayType: string): string {
  switch (dayType) {
    case 'endurance': case 'endurance_long': case 'interval': case 'max_aerobic_power': case 'hybrid_aerobic':
      return 'engine-badge--endurance';
    case 'threshold': case 'threshold_stepped': case 'anaerobic': case 'descending_devour': case 'ascending':
      return 'engine-badge--strength';
    case 'polarized': case 'flux': case 'flux_stages': case 'rocket_races_a': case 'rocket_races_b': case 'afterburner':
      return 'engine-badge--power';
    case 'time_trial': case 'devour': case 'ascending_devour': case 'infinity': case 'towers': case 'synthesis': case 'atomic': case 'hybrid_anaerobic':
      return 'engine-badge--hypertrophy';
    default:
      return 'engine-badge--default';
  }
}

/** What the engine-dashboard function answers. */
interface EngineDashboard {
  program_version: string | null;
  goal: string | null;
  ai_sequencing: boolean;
  dashboard?: DashboardAnswer;
}

// ── Component ────────────────────────────────────────────────────────

export default function EngineDashboardPage({ session }: { session: Session }) {
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  // A failed load shows only the warning: no figure the server did not give.
  const [loadError, setLoadError] = useState(false);
  // The server's answer: the member's program, goal, and the finished
  // dashboard. Days trained is every completed Engine session, any program,
  // time trials included (founder, 2026-12-12); the server counts it.
  const [progress, setProgress] = useState<EngineDashboard | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [showSwitcher, setShowSwitcher] = useState(false);
  // Goal row: one quiet line between the stat tiles and Start. Tap to edit
  // inline; blank clears. The sequencer + chat read engine_goal — unset means
  // they behave exactly as before the feature existed.
  const [goalEditing, setGoalEditing] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const [goalSaving, setGoalSaving] = useState(false);
  // Notes saved for the coach (2026-11-24). The coach can save one in any
  // chat and the Engine reads them when it picks sessions, but the only
  // screen that listed them was the AI Programming page: an Engine-only
  // member could never see or remove one. Listed here, with delete; shown
  // only when there are any.
  const [coachNotes, setCoachNotes] = useState<CoachNote[]>([]);
  const [notesOpen, setNotesOpen] = useState(false);
  useEffect(() => { loadCoachNotes().then(setCoachNotes).catch(() => {}); }, []);
  const { hasFeature, hasEngineAccess, isAdmin, loading: entLoading } = useEntitlements(session.user.id);

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    const { data, error } = await supabase.functions.invoke('engine-dashboard', { body: {} });
    if (error || !data || data.error) setLoadError(true);
    else setProgress(data as EngineDashboard);
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, [session.user.id]);

  // ── No subscription → show paywall ──

  const hasAccess = hasEngineAccess;

  if (entLoading) {
    return (
      <div className="app-layout">
        <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
        <div className="main-content">
          <div className="page-loading"><div className="loading-pulse" /></div>
        </div>
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <div className="app-layout">
        <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
        <div className="main-content">
          <header className="page-header">
            <button className="menu-btn" onClick={() => setNavOpen(true)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
            </button>
            <h1>Engine</h1>
          </header>
          <EnginePaywall hasFeature={hasFeature} />
        </div>
      </div>
    );
  }

  // ── No program version → first-visit setup: the choice between a track
  // and the Engine building the days, then Day 1 (EngineSetup). ──

  if (!loading && !loadError && (!progress || !progress.program_version)) {
    return (
      <div className="app-layout">
        <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
        <div className="main-content">
          <header className="page-header">
            <button className="menu-btn" onClick={() => setNavOpen(true)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
            </button>
            <h1>Engine</h1>
          </header>
          <EngineSetup onDone={(_program, day) => { if (day != null) navigate(`/engine/training/${day}`); else load(); }} />
        </div>
      </div>
    );
  }

  // ── Program switcher view ──

  if (showSwitcher) {
    return (
      <div className="app-layout">
        <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
        <div className="main-content">
          <header className="page-header">
            <button className="menu-btn" onClick={() => setShowSwitcher(false)}>
              <ChevronLeft size={20} />
            </button>
            <h1>Engine</h1>
          </header>
          <ProgramSelection
            currentProgram={progress?.program_version ?? undefined}
            onSelected={() => { setShowSwitcher(false); load(); }}
          />
        </div>
      </div>
    );
  }

  // ── What is drawn ──

  const dash = progress?.dashboard ?? null;
  const months = dash?.months ?? [];
  const openMonth = selectedMonth != null ? (months.find((m) => m.month === selectedMonth) ?? null) : null;

  // ── Render ──

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1 style={{ flex: 1, textAlign: 'center' }}>Engine</h1>
          <button
            className="menu-btn engine-settings-btn"
            onClick={() => setShowSwitcher(true)}
            title="Program settings"
          >
            <Settings size={20} />
          </button>
        </header>

        {loading ? (
          <div className="page-loading"><div className="loading-pulse" /></div>
        ) : loadError || !dash ? (
          <div className="engine-page">
            <div className="engine-section">
              <div className="engine-card" style={{ padding: 14, marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>We couldn't load your Engine progress.</span>
                <button type="button" className="engine-btn engine-btn-secondary" onClick={() => load()}>Try again</button>
              </div>
            </div>
          </div>
        ) : selectedMonth != null ? (
          /* ──────── Month View ──────── */
          <div className="engine-page">
            <div className="engine-section">
              {/* Month header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button
                  className="engine-btn engine-btn-secondary engine-btn-sm"
                  onClick={() => setSelectedMonth(null)}
                >
                  <ChevronLeft size={16} /> Back
                </button>
                <h2 className="engine-header" style={{ flex: 1 }}>Month {selectedMonth}</h2>
                <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>
                  {openMonth?.detail_line}
                </span>
              </div>

              {/* Month progress */}
              <div className="engine-progress">
                <div className="engine-progress-bar">
                  <div
                    className="engine-progress-fill"
                    style={{ width: `${openMonth?.bar ?? 0}%` }}
                  />
                </div>
              </div>

              {/* Day list */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {(openMonth?.days ?? []).map((day) => {
                  const status = day.status;
                  const isLocked = status === 'locked';

                  return (
                    <button
                      // Keyed by position: a catalog day can be served at more than
                      // one position (VO2max, Hyrox), and rows keyed by it were left
                      // behind when another month was opened.
                      key={day.position}
                      className="engine-exercise"
                      onClick={() => !isLocked && navigate(`/engine/training/${day.position}`)}
                      disabled={isLocked}
                      style={{
                        alignItems: 'flex-start',
                        opacity: isLocked ? 0.4 : 1,
                        cursor: isLocked ? 'not-allowed' : 'pointer',
                        color: 'var(--text)',
                        border: status === 'current' ? '1px solid var(--accent)' : '1px solid transparent',
                        background: status === 'current' ? 'var(--accent-glow)' : 'transparent',
                      }}
                    >
                      {/* Status icon */}
                      <span style={{
                        width: 28,
                        height: 28,
                        borderRadius: 6,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        fontSize: 12,
                        fontWeight: 700,
                        background: status === 'completed' ? 'rgba(34,197,94,.15)' : status === 'current' ? 'var(--accent)' : 'var(--surface2)',
                        color: status === 'completed' ? '#4ade80' : status === 'current' ? 'white' : 'var(--text-muted)',
                      }}>
                        {status === 'completed' ? <Check size={14} /> : status === 'locked' ? <Lock size={12} /> : day.position}
                      </span>

                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="engine-exercise-name" style={{ minWidth: 0 }}>Day {day.position}</span>
                          <span className={'engine-badge ' + dayTypeBadge(day.day_type)} style={{ minWidth: 0 }}>
                            {day.day_type.replace(/_/g, ' ')}
                          </span>
                          <span className="engine-exercise-detail" style={{ minWidth: 0 }}>{day.minutes}</span>
                          {status === 'current' && (
                            <Play size={16} color="var(--accent)" style={{ flexShrink: 0 }} />
                          )}
                        </span>
                        {/* Structure line — the month list doubles as the
                            "what's coming" view, so each day states its
                            rounds / work / rest without being opened. */}
                        {(() => {
                          const compact = day.structure;
                          return compact ? (
                            <span style={{ display: 'block', marginTop: 4, fontFamily: "'JetBrains Mono', monospace", fontSize: 12.5, color: 'var(--text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {compact}
                            </span>
                          ) : null;
                        })()}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          /* ──────── Overview ──────── */
          <div className="engine-page">
            <div className="engine-section">
              {/* The "Overall Progress" bar is gone (2026-12-11): against the whole
                  program it read "0% · 432 days" for the first sessions and about
                  5% after a month. The count below and each month's own bar say
                  the same at a scale where progress shows. */}
              {/* Stats */}
              <div className="engine-grid">
                <div className="engine-stat">
                  <div className="engine-stat-value">{dash.current_day}</div>
                  <div className="engine-stat-label">Current Day</div>
                </div>
                <div className="engine-stat">
                  <div className="engine-stat-value">{dash.days_trained}</div>
                  <div className="engine-stat-label">Days trained</div>
                </div>
              </div>

              {/* Goal row — one quiet line, never a fifth red bar. Unset copy
                  doubles as the sequencer's announcement to existing users. */}
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setGoalDraft(progress?.goal ?? '');
                    setGoalEditing(v => !v);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '2px 4px', background: 'none', border: 'none', fontFamily: 'inherit', fontSize: 14, textAlign: 'left', cursor: 'pointer', color: progress?.goal ? 'var(--text)' : 'var(--text-muted)' }}
                >
                  <Target size={17} style={{ flex: 'none', color: progress?.goal ? 'var(--accent)' : 'currentColor' }} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {progress?.goal || 'Set a goal — your AI sequencer will train toward it'}
                  </span>
                  <span style={{ flex: 'none', color: 'var(--text-muted)', fontSize: 13 }}>{progress?.goal ? '✎' : '→'}</span>
                </button>
                {goalEditing && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 2px 4px' }}>
                    <textarea
                      className="lift-input"
                      rows={2}
                      maxLength={GOAL_BOX_MAX_CHARS}
                      placeholder='e.g. "Row a 10k under 40:00" · "Sub-20 5k" · "Improve my mile"'
                      value={goalDraft}
                      onChange={e => setGoalDraft(e.target.value)}
                      style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', textAlign: 'left', fontSize: 14 }}
                    />
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Your AI sequencer weighs upcoming days toward this. General is fine — specific is better. Leave blank any time.
                    </div>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="engine-btn engine-btn-secondary engine-btn-sm"
                        disabled={goalSaving}
                        onClick={async () => {
                          setGoalSaving(true);
                          try {
                            // A blank save CLEARS the Engine goal (2026-11-23):
                            // the line above says "Leave blank any time", and a
                            // blank save used to be skipped while this screen
                            // showed the goal gone. Only the Engine's goal
                            // is cleared: the profile's goal is a separate
                            // goal (2026-12-17) and is not touched from here.
                            await saveEngineGoal(goalDraft, { allowClear: true });
                            setProgress(p => (p ? { ...p, goal: goalDraft.trim() || null } : p));
                            setGoalEditing(false);
                          } catch {
                            // leave the editor open; user can retry
                          }
                          setGoalSaving(false);
                        }}
                      >
                        {goalSaving ? 'Saving…' : 'Save Goal'}
                      </button>
                      <button type="button" onClick={() => setGoalEditing(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontFamily: 'inherit', fontSize: 13, cursor: 'pointer' }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {coachNotes.length > 0 && (
                <div style={{ padding: '0 4px' }}>
                  <button type="button" onClick={() => setNotesOpen((o) => !o)} aria-expanded={notesOpen}
                    style={{ background: 'none', border: 'none', padding: 0, fontFamily: 'inherit', fontSize: 13, color: 'var(--text-dim)', cursor: 'pointer' }}>
                    {coachNotes.length} note{coachNotes.length === 1 ? '' : 's'} for your coach {notesOpen ? '▴' : '›'}
                  </button>
                  {notesOpen && (
                    <>
                      <CoachNotesBox compact notes={coachNotes} programId={null} weekNum={null} onChange={setCoachNotes} />
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.5 }}>
                        {/* True for THIS member (note-readers.ts): the Engine reads
                            notes only with AI Sequencing on. The line here used to
                            say "The Engine reads these" to everyone. */}
                        {noteReadBy({ hasProgramming: hasFeature('programming'), hasEngine: true, aiSequencing: progress?.ai_sequencing === true })}{' '}
                        Remove one with ✕ when it no longer applies.
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Start button — locked when the pointer sits in a month beyond entitlement */}
              {dash.start.locked ? (
                <div
                  className="engine-card"
                  style={{ width: '100%', textAlign: 'center', padding: '16px 20px', borderStyle: 'dashed' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontWeight: 700 }}>
                    <Lock size={16} /> {dash.start.title}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 6 }}>
                    {dash.start.note}
                  </div>
                </div>
              ) : (
                <button
                  className="engine-btn engine-btn-primary"
                  onClick={() => navigate(`/engine/training/${dash.current_day}`)}
                  style={{ width: '100%' }}
                >
                  <Play size={18} /> Start Day {dash.current_day}
                </button>
              )}

              {/* Analytics button */}
              <button
                className="engine-btn engine-btn-primary"
                onClick={() => navigate('/engine/analytics')}
                style={{ width: '100%' }}
              >
                <BarChart3 size={18} /> Engine Analytics
              </button>

              {/* Leaderboard button — admin-gated for Tier-1 testing */}
              {isAdmin && (
                <button
                  className="engine-btn engine-btn-primary"
                  onClick={() => navigate('/engine/leaderboard')}
                  style={{ width: '100%' }}
                >
                  <Trophy size={18} /> Leaderboard
                </button>
              )}

              {/* Training Log button */}
              <button
                className="engine-btn engine-btn-primary"
                onClick={() => navigate('/training-log')}
                style={{ width: '100%' }}
              >
                <Calendar size={18} /> Training Log
              </button>

              <hr className="engine-divider" />

              {/* Month grid */}
              <h3 className="engine-header">Months</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10 }}>
                {months.map((card) => {
                  const m = card.month;
                  // Only unlocked months are listed, so no card is locked.
                  const isLocked = false;
                  const isCurrent = card.current;
                  const isComplete = card.complete;

                  return (
                    <button
                      key={m}
                      className="engine-card"
                      onClick={() => !isLocked && setSelectedMonth(m)}
                      disabled={isLocked}
                      style={{
                        cursor: isLocked ? 'not-allowed' : 'pointer',
                        textAlign: 'left',
                        transition: 'all .2s',
                        color: 'var(--text)',
                        background: isLocked ? 'var(--bg)' : undefined,
                        borderColor: isCurrent
                          ? 'var(--accent)'
                          : isComplete
                            ? 'rgba(34,197,94,.3)'
                            : isLocked
                              ? 'var(--border)'
                              : undefined,
                        borderStyle: isLocked ? 'dashed' : undefined,
                        boxShadow: isCurrent ? '0 0 20px var(--accent-glow)' : undefined,
                        padding: '14px 16px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isLocked ? 0 : 8 }}>
                        <span style={{
                          fontSize: 14,
                          fontWeight: 700,
                          color: isLocked ? 'var(--text-muted)' : undefined,
                        }}>
                          Month {m}
                        </span>
                        {isLocked && <Lock size={14} color="var(--text-dim)" />}
                        {isComplete && <Check size={14} color="#4ade80" />}
                      </div>
                      {!isLocked && (
                        <>
                          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 6 }}>
                            {card.line}
                          </div>
                          <div className="engine-progress-bar" style={{ height: 4 }}>
                            <div
                              className="engine-progress-fill"
                              style={{
                                width: `${card.bar}%`,
                                background: isComplete ? '#4ade80' : undefined,
                              }}
                            />
                          </div>
                          {/* The card is the only door to a month's day list, so it
                              has to read as tappable — a bare progress bar didn't
                              (a user asked the Coach how to see upcoming days). */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 2, marginTop: 10, fontSize: 12, fontWeight: 600, color: 'var(--accent)' }}>
                            View days <ChevronRight size={14} />
                          </div>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

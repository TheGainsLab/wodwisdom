import { useEffect, useState } from 'react';
import { Zap, Activity, Shuffle, Loader2, Check, RotateCcw, Target } from 'lucide-react';
import {
  loadProgramOptions,
  saveEngineGoal,
  saveProgramVersion,
  switchProgram,
  restartProgram,
  type ProgramOption,
} from '../../lib/engineService';
import { goalToSaveOnProgramPick } from '../../lib/engineGoalRules';
import { GOAL_BOX_MAX_CHARS } from '../../lib/profileFormRules';

interface Props {
  /** Called after a program is saved; at a first choice, with the day the server started it on. */
  onSelected: (version: string, day: number | null) => void;
  /** If set, this is a switch (not initial pick) — shows confirmation. */
  currentProgram?: string | null;
  /** Set by the Engine setup when a new subscriber chose to follow a track:
   *  every track is listed, no goal is asked (a track does not read the
   *  goal), and the pick turns the sequencer off. */
  trackSetup?: boolean;
  /** Shown as a Back link above the title when set. */
  onBack?: () => void;
}

function programIcon(id: string) {
  if (id.includes('varied')) return <Shuffle size={20} color="var(--text-dim)" />;
  if (id.includes('5day')) return <Zap size={20} color="var(--accent)" />;
  return <Activity size={20} color="var(--text-dim)" />;
}

/** The three main cadences — the only choices while the sequencer is on. */

export default function ProgramSelection({ onSelected, currentProgram, trackSetup = false, onBack }: Props) {
  const [programs, setPrograms] = useState<ProgramOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  // Optional conditioning goal, saved alongside the program pick. Pre-filled
  // in switcher mode — a program change is the natural goal-review moment.
  const [goal, setGoal] = useState('');
  // Did the member edit the goal box in THIS screen? (2026-11-23) The box is
  // pre-filled with the goal as it was when the screen opened; writing that
  // back on every pick overwrote a goal changed since (profile, dashboard or
  // the coach's card). Only an edit made here is saved.
  const [goalEdited, setGoalEdited] = useState(false);
  // Founder rule (2026-11-12): tracks give way to sequencing. With the
  // sequencer ON (the default for every new subscriber) the only choice is
  // days per week — 3, 4 or 5 — and a switch keeps the athlete's month and
  // week. With it OFF (Settings opt-out) the full track list shows.
  const [sequencing, setSequencing] = useState(false);
  const isSwitching = currentProgram != null;
  // The programs behind the days-a-week choices: the server's list.
  const [cadenceIds, setCadenceIds] = useState<string[]>([]);
  // Said to the member: a save that failed, or a goal that was not saved with the program.
  const [problem, setProblem] = useState<{ text: string; then?: () => void } | null>(null);

  const restart = async () => {
    if (!currentProgram) return;
    setSaving(true);
    try {
      await restartProgram(currentProgram);
      onSelected(currentProgram, null);
    } catch {
      // user can retry
    }
    setSaving(false);
    setConfirmRestart(false);
  };

  useEffect(() => {
    // The programs, which is the member's and which is recommended: the server's list.
    loadProgramOptions()
      .then((o) => { setPrograms(o.programs); setCadenceIds(o.cadences.map((c) => c.program_id)); setGoal(o.engine_goal); setSequencing(!trackSetup && o.engine_ai_sequencing); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const select = async (programId: string) => {
    // If switching and user hasn't confirmed yet, show confirmation
    if (isSwitching && confirmId !== programId) {
      setConfirmId(programId);
      return;
    }

    setSaving(true);
    try {
      let day: number | null = null;
      if (isSwitching) {
        await switchProgram(programId);
      } else {
        // A track pick at setup always means the sequencer is off.
        day = (await saveProgramVersion(programId, trackSetup ? false : undefined)).day;
      }
      // The goal riding along never blocks the program pick, and a goal that
      // was not saved is said. Untouched box = no goal write at all (see goalEdited above).
      const goalToSave = trackSetup ? null : goalToSaveOnProgramPick(goal, goalEdited);
      const goalSaved = goalToSave == null ? true : await saveEngineGoal(goalToSave).then(() => true, () => false);
      if (goalSaved) onSelected(programId, day);
      else setProblem({ text: 'Your program is set. Your goal could not be saved: add it from the Engine page.', then: () => onSelected(programId, day) });
    } catch (e) {
      setProblem({ text: e instanceof Error && e.message ? e.message : 'That could not be saved. Please try again.' });
    }
    setSaving(false);
    setConfirmId(null);
  };

  if (problem) {
    return (
      <div className="engine-page" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
        <div className="engine-card" style={{ maxWidth: 560, width: '100%' }}>
          <div className="engine-section">
            <p style={{ fontSize: 14, lineHeight: 1.6 }}>{problem.text}</p>
            <button className="engine-btn engine-btn-primary" onClick={() => { const next = problem.then; setProblem(null); next?.(); }}>
              {problem.then ? 'Continue' : 'Back'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="engine-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Loader2 size={24} className="spin" style={{ color: 'var(--text-dim)' }} />
      </div>
    );
  }

  return (
    <div className="engine-page" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
      <div className="engine-card" style={{ maxWidth: 560, width: '100%' }}>
        <div className="engine-section">
          {onBack && (
            <button type="button" onClick={onBack} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--text-muted)', fontSize: 13, cursor: 'pointer', textAlign: 'left' }}>
              Back
            </button>
          )}
          <h2 className="engine-header">
            {trackSetup ? 'Choose your track' : sequencing ? 'Days per week' : isSwitching ? 'Switch Program' : 'Choose Your Program'}
          </h2>
          <p className="engine-subheader">
            {trackSetup
              ? 'Pick the written program you will follow, day by day. You can change track at any time.'
              : sequencing
              ? 'The Engine chooses your days; you choose how many. Change it any time — you keep your month and week.'
              : isSwitching
                ? 'Select a new program variant. You\'ll pick up where you left off — completed workouts and unlocked months carry over.'
                : 'Select the training program that fits your schedule. You can change this later.'}
          </p>
          <hr className="engine-divider" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {(sequencing
              ? programs.filter((p) => cadenceIds.includes(p.id)).sort((a, b) => a.days_per_week - b.days_per_week)
              : programs
            ).map((prog) => {
              const isCurrent = prog.current;
              const isConfirming = confirmId === prog.id;

              return (
                <button
                  key={prog.id}
                  className="engine-card"
                  onClick={() => !isCurrent && select(prog.id)}
                  disabled={saving || isCurrent}
                  style={{
                    cursor: isCurrent ? 'default' : 'pointer',
                    textAlign: 'left',
                    transition: 'all .2s',
                    borderColor: isCurrent ? 'var(--accent)' : isConfirming ? '#facc15' : undefined,
                    opacity: isCurrent ? 0.7 : 1,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    {programIcon(prog.id)}
                    <span style={{ fontSize: 16, fontWeight: 700, flex: 1, color: '#ffffff' }}>
                      {sequencing ? `${prog.days_per_week} days a week` : prog.name}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                      {sequencing ? prog.name : `${prog.days_per_week}x/week`}
                    </span>
                  </div>
                  <p style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.6, marginBottom: 8 }}>
                    {prog.description}
                  </p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="engine-badge engine-badge--default">
                      {prog.total_days} days
                    </span>
                    {isCurrent && (
                      <span className="engine-badge engine-badge--endurance" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Check size={12} /> Current
                      </span>
                    )}
                    {prog.recommended && (
                      <span className="engine-badge engine-badge--strength">Recommended</span>
                    )}
                  </div>

                  {isConfirming && (
                    <div style={{
                      marginTop: 12,
                      padding: '10px 12px',
                      background: 'rgba(250,204,21,.08)',
                      borderRadius: 8,
                      fontSize: 13,
                      lineHeight: 1.5,
                      color: 'var(--text)',
                    }}>
                      Your current week ends here. Next week you pick up where
                      you are — same month, same week — on the new schedule.
                      Earlier months are credited, not repeated. Completed
                      workouts and unlocked months are kept; switch back anytime.
                      <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                        <button
                          className="engine-btn engine-btn-primary engine-btn-sm"
                          onClick={(e) => { e.stopPropagation(); select(prog.id); }}
                          disabled={saving}
                          style={{ fontSize: 13 }}
                        >
                          {saving ? <Loader2 size={14} className="spin" /> : 'Confirm Switch'}
                        </button>
                        <button
                          className="engine-btn engine-btn-secondary engine-btn-sm"
                          onClick={(e) => { e.stopPropagation(); setConfirmId(null); }}
                          style={{ fontSize: 13 }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
          {sequencing && (
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 10, lineHeight: 1.5 }}>
              Want a specific track instead? Turn off &ldquo;Let the Engine choose my days&rdquo; in Settings and the track list appears here.
            </p>
          )}

          {/* Optional goal — saved with the program pick (shared with AI
              Programming). The AI sequencer weighs upcoming days toward it
              once it engages (from month two); blank changes nothing. Not
              shown when setup is picking a track: a track does not read it. */}
          {!trackSetup && <hr className="engine-divider" />}
          {!trackSetup && <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>
              <Target size={16} style={{ color: 'var(--accent)' }} /> What are you working toward? <span style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: 12 }}>(optional)</span>
            </div>
            <textarea
              className="lift-input"
              rows={2}
              maxLength={GOAL_BOX_MAX_CHARS}
              placeholder='e.g. "Row a 10k under 40:00" · "Sub-20 5k" · "Improve my mile"'
              value={goal}
              onChange={(e) => { setGoal(e.target.value); setGoalEdited(true); }}
              style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', textAlign: 'left', fontSize: 14 }}
            />
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              As you train, the AI starts personalizing your upcoming days — this is what it aims at. Saved when you pick a program; edit any time from the dashboard.
            </div>
          </div>}

          {/* Restart current program — the "start over" affordance users kept
              asking the AI Coach for. Archive semantics: history and PRs are
              kept; program progress and pacing calibration reset. */}
          {isSwitching && (
            <>
              <hr className="engine-divider" />
              {!confirmRestart ? (
                <button
                  className="engine-btn engine-btn-secondary"
                  onClick={() => setConfirmRestart(true)}
                  disabled={saving}
                  style={{ width: '100%', color: '#ffffff' }}
                >
                  <RotateCcw size={16} /> Restart current program from Day 1
                </button>
              ) : (
                <div style={{
                  padding: '12px 14px',
                  background: 'rgba(250,204,21,.08)',
                  border: '1px solid rgba(250,204,21,.35)',
                  borderRadius: 8,
                  fontSize: 13,
                  lineHeight: 1.6,
                  color: 'var(--text)',
                }}>
                  <strong>Start over from Day 1?</strong> Your completed days
                  and pacing calibration are archived — Day 1's time trial sets
                  a fresh baseline, and the program treats you like a new
                  athlete. Your training history, PRs, and analytics are kept.
                  Unlocked months are not affected.
                  <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                    <button
                      className="engine-btn engine-btn-primary engine-btn-sm"
                      onClick={restart}
                      disabled={saving}
                      style={{ fontSize: 13 }}
                    >
                      {saving ? <Loader2 size={14} className="spin" /> : 'Yes, restart from Day 1'}
                    </button>
                    <button
                      className="engine-btn engine-btn-secondary engine-btn-sm"
                      onClick={() => setConfirmRestart(false)}
                      disabled={saving}
                      style={{ fontSize: 13 }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

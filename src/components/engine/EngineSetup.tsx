import { useEffect, useState } from 'react';
import { ListChecks, Loader2, Play, Sparkles, Target } from 'lucide-react';
import {
  loadProgramOptions,
  startEngineByDays,
  type ProgramOptions,
} from '../../lib/engineService';
import ProgramSelection from './ProgramSelection';
import { GOAL_BOX_MAX_CHARS } from '../../lib/profileFormRules';

/**
 * EngineSetup — the first-visit flow for a new Engine subscriber.
 *
 * The first screen is a choice between the two ways to train (founder,
 * 2026-12-14). The choice was always in the app but setup hid it: every new
 * subscriber was put on the sequencer, and two cancelled within minutes. One
 * could not find the Hyrox track. One typed "no anaerobic intervals" as a
 * goal and met a time trial and an anaerobic day, because nothing had said
 * month one is an assessment.
 *
 *  1. The choice. "Follow a track" first, "Let the Engine build my days"
 *     second, neither chosen for them. The second says month one is an
 *     assessment, before it is chosen. Under both: you can switch any time.
 *  2a. A track: the list of every track (ProgramSelection). No goal is
 *     asked: a track does not read it. The pick turns the sequencer off.
 *  2b. The Engine builds the days: days per week (3 / 4 / 5 → the main_*
 *     program of that cadence) and the Engine's own free-text goal
 *     (saved by the server; it is separate from the profile's goal since
 *     2026-12-17 and neither is copied into the other). Start Day 1 saves the
 *     program (position 1), turns the sequencer on and saves the goal.
 */

interface Props {
  /** Called after the program + goal are saved; receives the program id and the day the server started it on. */
  onDone: (programId: string, day: number | null) => void;
}

export default function EngineSetup({ onDone }: Props) {
  // The days-a-week choices and the program behind each: the server's list.
  const [cadenceOptions, setCadenceOptions] = useState<ProgramOptions['cadences']>([]);
  // The program is set but the goal was not saved: said before moving on.
  const [goalProblem, setGoalProblem] = useState<{ text: string; programId: string; day: number | null } | null>(null);
  const [loading, setLoading] = useState(true);
  // Which screen: the choice, the track list, or days-and-goal.
  const [mode, setMode] = useState<'choose' | 'track' | 'sequencer'>('choose');
  const [cadence, setCadence] = useState<number | null>(null);
  const [goal, setGoal] = useState('');
  // True when the goal arrived from the profile (an All Access athlete who
  // set it there first) — the step reads as a confirmation, not a question.
  const [goalFromProfile, setGoalFromProfile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    loadProgramOptions()
      .then((o) => { setCadenceOptions(o.cadences); setGoal(o.engine_goal); setGoalFromProfile(o.engine_goal.trim().length > 0); })
      .catch(() => setError('Could not load Engine programs. Please try again.'))
      .finally(() => setLoading(false));
  }, []);

  const chosen = cadence != null ? cadenceOptions.find((o) => o.days === cadence) ?? null : null;

  const start = async () => {
    if (!chosen) return;
    setError('');
    setSaving(true);
    try {
      // They chose to have the Engine build their days: the server picks the
      // program for that many days, turns the sequencer on and saves the goal.
      const done = await startEngineByDays(chosen.days, goal);
      if (done.goal_error) { setGoalProblem({ text: done.goal_error, programId: done.program_id, day: done.day }); setSaving(false); return; }
      onDone(done.program_id, done.day);
    } catch {
      setError('Could not save your setup. Please try again.');
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="engine-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Loader2 size={24} className="spin" style={{ color: 'var(--text-dim)' }} />
      </div>
    );
  }

  if (goalProblem) {
    return (
      <div className="engine-page" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
        <div className="engine-card" style={{ maxWidth: 560, width: '100%' }}>
          <div className="engine-section">
            <p style={{ fontSize: 14, lineHeight: 1.6 }}>{goalProblem.text}</p>
            <button className="engine-btn engine-btn-primary" onClick={() => onDone(goalProblem.programId, goalProblem.day)}>Continue</button>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'track') {
    return <ProgramSelection trackSetup onBack={() => setMode('choose')} onSelected={onDone} />;
  }

  if (mode === 'choose') {
    const choiceStyle = { display: 'flex', gap: 12, alignItems: 'flex-start', textAlign: 'left' as const, width: '100%', cursor: 'pointer' };
    const titleStyle = { fontSize: 16, fontWeight: 700, color: 'var(--text)' };
    const bodyStyle = { fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.5, marginTop: 4 };
    return (
      <div className="engine-page" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
        <div className="engine-card" style={{ maxWidth: 560, width: '100%' }}>
          <div className="engine-section">
            <h2 className="engine-header">Welcome to the Year of the Engine</h2>
            <p className="engine-subheader">There are two ways to train with us.</p>

            <button type="button" className="engine-card" style={choiceStyle} onClick={() => setMode('track')}>
              <ListChecks size={20} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }} />
              <div>
                <div style={titleStyle}>Follow a track</div>
                <div style={bodyStyle}>
                  A written program you follow day by day. Nine to choose from, including Year of the Engine,
                  VO2 Max and Hyrox Race Prep.
                </div>
              </div>
            </button>

            <button type="button" className="engine-card" style={choiceStyle} onClick={() => setMode('sequencer')}>
              <Sparkles size={20} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }} />
              <div>
                <div style={titleStyle}>Let the Engine build my days</div>
                <div style={bodyStyle}>
                  You choose how many days a week. Month one is an assessment: a time trial on Day 1, then a
                  set month of sessions. From month two, the Engine writes your days from your results and
                  your goal.
                </div>
              </div>
            </button>

            <p style={{ fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.5, margin: 0 }}>
              You can switch at any time: change track, or turn the Engine building your days on or off.
            </p>

            {error && <div style={{ fontSize: 13, color: 'var(--accent)' }}>{error}</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="engine-page" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
      <div className="engine-card" style={{ maxWidth: 560, width: '100%' }}>
        <div className="engine-section">
          <button type="button" onClick={() => setMode('choose')} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--text-muted)', fontSize: 13, cursor: 'pointer', textAlign: 'left' }}>
            Back
          </button>
          <h2 className="engine-header">Let the Engine build my days</h2>
          <p className="engine-subheader">Two answers, then Day 1.</p>

          <div>
            <span className="engine-label">How many days a week?</span>
            <div className="engine-category-row">
              {cadenceOptions.map((o) => (
                <button
                  key={o.days}
                  type="button"
                  className={'engine-category-btn' + (cadence === o.days ? ' active' : '')}
                  onClick={() => setCadence(o.days)}
                  style={{ flex: 1, minWidth: 90, flexDirection: 'column', gap: 2, padding: '12px 10px' }}
                >
                  <span style={{ fontSize: 18, fontWeight: 700 }}>{o.days}</span>
                  {o.sessions_per_month != null && (
                    <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.8 }}>
                      {o.sessions_per_month} sessions / month
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="engine-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Target size={14} style={{ color: 'var(--accent)' }} /> What are you after, and what else is in your week?
            </span>
            <textarea
              className="lift-input"
              rows={3}
              maxLength={GOAL_BOX_MAX_CHARS}
              placeholder={'e.g. "Gas for MMA rounds. Two strength days, seven hours on the mat."\n"Keep up in class without dying in the metcon."\n"Faster 5k, running three days plus this."'}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', textAlign: 'left', fontSize: 14 }}
            />
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.5 }}>
              {goalFromProfile
                ? 'Set on your profile — the Engine uses the same goal. Edit it here if you like; the latest edit anywhere is the one that counts.'
                : 'The more you tell it, the better it sequences. This is your training goal across the app — you can update it anytime from your profile or the Engine dashboard.'}
            </div>
          </div>

          {error && <div style={{ fontSize: 13, color: 'var(--accent)' }}>{error}</div>}

          <button
            className="engine-btn engine-btn-primary"
            onClick={start}
            disabled={!chosen || saving}
            style={{ width: '100%' }}
          >
            {saving ? <Loader2 size={18} className="spin" /> : <><Play size={18} /> Start Day 1</>}
          </button>
        </div>
      </div>
    </div>
  );
}

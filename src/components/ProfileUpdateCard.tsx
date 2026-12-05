/**
 * The chat → profile Apply card. The coach proposed a profile diff
 * (days/week, session length, equipment, their numbers); this renders the
 * exact change with Apply / Not now. The goal and the injury note are the
 * athlete's own words (2026-12-05): the coach writes neither. When it asks
 * for one, the card shows the box with what is saved and the athlete edits
 * it; what they typed is what is saved. Nothing changes unless the athlete taps Apply — the tap
 * resolves through the apply-profile-update fn against the logged proposal.
 * Shared by the main AI Coach chat and the day-scoped coach.
 */
import { useState } from 'react';
import { equipmentLabel } from '../../supabase/functions/_shared/equipment-labels.ts';
import { DEFAULT_SESSION_LENGTH_SHOWN, equipmentChangeLines, numberChangeLines } from '../lib/profileCardLines';
import { GOAL_BOX_MAX_CHARS } from '../lib/profileFormRules';

/** What the athlete typed in the card's boxes, sent with Apply. */
export interface ProfileCardTyped { goal_text?: string; injuries_text?: string }
const INJURY_NOTE_MAX_CHARS = 500;
/** The profile page shows a saved "None" as an empty injury box. */
const injuryBoxText = (v: string | null | undefined) => (v && v.trim() !== 'None' ? v : '');

export interface ProfileProposalData {
  proposal_id: string;
  rationale: string;
  current: {
    days_per_week: number | null; goal: string | null; injuries_constraints: string | null;
    session_length_minutes?: number | null; equipment?: Record<string, unknown> | null;
    lifts?: Record<string, unknown> | null; skills?: Record<string, unknown> | null;
    conditioning?: Record<string, unknown> | null; bodyweight?: number | null; units?: string | null;
  };
  proposal: {
    days_per_week?: number; edit_goal?: boolean; edit_injuries?: boolean;
    /** Cards drawn before 2026-12-05 only. */
    goal_append?: string; injuries_replace?: string;
    session_length_minutes?: number; equipment_have?: string[]; equipment_dont_have?: string[];
    lifts?: Record<string, number>; skills?: Record<string, string>;
    conditioning?: Record<string, string | number>; bodyweight?: number;
  };
}

export type ProfileCardStatus = 'pending' | 'applying' | 'applied' | 'declined' | 'error';

export default function ProfileUpdateCard({ data, status, effect, error, onResolve }: {
  data: ProfileProposalData;
  status: ProfileCardStatus;
  /** What the applied change does and when — computed by the server from the
   *  athlete's real state. The card never guesses ("next month" was wrong for
   *  weekly programs and for the Engine). */
  effect?: string;
  /** Why an Apply was refused, in the server's words. */
  error?: string;
  onResolve: (action: 'apply' | 'decline', typed?: ProfileCardTyped) => void;
}) {
  const p = data.proposal;
  const c = data.current;
  const done = status === 'applied' || status === 'declined';
  const equipLines = equipmentChangeLines(c.equipment, p.equipment_have, p.equipment_dont_have);
  // Their numbers (a max, a skill rating, a benchmark, bodyweight), old → new.
  const numberLines = numberChangeLines(c, p);
  // Their own boxes, opened holding what is saved.
  const savedGoal = c.goal ?? '';
  const savedInjuries = injuryBoxText(c.injuries_constraints);
  const [goalText, setGoalText] = useState(savedGoal);
  const [injuriesText, setInjuriesText] = useState(savedInjuries);
  const boxEdited = (!!p.edit_goal && goalText.trim() !== savedGoal.trim()) || (!!p.edit_injuries && injuriesText.trim() !== savedInjuries.trim());
  const otherChange = numberLines.length > 0 || equipLines.length > 0 || p.days_per_week !== undefined ||
    p.session_length_minutes !== undefined || !!p.goal_append || !!p.injuries_replace;
  // A card that only shows a box has nothing to save until the box is edited.
  const nothingToSave = !otherChange && !boxEdited;
  const boxStyle = {
    width: '100%', boxSizing: 'border-box' as const, marginTop: 4, padding: '8px 10px', borderRadius: 8,
    border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)',
    fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.5, resize: 'vertical' as const,
  };
  return (
    <div style={{
      border: '1px solid var(--accent)', borderRadius: 12, background: 'var(--surface)',
      padding: '14px 16px', margin: '6px 0', opacity: status === 'declined' ? 0.6 : 1,
    }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color: 'var(--accent)', marginBottom: 8 }}>
        Update your profile?
      </div>
      {data.rationale && (
        <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: '0 0 10px', lineHeight: 1.5 }}>{data.rationale}</p>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5, lineHeight: 1.5 }}>
        {numberLines.map(line => (
          <div key={line.key}>
            <span style={{ color: 'var(--text-muted)' }}>{line.label}: </span>
            <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)' }}>{line.was}</span>
            <span style={{ fontWeight: 700 }}> → {line.now}</span>
          </div>
        ))}
        {p.days_per_week !== undefined && (
          <div>
            <span style={{ color: 'var(--text-muted)' }}>Training days/week: </span>
            <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)' }}>{c.days_per_week ?? '—'}</span>
            <span style={{ fontWeight: 700 }}> → {p.days_per_week}</span>
          </div>
        )}
        {/* Session length, old → new. With none saved the old value is the
            60 the program is built to, which is what the profile shows. */}
        {p.session_length_minutes !== undefined && (
          <div>
            <span style={{ color: 'var(--text-muted)' }}>Session length: </span>
            <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)' }}>{c.session_length_minutes ?? DEFAULT_SESSION_LENGTH_SHOWN} min</span>
            <span style={{ fontWeight: 700 }}> → {p.session_length_minutes} min</span>
          </div>
        )}
        {/* Equipment: only the named items change, shown as the profile's
            checklist names them, with what each is marked as now. */}
        {equipLines.map(line => (
          <div key={line.key}>
            <span style={{ color: 'var(--text-muted)' }}>{equipmentLabel(line.key)}: </span>
            <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)' }}>{line.was}</span>
            <span style={{ fontWeight: 700 }}> → {line.now}</span>
          </div>
        ))}
        {p.edit_goal && (
          <label style={{ display: 'block' }}>
            <span style={{ color: 'var(--text-muted)' }}>Your goal, as saved. Edit it here:</span>
            <textarea
              value={goalText}
              onChange={(e) => setGoalText(e.target.value)}
              maxLength={GOAL_BOX_MAX_CHARS}
              rows={4}
              disabled={done || status === 'applying'}
              style={boxStyle}
            />
          </label>
        )}
        {p.edit_injuries && (
          <label style={{ display: 'block' }}>
            <span style={{ color: 'var(--text-muted)' }}>Your injuries / limitations, as saved. Edit them here:</span>
            <textarea
              value={injuriesText}
              onChange={(e) => setInjuriesText(e.target.value)}
              maxLength={INJURY_NOTE_MAX_CHARS}
              rows={3}
              placeholder="None"
              disabled={done || status === 'applying'}
              style={boxStyle}
            />
          </label>
        )}
        {p.goal_append && (
          <div>
            <span style={{ color: 'var(--text-muted)' }}>Adding to your goals:</span>
            <div style={{ borderLeft: '2px solid var(--border)', paddingLeft: 10, marginTop: 4, color: 'var(--text)' }}>
              {p.goal_append}
            </div>
          </div>
        )}
        {p.injuries_replace && (
          <div>
            <span style={{ color: 'var(--text-muted)' }}>Injuries / constraints becomes:</span>
            <div style={{ borderLeft: '2px solid var(--border)', paddingLeft: 10, marginTop: 4, color: 'var(--text)' }}>
              {p.injuries_replace}
            </div>
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
        {done ? (
          <span style={{ fontSize: 13, fontWeight: 600, color: status === 'applied' ? '#2ec486' : 'var(--text-muted)' }}>
            {status === 'applied' ? `✓ Applied${effect ? `. ${effect}` : ''}` : 'Kept as-is'}
          </span>
        ) : (
          <>
            <button
              onClick={() => onResolve('apply', {
                ...(p.edit_goal ? { goal_text: goalText } : {}),
                ...(p.edit_injuries ? { injuries_text: injuriesText } : {}),
              })}
              disabled={status === 'applying' || nothingToSave}
              style={{
                background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8,
                padding: '8px 18px', fontFamily: 'inherit', fontSize: 13, fontWeight: 600,
                cursor: nothingToSave ? 'default' : 'pointer', opacity: nothingToSave ? 0.5 : 1,
              }}
            >
              {status === 'applying' ? 'Saving…' : (p.edit_goal || p.edit_injuries) ? 'Save' : 'Apply'}
            </button>
            <button
              onClick={() => onResolve('decline')}
              disabled={status === 'applying'}
              style={{
                background: 'transparent', color: 'var(--text-dim)', border: '1px solid var(--border)',
                borderRadius: 8, padding: '8px 16px', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}
            >
              Not now
            </button>
            {status === 'error' && <span style={{ fontSize: 12.5, color: 'var(--accent)' }}>{error || 'Failed — try again'}</span>}
          </>
        )}
      </div>
    </div>
  );
}

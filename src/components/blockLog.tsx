// Per-block-type logging UI that lands on the V3 day cards. Each block type is
// its own little world; BlockLog dispatches to the right one. The day page owns a
// DayLogController (in-progress log id, saved-state, save via save-workout-block);
// each world reads the prescription off the block and collects actuals.
//
// Rows-as-logger (2026-09, designed live against the mock with the founder):
//  - Tap "Log block" and THE PLAN ROWS BECOME THE LOG ROWS: BlockLog renders
//    the same movement rows the card shows (same formatter — prescriptionText
//    — so plan and log can never disagree), each with its own Rx / Modify
//    pair, per-exercise RPE stepper, and "Notes for the coach" fault chips.
//    Nothing is repeated; the card's own rows hide while the logger is open
//    (V3BlockCard listens via onOpenChange).
//  - EVERYTHING IS OPTIONAL. Save writes exactly what was asserted. A movement
//    never touched simply isn't logged — the same meaning silence has
//    everywhere else in the system (absence of logging is NEVER a penalty).
//  - Logging is INCREMENTAL: save one movement mid-session, come back, log the
//    next. Re-save replaces the block record (save-workout-block deletes by
//    log_id + sort_order before insert), so the panel rehydrates saved claims
//    from the controller's snapshot — without that, a later partial save
//    would silently erase the earlier one.
//  - Rx = "did exactly this": the prescription saves as the actuals. Modify
//    opens that movement's per-set editor in place (prefilled; ✕ skips a
//    set). The editor's open state is separate from the claim, so a saved
//    Modified movement sits collapsed until deliberately reopened.
//  - Fault chips are the athlete's notes FOR the coach — brief past-tense
//    observables sourced from the review's common_faults; instruction lives
//    behind the Coach button. Saved onto faults_observed per movement.
//  - Per-exercise RPE lands on that movement's entry rows (entries.rpe);
//    the block row's rpe stores the max — the limiter is the block's story.
//  - The saved card shows a red ✓ on each logged movement's plan row (parent
//    renders those); the header button reads "Log" until the block is logged,
//    "Edit log" after. The card owns the open state.
//  - THE PAGE COLLECTS, THE SERVER WORKS OUT (stage 4b-1, 2026-12-16; the
//    form and the taps, 2026-12-17). This component draws the form the server
//    sends for each block (log-form.ts: the set rows, what is saved in them,
//    what was tapped) and sends back what the member tapped and typed. The
//    save (save-workout-block) builds the sets from the written block: an Rx
//    tap saves the written sets, Modify the typed ones. It also works out a
//    metcon's percentile, a capped result's score and total reps, the time
//    domain, a typed work time in seconds, and a row block's Rx flag and
//    effort; it answers with the saved blocks, their forms and where the day
//    stands, which is what the page then shows.
import { useState } from 'react';
import type { ProgramBlockV2, ProgramMovementV2 } from '../pages/ProgramDetailPage';
import type { ReviewBlock } from '../components/reviewCoaching';
import type { SavedBlockSnapshot, SavedEntrySnapshot } from '../../supabase/functions/_shared/logged-block-summary.ts';
import type { BlockForm, FormRow, SentMovement } from '../../supabase/functions/_shared/log-form.ts';
import { formatMovementName } from '../lib/movementName';
import { prescriptionText } from '../lib/formatMovement';
import { metconLogKind, METCON_LOG_FIELDS, metconResultProblem, tidyMetconResult } from '../lib/metconLogKind';

// ── Save payload (the `block` body of save-workout-block) ──
export interface SaveBlockPayload {
  label: string;
  type: string;
  text: string;
  /** A metcon's result as typed; null for every other block. */
  score: string | null;
  /** A metcon's own tap: Rx, Modify or none. A row block's taps are on its
   *  movements. */
  claim?: 'rx' | 'mod' | null;
  notes: string | null;
  sort_order: number;
  /** What was tapped and typed for each written movement. The save builds
   *  the sets from the written block; the page builds none. */
  movements: SentMovement[];
  capped: boolean;
  /** How far a capped member got, as typed ("4+7" or a total). The save
   *  works the total reps out. */
  capped_progress?: string | null;
  /** A metcon's or cardio block's own effort. A row block sends none. */
  rpe?: number | null;
  cardio_avg_watts?: number | null;
  /** The work time as typed; the server reads it. */
  cardio_work_time?: string | null;
  cardio_modality?: string | null;
  block_scheme?: string | null;
  time_cap_seconds?: number | null;
}

// ── Saved-state snapshot: what the server says is saved for a block ──
// The saved card's result lines, notes and score. It comes from the server:
// the day's read (day-log) and the answer to every save.
export type { SavedBlockSnapshot, SavedEntrySnapshot, BlockForm };

export interface DayLogController {
  userUnits: 'lbs' | 'kg';
  isSaved: (sortOrder: number) => boolean;
  /** The server's answer: this block was saved with work in it. */
  isLogged: (sortOrder: number) => boolean;
  /** The server's answer: a capped result here can be typed as rounds + reps. */
  roundsAndReps: (sortOrder: number) => boolean;
  saving: number | null;
  /** Resolves true when the block was saved, null when it was not, and
   *  'changed' when the block is no longer written as the page shows it. */
  saveBlock: (block: SaveBlockPayload) => Promise<true | 'changed' | null>;
  reopen: (sortOrder: number) => void;
  /** What is saved for the block: its result, notes and effort. */
  savedSnapshot?: (sortOrder: number) => SavedBlockSnapshot | null;
  /** The server's form for the block: its set rows, holding what is saved or
   *  what is written, and what was tapped. */
  form: (sortOrder: number) => BlockForm | null;
  /** The server's answer: the written movements with a saved set. */
  ticks: (sortOrder: number) => string[];
}

// ── helpers ──
const numOrNull = (s: string): number | null => { const n = parseFloat(s.trim()); return Number.isFinite(n) ? n : null; };
const blockText = (b: ProgramBlockV2) => b.block_scheme || b.block_label || '';
// Match the coach review's common_faults to a movement by fuzzy name (same as
// the old logger). Coaching is lazy — empty until the review loads.
const normalizeName = (name: string): string => name.toLowerCase().replace(/[-\s'']/g, '').replace(/[^a-z0-9]/g, '');
function faultsForMovement(coaching: ReviewBlock | null | undefined, movementName: string): string[] {
  if (!coaching?.cues_and_faults) return [];
  const n = normalizeName(movementName);
  for (const cf of coaching.cues_and_faults) {
    const rn = normalizeName(cf.movement);
    if (rn === n || rn.includes(n) || n.includes(rn)) return cf.common_faults ?? [];
  }
  return [];
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', fontSize: 14, textAlign: 'center',
  background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
  color: 'var(--text)', fontFamily: "'Outfit', sans-serif",
};

// ── Rx / Modify choice, one per task ──
// The chosen one fills solid accent with white text; its partner dims. At
// rest both wear the white outline so they read as pressable.
type Claim = 'rx' | 'mod' | null;
function RxModifyChoice({ claim, onRx, onModify }: { claim: Claim; onRx: () => void; onModify: () => void }) {
  const btn = (self: 'rx' | 'mod'): React.CSSProperties => {
    const active = claim === self;
    const other = claim != null && !active;
    return {
      padding: '6px 16px', fontSize: 13, fontWeight: 600, cursor: 'pointer',
      fontFamily: "'Outfit', sans-serif", borderRadius: 8, transition: 'all .12s',
      background: active ? 'var(--accent)' : 'transparent',
      border: `1px solid ${active ? 'var(--accent)' : other ? 'var(--border)' : '#ffffff'}`,
      color: active ? '#ffffff' : other ? 'var(--text-muted)' : 'var(--text)',
    };
  };
  return (
    <span style={{ display: 'inline-flex', gap: 8, flexShrink: 0 }}>
      <button type="button" style={btn('rx')} onClick={onRx}>Rx</button>
      <button type="button" style={btn('mod')} onClick={onModify}>Modify</button>
    </span>
  );
}

// ── Per-exercise RPE stepper — optional, starts unset. The first tap lands on
// 7 (2026-12-11): most logged efforts are 7 or 8, and from 5 that was three
// or four taps. ──
function RpeStepper({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const bump = (d: number) => {
    if (value == null) { onChange(7); return; }
    onChange(Math.min(10, Math.max(1, value + d)));
  };
  const stepBtn: React.CSSProperties = {
    width: 34, height: 34, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)',
    color: 'var(--text)', fontSize: 17, fontWeight: 700, cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontSize: 12, color: 'var(--text)', flex: 1 }}>RPE</span>
      <button type="button" style={stepBtn} onClick={() => bump(-1)} aria-label="Lower RPE">−</button>
      <span style={{ width: 26, textAlign: 'center', fontSize: 15, fontWeight: 700, color: value != null ? 'var(--text)' : 'var(--text-muted)' }}>
        {value ?? '—'}
      </span>
      <button type="button" style={stepBtn} onClick={() => bump(1)} aria-label="Raise RPE">+</button>
    </div>
  );
}

// ── "Notes for the coach" — brief fault observables as tappable chips ──
// Tapped = "this happened." Solid accent when on. Instruction lives behind
// the Coach button, never on a chip.
function CoachNoteChips({ faults, checked, onToggle, showLabel = true }: { faults: string[]; checked: string[]; onToggle: (f: string) => void; showLabel?: boolean }) {
  if (faults.length === 0) return null;
  return (
    <div style={{ marginTop: 8 }}>
      {showLabel && <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600, marginBottom: 6 }}>Notes for the coach</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {faults.map(f => {
          const on = checked.includes(f);
          return (
            <button
              key={f}
              type="button"
              onClick={() => onToggle(f)}
              style={{
                padding: '5px 11px', fontSize: 12, lineHeight: 1.35, borderRadius: 14, cursor: 'pointer',
                textAlign: 'left', fontFamily: "'Outfit', sans-serif", transition: 'all .12s',
                background: on ? 'var(--accent)' : 'transparent',
                border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`,
                color: on ? '#ffffff' : 'var(--text-dim)',
              }}
            >
              {f}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Shown in the panel when a block did not save (2026-11-24). A failed save
 *  used to say nothing: the button went back to "Save block" and a member
 *  mid-workout assumed it was recorded. What they typed is kept, so a second
 *  tap is all it takes. */
const SAVE_FAILED_MESSAGE = "Couldn't save — check your connection and tap again.";
/** The block is no longer written as this page shows it (the save says so). */
const BLOCK_CHANGED_MESSAGE = 'This block has changed since the page loaded. Reload the page and log it again.';
type SaveFailure = false | 'failed' | 'changed';
const failureOf = (res: true | 'changed' | null): SaveFailure => (res === true ? false : res === 'changed' ? 'changed' : 'failed');

/** Additional notes + Save. Save lights up once anything is asserted. */
function SaveFooter({ saving, canSave, onSave, notes, onNotes, failed }: {
  saving: boolean; canSave: boolean; onSave: () => void;
  notes: string; onNotes: (v: string) => void;
  /** The last save attempt for this block did not go through, and why. */
  failed?: SaveFailure;
}) {
  return (
    // Dashed divider above the notes field, matching the line between
    // movements in the row logger, so the footer reads as its own section.
    <div style={{ marginTop: 10, paddingTop: 12, borderTop: '1px dashed var(--border)' }}>
      <input
        style={{ ...inputStyle, textAlign: 'left' }}
        placeholder="Additional notes (optional)"
        maxLength={1000}
        value={notes}
        onChange={e => onNotes(e.target.value)}
      />
      <button type="button" className="auth-btn" style={{ width: '100%', marginTop: 10, opacity: canSave ? 1 : 0.45 }} onClick={onSave} disabled={saving || !canSave}>
        {saving ? 'Saving…' : 'Save block'}
      </button>
      {failed && !saving && (
        <div role="alert" style={{ marginTop: 8, fontSize: 13, fontWeight: 600, color: '#e5484d', textAlign: 'center' }}>
          {failed === 'changed' ? BLOCK_CHANGED_MESSAGE : SAVE_FAILED_MESSAGE}
        </div>
      )}
    </div>
  );
}

// ── Editable per-set rows (the Modify path) ──
// The rows are the server's (log-form.ts): one per set, holding what is saved
// or what is written. The page keeps what is typed into them.
type RowState = FormRow;
function EditableRows({ rows, unitLabel, showWeight, units, onRow }: {
  rows: RowState[]; unitLabel: string; showWeight: boolean; units: string;
  onRow: (i: number, patch: Partial<RowState>) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 0 2px' }}>
      {rows.map((r, i) => {
        if (r.skipped) {
          return (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 34, cursor: 'pointer' }} onClick={() => onRow(i, { skipped: false })}>
              <span style={{ fontSize: 12, color: 'var(--text-dim)', fontWeight: 600, width: 24, flexShrink: 0 }}>S{i + 1}</span>
              <span style={{ fontSize: 13, color: 'var(--text-muted)', textDecoration: 'line-through' }}>
                {showWeight && r.weight ? `${r.weight} ${units} × ` : ''}{r.value || '—'} {unitLabel}
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>skipped — tap to restore</span>
            </div>
          );
        }
        return (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 34 }}>
            <span style={{ fontSize: 12, color: 'var(--text-dim)', fontWeight: 600, width: 24, flexShrink: 0 }}>S{i + 1}</span>
            {showWeight && <input style={{ ...inputStyle, flex: 1 }} inputMode="decimal" placeholder={units} value={r.weight} onChange={e => onRow(i, { weight: e.target.value })} />}
            <input style={{ ...inputStyle, flex: 1 }} inputMode="decimal" placeholder={unitLabel} value={r.value} onChange={e => onRow(i, { value: e.target.value })} />
            <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{unitLabel}</span>
            <button type="button" title="Skip this set" onClick={() => onRow(i, { skipped: true })}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, color: 'var(--text-muted)', display: 'inline-flex', flexShrink: 0 }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ── Task state ──
// A TASK is one thing to tap: one movement (skills/accessory) or the whole
// movement group (strength — a complex is one bar cycle, claimed together).
// Which movements make a task, and what each opens with, is the server's form.
interface TaskState {
  claim: Claim;
  /** Editor open right now — separate from the claim, so a saved Modified
   *  task sits collapsed until deliberately reopened. */
  expanded: boolean;
  rpe: number | null;
}

/** Shown in place of a logger whose form the server did not send. */
function NoForm() {
  return (
    <div className="block-log" role="alert" style={{ padding: '10px 0', fontSize: 13, color: 'var(--text-dim)' }}>
      This block's log could not be loaded. Reload the page to log it.
    </div>
  );
}

// ── Strength / skills / accessory: the rows ARE the logger ──
function RowLogger({ block, controller, coaching, label, type, onSaved }: {
  block: ProgramBlockV2;
  controller: DayLogController;
  coaching: ReviewBlock | null;
  label: string;
  type: string;
  onSaved: () => void;
}) {
  const saving = controller.saving === block.sort_order;
  const [saveFailed, setSaveFailed] = useState<SaveFailure>(false);
  const sent = controller.form(block.sort_order);
  const form = sent?.type === 'rows' ? sent : null;
  const showWeight = form?.show_weight ?? false;
  // The form's tasks, each movement joined to its written row on the page
  // (for its name and prescription text) by id.
  const written = new Map(block.movements.map((m) => [m.id, m]));
  const tasks = (form?.tasks ?? [])
    .map((t) => t.movements.flatMap((fm) => { const m = written.get(fm.id); return m ? [{ m, fm }] : []; }))
    .filter((t) => t.length > 0);
  const taskKey = (t: { m: ProgramMovementV2 }[]) => t.map(({ m }) => m.id).join('+');
  const snap = controller.savedSnapshot?.(block.sort_order) ?? null;

  const [states, setStates] = useState<Record<string, TaskState>>(() => {
    const out: Record<string, TaskState> = {};
    for (const t of form?.tasks ?? []) out[t.movements.map((m) => m.id).join('+')] = { claim: t.claim, expanded: false, rpe: t.rpe };
    return out;
  });
  const [rows, setRows] = useState<Record<string, RowState[]>>(() => {
    const out: Record<string, RowState[]> = {};
    for (const t of form?.tasks ?? []) for (const m of t.movements) out[m.id] = m.rows;
    return out;
  });
  const [checked, setChecked] = useState<Record<string, string[]>>(() => {
    const out: Record<string, string[]> = {};
    for (const t of form?.tasks ?? []) for (const m of t.movements) if (m.faults.length > 0) out[m.id] = m.faults;
    return out;
  });
  const [notes, setNotes] = useState(snap?.notes ?? '');

  if (!form) return <NoForm />;

  const setTask = (k: string, patch: Partial<TaskState>) =>
    setStates((p) => ({ ...p, [k]: { ...p[k], ...patch } }));
  const setRow = (mId: string, i: number, patch: Partial<RowState>) =>
    setRows((p) => ({ ...p, [mId]: p[mId].map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
  const toggleChip = (mId: string, f: string) =>
    setChecked((p) => {
      const cur = p[mId] ?? [];
      return { ...p, [mId]: cur.includes(f) ? cur.filter((x) => x !== f) : [...cur, f] };
    });

  const anythingAsserted = tasks.some((t) => {
    const st = states[taskKey(t)];
    return st?.claim != null || st?.rpe != null;
  }) || Object.values(checked).some((c) => c.length > 0) || notes.trim() !== '';

  const save = () => {
    // What was tapped and typed, per written movement. The save builds the
    // sets: the written ones for Rx, the typed ones for Modify. A movement
    // that was not tapped is not sent, and so is not logged.
    const movements: SentMovement[] = [];
    for (const t of tasks) {
      const st = states[taskKey(t)];
      if (st?.claim == null) continue;
      for (const { m } of t) {
        movements.push({
          movement_id: m.id,
          claim: st.claim,
          rpe: st.rpe,
          faults: checked[m.id] ?? [],
          rows: st.claim === 'mod' ? (rows[m.id] ?? []) : null,
        });
      }
    }
    setSaveFailed(false);
    controller.saveBlock({
      label: block.block_label || label, type, text: blockText(block), score: null,
      notes: notes.trim() || null,
      sort_order: block.sort_order, movements, capped: false,
    }).then((res) => { if (res === true) onSaved(); else setSaveFailed(failureOf(res)); }, () => setSaveFailed('failed'));
  };

  return (
    <div className="block-log">
      {tasks.map((t, ti) => {
        const k = taskKey(t);
        const st = states[k] ?? { claim: null, expanded: false, rpe: null };
        const choice = (
          <RxModifyChoice
            claim={st.claim}
            onRx={() => setTask(k, { claim: st.claim === 'rx' ? null : 'rx', expanded: false })}
            onModify={() => st.claim === 'mod'
              ? setTask(k, { expanded: !st.expanded })
              : setTask(k, { claim: 'mod', expanded: true })}
          />
        );
        return (
          <div key={k} style={{ padding: '10px 0', borderBottom: ti < tasks.length - 1 ? '1px dashed var(--border)' : 'none' }}>
            {/* Name over grey prescription; buttons own the right side. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                {t.map(({ m }) => (
                  <span key={m.id} style={{ display: 'block' }}>
                    <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>{formatMovementName(m.movement)}</span>
                    <span style={{ display: 'block', fontSize: 12, color: 'var(--text-dim)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                      {prescriptionText(m)}
                    </span>
                  </span>
                ))}
              </span>
              {choice}
            </div>
            {st.claim === 'mod' && st.expanded && t.map(({ m, fm }) => (
              <div key={m.id}>
                {t.length > 1 && <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-dim)', marginTop: 6 }}>{formatMovementName(m.movement)}</div>}
                <EditableRows rows={rows[m.id] ?? []} unitLabel={fm.unit_label} showWeight={showWeight} units={fm.weight_unit} onRow={(i, p) => setRow(m.id, i, p)} />
              </div>
            ))}
            <div style={{ marginTop: 8 }}>
              <RpeStepper value={st.rpe} onChange={(v) => setTask(k, { rpe: v })} />
            </div>
            {t.map(({ m }) => (
              <CoachNoteChips key={m.id} faults={faultsForMovement(coaching, m.movement)} checked={checked[m.id] ?? []} onToggle={(f) => toggleChip(m.id, f)} />
            ))}
          </div>
        );
      })}
      <SaveFooter failed={saveFailed} saving={saving} canSave={anythingAsserted} onSave={save} notes={notes} onNotes={setNotes} />
    </div>
  );
}

// ── Metcon: one piece — score + one Rx/Modify + per-movement chips + RPE ──
function MetconLog({ block, controller, coaching, onSaved }: {
  block: ProgramBlockV2; controller: DayLogController; coaching: ReviewBlock | null; onSaved: () => void;
}) {
  const saving = controller.saving === block.sort_order;
  const [saveFailed, setSaveFailed] = useState<SaveFailure>(false);
  const snap = controller.savedSnapshot?.(block.sort_order) ?? null;
  // What was tapped, the fault notes and the per-movement numbers this panel
  // opens with are the server's form (log-form.ts).
  const sent = controller.form(block.sort_order);
  const form = sent?.type === 'metcon' ? sent : null;
  const formOf = (id: string) => form?.movements.find((fm) => fm.id === id) ?? null;
  const [score, setScore] = useState(snap?.score ?? '');
  // "Hit the cap" exists only for a race against the clock: an older log of
  // an interval piece saved as capped must not reopen with its result hidden.
  // And only when the block has a time cap written: with no cap there is
  // nothing to hit, and no score the save could give a capped result.
  const canCap = METCON_LOG_FIELDS[metconLogKind(block.scheme_format?.format)].cap && block.time_cap_seconds != null;
  const [capped, setCapped] = useState((snap?.capped ?? false) && canCap);
  const [cappedReps, setCappedReps] = useState('');
  const [notes, setNotes] = useState(snap?.notes ?? '');
  const [rpe, setRpe] = useState<number | null>(snap?.rpe ?? null);
  const [claim, setClaim] = useState<Claim>(form?.claim ?? null);
  const [checked, setChecked] = useState<Record<string, string[]>>(() => {
    const c: Record<string, string[]> = {};
    for (const fm of form?.movements ?? []) if (fm.faults.length > 0) c[fm.id] = fm.faults;
    return c;
  });
  const toggleChip = (mId: string, f: string) =>
    setChecked((p) => {
      const cur = p[mId] ?? [];
      return { ...p, [mId]: cur.includes(f) ? cur.filter((x) => x !== f) : [...cur, f] };
    });
  // Per-movement numbers for the Modify path: what is saved, or what is written.
  const [actuals, setActuals] = useState<Record<string, { weight: string; value: string }>>(() => {
    const a: Record<string, { weight: string; value: string }> = {};
    for (const fm of form?.movements ?? []) a[fm.id] = { weight: fm.weight, value: fm.value };
    return a;
  });
  // The fields come from the block's STORED format, never from its title
  // (src/lib/metconLogKind.ts).
  const logKind = metconLogKind(block.scheme_format?.format);
  const logFields = METCON_LOG_FIELDS[logKind];
  // A result that cannot be read is refused with the reason, not saved as typed.
  const [scoreProblem, setScoreProblem] = useState<string | null>(null);
  const isForTime = canCap;
  // Whether rounds and reps can be typed here is the server's answer: the
  // written piece has a round of one size.
  const roundsAndReps = controller.roundsAndReps(block.sort_order);
  const anythingAsserted = claim != null || score.trim() !== '' || capped || rpe != null ||
    Object.values(checked).some((c) => c.length > 0) || notes.trim() !== '';
  const save = () => {
    const problem = capped ? null : metconResultProblem(logKind, score);
    setScoreProblem(problem);
    if (problem) return;
    const result = tidyMetconResult(logKind, score);
    // What was tapped and typed. The save builds each movement's set: the
    // written numbers, or for Modify the typed ones.
    const movements: SentMovement[] = block.movements.map((m) => {
      const a = actuals[m.id] ?? { weight: '', value: '' };
      return { movement_id: m.id, faults: checked[m.id] ?? [], weight: a.weight, value: a.value };
    });
    setSaveFailed(false);
    // The result goes as typed. The save scores it against the written block,
    // and gives a capped result the written cap as its score.
    controller.saveBlock({
      label: block.block_label || 'Metcon', type: 'metcon', text: blockText(block),
      score: capped ? null : (result || null), claim, notes: notes.trim() || null,
      sort_order: block.sort_order, movements, capped, capped_progress: capped ? (cappedReps.trim() || null) : null,
      rpe,
      block_scheme: block.block_scheme, time_cap_seconds: block.time_cap_seconds,
    }).then((res) => { if (res === true) onSaved(); else setSaveFailed(failureOf(res)); }, () => setSaveFailed('failed'));
  };
  return (
    <div className="block-log">
      <div style={{ margin: '10px 0 8px' }}>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>{logFields.label}</div>
        {!capped && <input style={{ ...inputStyle, textAlign: 'left', ...(scoreProblem ? { border: '1px solid var(--danger, #e5484d)' } : null) }} placeholder={logFields.placeholder} value={score} aria-invalid={scoreProblem ? true : undefined} onChange={e => { setScore(e.target.value); setScoreProblem(null); }} />}
        {!capped && scoreProblem && <div role="alert" style={{ color: 'var(--danger, #e5484d)', fontSize: 12, marginTop: 4 }}>{scoreProblem}</div>}
      </div>
      {isForTime && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginBottom: 8 }}>
          <label style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}><input type="checkbox" checked={capped} onChange={e => setCapped(e.target.checked)} /> Hit the cap</label>
          {capped && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <input
                style={{ ...inputStyle, width: 140 }}
                placeholder={roundsAndReps ? 'e.g. 4+7 or total reps' : 'total reps done'}
                value={cappedReps}
                onChange={e => setCappedReps(e.target.value)}
              />
            </span>
          )}
        </div>
      )}
      {claim === 'mod' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 8 }}>
          {block.movements.map((m) => {
            const fm = formOf(m.id);
            if (!fm) return null;
            const a = actuals[m.id] ?? { weight: '', value: '' };
            const unit = fm.unit;
            return (
              <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0 }}>{formatMovementName(m.movement)}</span>
                {fm.has_weight && (
                  <input style={{ ...inputStyle, width: 72 }} inputMode="decimal" placeholder={fm.weight_unit}
                    value={a.weight} onChange={e => setActuals(p => ({ ...p, [m.id]: { ...p[m.id], weight: e.target.value } }))} />
                )}
                <input style={{ ...inputStyle, width: 72 }} inputMode="decimal" placeholder={unit}
                  value={a.value} onChange={e => setActuals(p => ({ ...p, [m.id]: { ...p[m.id], value: e.target.value } }))} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>{unit}</span>
              </div>
            );
          })}
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Per-round numbers — record what you actually did.</div>
        </div>
      )}
      <RxModifyChoice
        claim={claim}
        onRx={() => setClaim(claim === 'rx' ? null : 'rx')}
        onModify={() => setClaim(claim === 'mod' ? null : 'mod')}
      />
      <div style={{ marginTop: 10 }}>
        <RpeStepper value={rpe} onChange={setRpe} />
      </div>
      {block.movements.some((m) => faultsForMovement(coaching, m.movement).length > 0) && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600 }}>Notes for the coach</div>
          {block.movements.map((m) => {
            const mFaults = faultsForMovement(coaching, m.movement);
            if (!mFaults.length) return null;
            return (
              <div key={m.id} style={{ marginTop: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{formatMovementName(m.movement)}</div>
                <CoachNoteChips faults={mFaults} checked={checked[m.id] ?? []} onToggle={(f) => toggleChip(m.id, f)} showLabel={false} />
              </div>
            );
          })}
        </div>
      )}
      <SaveFooter failed={saveFailed} saving={saving} canSave={anythingAsserted} onSave={save} notes={notes} onNotes={setNotes} />
    </div>
  );
}

// ── Cardio: machine avg watts + work time (power) ──
function CardioLog({ block, controller, onSaved }: { block: ProgramBlockV2; controller: DayLogController; onSaved: () => void }) {
  const saving = controller.saving === block.sort_order;
  const [saveFailed, setSaveFailed] = useState<SaveFailure>(false);
  const snap = controller.savedSnapshot?.(block.sort_order) ?? null;
  const [watts, setWatts] = useState('');
  const [time, setTime] = useState('');
  const [rpe, setRpe] = useState<number | null>(snap?.rpe ?? null);
  const [notes, setNotes] = useState(snap?.notes ?? '');
  const save = () => {
    setSaveFailed(false);
    controller.saveBlock({
      label: block.block_label || 'Cardio', type: 'cardio', text: blockText(block), score: null, notes: notes.trim() || null,
      // No taps on a cardio block: the save stores its written movements.
      sort_order: block.sort_order, movements: [], capped: false, rpe,
      cardio_avg_watts: numOrNull(watts), cardio_work_time: time.trim() || null, cardio_modality: null,
    }).then((res) => { if (res === true) onSaved(); else setSaveFailed(failureOf(res)); }, () => setSaveFailed('failed'));
  };
  const canSave = watts.trim() !== '' || time.trim() !== '' || rpe != null || notes.trim() !== '';
  return (
    <div className="block-log" style={{ marginTop: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div><div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Avg watts</div><input style={inputStyle} inputMode="decimal" placeholder="watts" value={watts} onChange={e => setWatts(e.target.value)} /></div>
        <div><div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Work time</div><input style={inputStyle} placeholder="mm:ss or minutes" value={time} onChange={e => setTime(e.target.value)} /></div>
      </div>
      <div style={{ marginTop: 8 }}>
        <RpeStepper value={rpe} onChange={setRpe} />
      </div>
      <SaveFooter failed={saveFailed} saving={saving} canSave={canSave} onSave={save} notes={notes} onNotes={setNotes} />
    </div>
  );
}

const LOGGABLE_TYPES = ['strength', 'metcon', 'skills', 'accessory', 'cardio'];
/** Strength/skills/accessory replace the card's movement list while open —
 *  their rows ARE the logger. Metcon and cardio panels are fields below the
 *  rows (score, watts), so the plan rows stay visible for context. */
const ROW_LOGGER_TYPES = ['strength', 'skills', 'accessory'];
export const isLoggableBlock = (type: string) => LOGGABLE_TYPES.includes(type);
export const isRowLoggerBlock = (type: string) => ROW_LOGGER_TYPES.includes(type);

export default function BlockLog({ block, controller, coaching, open, onOpenChange }: {
  block: ProgramBlockV2;
  controller: DayLogController;
  coaching?: ReviewBlock | null;
  /** Controlled: the parent card owns the open state and renders the "Log" /
   *  "Edit log" toggle in its header row alongside Edit and Coach. BlockLog
   *  renders nothing while closed and only the logger body while open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!LOGGABLE_TYPES.includes(block.block_type) || !open) return null;
  const onSaved = () => onOpenChange(false);
  return (
    <div>
      {block.block_type === 'metcon'
        ? <MetconLog block={block} controller={controller} coaching={coaching ?? null} onSaved={onSaved} />
        : block.block_type === 'cardio'
          ? <CardioLog block={block} controller={controller} onSaved={onSaved} />
          : <RowLogger
              block={block} controller={controller} coaching={coaching ?? null}
              label={block.block_type === 'strength' ? 'Strength' : block.block_type === 'skills' ? 'Skills' : 'Accessory'}
              type={block.block_type}
              onSaved={onSaved}
            />}
    </div>
  );
}

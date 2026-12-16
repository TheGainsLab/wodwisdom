import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { localDateString } from '../lib/localDate';
import Nav from '../components/Nav';
import CoachChat from '../components/CoachChat';
import {
  V3DayView, v3BlocksToProse,
  type ProgramBlockV2, type ProgramMovementV2,
} from './ProgramDetailPage';
import type { DayLogController, SaveBlockPayload, SavedBlockSnapshot, SavedEntrySnapshot } from '../components/blockLog';
import { loadStimulusNotes } from '../lib/stimulusNotes';
import { dayProgress } from '../lib/dayProgress';
import type { PositionAnswer } from '../../supabase/functions/_shared/program-position-answer.ts';

// DayPage — the single surface for an AI-programming training day. Renders the
// real V3DayView (colored cards + per-block Edit / Coach ▾ + Session
// intent + Sources) with this page's own data + handlers. Logging lands on these
// cards next. Engine days are separate (their own timer route).
const MOVEMENT_SELECT = 'id, block_id, movement, sets, reps, rep_scheme, calories, cal_scheme, max_effort, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, sort_order';

export default function DayPage(_props: { session: Session }) {
  const { workoutId } = useParams<{ workoutId: string }>();
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [blocks, setBlocks] = useState<ProgramBlockV2[]>([]);
  const [meta, setMeta] = useState<{ week_num: number; day_num: number; program_id: string; program_name: string; archived: boolean } | null>(null);
  // Bumped when the AI Coach applies a block edit — re-runs the day fetch.
  const [reloadKey, setReloadKey] = useState(0);
  // The coach bar's target: wraps the chat so a tap can scroll + focus it.
  const chatRef = useRef<HTMLDivElement | null>(null);
  // The day whose blocks are on the page (see the day fetch below).
  const loadedDay = useRef<string | null>(null);

  useEffect(() => {
    if (!workoutId) return;
    let active = true;
    (async () => {
      // The loading screen is for opening a day. When the coach has changed
      // the day that is open, its blocks are read again behind the page: the
      // loading screen would take the whole page down with it, and the chat
      // would lose the receipt (with Undo) and the reply still arriving.
      if (loadedDay.current !== workoutId) setLoading(true);
      const [{ data: wkRow }, { data: blockRows }] = await Promise.all([
        supabase
          .from('program_workouts')
          .select('week_num, day_num, month_number, program_id, programs:programs!inner(name, generated_months, archived_at)')
          .eq('id', workoutId)
          .maybeSingle(),
        supabase
          .from('program_blocks_v2')
          .select('id, program_workout_id, block_type, block_label, block_scheme, scheme_format, time_cap_seconds, block_notes, sort_order, expected_benchmark, block_intent')
          .eq('program_workout_id', workoutId)
          .order('sort_order'),
      ]);
      if (!active) return;
      if (wkRow) {
        const d = wkRow as unknown as { week_num: number; day_num: number; month_number?: number; program_id: string; programs?: { name?: string; generated_months?: number; archived_at?: string | null } };
        setMeta({
          week_num: d.week_num, day_num: d.day_num, program_id: d.program_id,
          program_name: d.programs?.name ?? 'Program',
          // Archived program (2026-11-21): this day is view only — no
          // logging, no edits, no coach chat scoped to it.
          archived: !!d.programs?.archived_at,
        });
      }
      const blks = ((blockRows as (ProgramBlockV2 & { program_workout_id: string })[] | null) ?? []).map(b => ({ ...b, movements: [] as ProgramMovementV2[] }));
      if (blks.length) {
        const blockIds = blks.map(b => b.id);
        // Each conditioning piece's purpose note, read on its own (stimulusNotes.ts).
        const stimulusNotes = await loadStimulusNotes(blks.filter(b => b.block_type === 'metcon').map(b => b.id));
        for (const b of blks) b.stimulus_note = stimulusNotes.get(b.id) ?? null;
        const { data: movRows } = await supabase
          .from('program_movements_v2').select(MOVEMENT_SELECT).in('block_id', blockIds).order('sort_order');
        const byBlock = new Map<string, ProgramMovementV2[]>();
        for (const m of (movRows as (ProgramMovementV2 & { block_id: string })[] | null) ?? []) {
          const arr = byBlock.get(m.block_id) ?? []; arr.push(m); byBlock.set(m.block_id, arr);
        }
        for (const b of blks) b.movements = byBlock.get(b.id) ?? [];
      }
      if (!active) return;
      setBlocks(blks);
      loadedDay.current = workoutId;
      setLoading(false);
    })();
    return () => { active = false; };
  }, [workoutId, reloadKey]);

  const workoutText = useMemo(() => v3BlocksToProse(blocks), [blocks]);

  // ── Logging controller (per-block-type log UI on the cards) ──
  const workoutDate = localDateString();
  const [userUnits, setUserUnits] = useState<'lbs' | 'kg'>('lbs');
  const [logId, setLogId] = useState<string | null>(null);
  const [savedSorts, setSavedSorts] = useState<Set<number>>(new Set());
  const [snapshots, setSnapshots] = useState<Record<number, SavedBlockSnapshot>>({});
  const [savingSort, setSavingSort] = useState<number | null>(null);
  // Where this day sits in its program and what comes after it, from the
  // server (program-position): the page's title and the Day complete card.
  const [position, setPosition] = useState<PositionAnswer | null>(null);
  // Read again once the day is complete, so "Next up" counts this day.
  const [nextUp, setNextUp] = useState<PositionAnswer | null>(null);
  useEffect(() => {
    if (!workoutId) return;
    let active = true;
    setPosition(null);
    supabase.functions.invoke('program-position', { body: { day_id: workoutId } })
      .then(({ data }) => { if (active) setPosition((data as { position?: PositionAnswer | null } | null)?.position ?? null); }, () => {});
    return () => { active = false; };
  }, [workoutId]);

  // Resume the day's log (in progress OR completed) + the user's unit
  // preference. Completed too: once the last block auto-completes the log,
  // reopening the day used to find nothing and start a SECOND log — the
  // athlete saved the same session twice (2026-11-15). Saving into a
  // completed log is the edit path save-workout-block already supports.
  useEffect(() => {
    if (!workoutId) return;
    let active = true;
    // A different day: the last day's log must not carry over. "Open it" on
    // the Day complete card moves between days without leaving this page.
    setLogId(null);
    setSavedSorts(new Set());
    setSnapshots({});
    setNextUp(null);
    (async () => {
      const [{ data: ipLog }, { data: prof }] = await Promise.all([
        supabase.from('workout_logs').select('id').eq('source_id', workoutId).in('status', ['in_progress', 'completed']).order('created_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('athlete_profiles').select('units').eq('user_id', _props.session.user.id).maybeSingle(),
      ]);
      if (!active) return;
      if (prof?.units === 'kg') setUserUnits('kg');
      if (ipLog?.id) {
        setLogId(ipLog.id);
        // Full snapshots so the log panel can REHYDRATE saved claims after a
        // reload — re-save replaces the whole block record, so reopening
        // without the earlier assertions would silently erase them.
        const [{ data: savedBlocks }, { data: savedEntries }] = await Promise.all([
          supabase.from('workout_log_blocks').select('id, sort_order, rx, rpe, notes, score, capped, percentile, median_benchmark, excellent_benchmark').eq('log_id', ipLog.id),
          supabase.from('workout_log_entries')
            .select('block_id, movement, set_number, reps, hold_seconds, distance, distance_unit, weight, rpe, calories, faults_observed, completed, skip_reason')
            .eq('log_id', ipLog.id),
        ]);
        if (active && savedBlocks) {
          const rows = savedBlocks as { id: string; sort_order: number; rx: boolean | null; rpe: number | null; notes: string | null; score: string | null; capped: boolean | null; percentile?: number | null; median_benchmark?: string | null; excellent_benchmark?: string | null }[];
          const entryRows = ((savedEntries as (SavedEntrySnapshot & { block_id: string | null })[] | null) ?? []);
          const byBlockId = new Map<string, SavedEntrySnapshot[]>();
          for (const e of entryRows) {
            if (!e.block_id) continue;
            const list = byBlockId.get(e.block_id) ?? [];
            list.push(e);
            byBlockId.set(e.block_id, list);
          }
          setSavedSorts(new Set(rows.map(b => b.sort_order)));
          setSnapshots(Object.fromEntries(rows.map(b => [
            b.sort_order,
            {
              rx: b.rx === true, rpe: b.rpe ?? null, notes: b.notes ?? null,
              score: b.score ?? null, capped: b.capped === true,
              entries: byBlockId.get(b.id) ?? [],
              percentile: b.percentile ?? null, median_benchmark: b.median_benchmark ?? null, excellent_benchmark: b.excellent_benchmark ?? null,
            } satisfies SavedBlockSnapshot,
          ])));
        }
      }
    })();
    return () => { active = false; };
  }, [workoutId]);

  const saveBlock = useCallback(async (block: SaveBlockPayload) => {
    setSavingSort(block.sort_order);
    try {
      const { data, error } = await supabase.functions.invoke('save-workout-block', {
        body: { log_id: logId, source_id: workoutId, workout_date: workoutDate, workout_text: workoutText, workout_type: 'other', block },
      });
      if (error || data?.error) return null;
      if (data?.log_id && !logId) setLogId(data.log_id);
      setSavedSorts(prev => new Set(prev).add(block.sort_order));
      // Snapshot from the payload itself — what was just written is what a
      // reopened panel must rehydrate from.
      setSnapshots(prev => ({
        ...prev,
        [block.sort_order]: {
          rx: block.rx,
          rpe: block.rpe ?? null,
          notes: block.notes ?? null,
          score: block.score ?? null,
          capped: block.capped,
          // The server drops the percentile of a capped result; so does this.
          percentile: block.capped ? null : block.percentile ?? null,
          median_benchmark: block.median_benchmark ?? null,
          excellent_benchmark: block.excellent_benchmark ?? null,
          entries: block.entries.map(e => ({
            movement: e.movement, set_number: e.set_number, reps: e.reps,
            hold_seconds: e.hold_seconds, distance: e.distance, distance_unit: e.distance_unit, weight: e.weight,
            rpe: e.rpe, calories: e.calories, faults_observed: e.faults_observed,
            completed: e.completed, skip_reason: e.skip_reason,
          })),
        },
      }));
      return { auto_completed: data?.auto_completed };
    } catch {
      // A thrown request (no connection at all) is a failed save like any
      // other: the panel shows "Couldn't save" and keeps what was typed.
      return null;
    } finally {
      setSavingSort(null);
    }
  }, [logId, workoutId, workoutDate, workoutText]);

  const logController = useMemo<DayLogController>(() => ({
    workoutDate, userUnits,
    isSaved: (s) => savedSorts.has(s),
    saving: savingSort,
    saveBlock,
    reopen: (s) => setSavedSorts(prev => { const n = new Set(prev); n.delete(s); return n; }),
    savedSnapshot: (s) => snapshots[s] ?? null,
  }), [workoutDate, userUnits, savedSorts, snapshots, savingSort, saveBlock]);

  // ── Where the day stands (2026-12-11) ──
  // Finishing a day used to end without a word: "Done" went back to the week
  // list. The card under the blocks says what was logged and what is next,
  // or which blocks are still to log.
  const progress = useMemo(
    () => dayProgress(blocks, (s) => savedSorts.has(s), (s) => snapshots[s] ?? null, userUnits),
    [blocks, savedSorts, snapshots, userUnits],
  );
  useEffect(() => {
    if (!progress.complete || meta?.archived) return;
    let active = true;
    supabase.functions.invoke('program-position', { body: { day_id: workoutId } })
      .then(({ data }) => { if (active) setNextUp((data as { position?: PositionAnswer | null } | null)?.position ?? null); }, () => {});
    return () => { active = false; };
  }, [progress.complete, meta?.archived, workoutId, _props.session.user.id]);

  // ── Edit handlers (operate on this page's flat blocks state) ──
  const updateMovementField = async (movementId: string, patch: Partial<ProgramMovementV2>) => {
    let previous: ProgramMovementV2 | undefined;
    setBlocks(prev => prev.map(b => {
      const idx = b.movements.findIndex(m => m.id === movementId);
      if (idx < 0) return b;
      previous = b.movements[idx];
      return { ...b, movements: b.movements.map((m, i) => i === idx ? { ...m, ...patch } : m) };
    }));
    const { error } = await supabase.from('program_movements_v2').update(patch).eq('id', movementId);
    if (error && previous) {
      const restore = previous;
      setBlocks(prev => prev.map(b => ({ ...b, movements: b.movements.map(m => m.id === movementId ? restore : m) })));
      throw error;
    }
  };

  const updateBlockField = async (blockId: string, patch: Partial<ProgramBlockV2>) => {
    let previous: ProgramBlockV2 | undefined;
    setBlocks(prev => prev.map(b => {
      if (b.id !== blockId) return b;
      previous = b;
      return { ...b, ...patch };
    }));
    const { error } = await supabase.from('program_blocks_v2').update(patch).eq('id', blockId);
    if (error && previous) {
      const restore = previous;
      setBlocks(prev => prev.map(b => b.id === blockId ? restore : b));
      throw error;
    }
  };

  const addMovementToBlock = async (blockId: string) => {
    const blk = blocks.find(b => b.id === blockId);
    const maxSort = blk ? blk.movements.reduce((mx, m) => Math.max(mx, m.sort_order), -1) : -1;
    const { data, error } = await supabase
      .from('program_movements_v2')
      .insert({ block_id: blockId, movement: 'New movement', sort_order: maxSort + 1 })
      .select(MOVEMENT_SELECT)
      .single();
    if (error || !data) return;
    const nm = data as ProgramMovementV2;
    setBlocks(prev => prev.map(b => b.id === blockId ? { ...b, movements: [...b.movements, nm] } : b));
  };

  const removeMovementFromBlock = async (movementId: string) => {
    const { error } = await supabase.from('program_movements_v2').delete().eq('id', movementId);
    if (error) return;
    setBlocks(prev => prev.map(b => ({ ...b, movements: b.movements.filter(m => m.id !== movementId) })));
  };

  if (!workoutId) { navigate('/training-log', { replace: true }); return null; }

  const archived = !!meta?.archived;

  const here = workoutId ? position?.days[workoutId] : undefined;
  const title = meta
    ? `${meta.program_name}${here ? ` · ${here.short_name}` : ''}`
    : 'Training Day';

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1 style={{ fontSize: 16, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h1>
        </header>
        <div className="page-body">
          <div style={{ maxWidth: 720, margin: '0 auto', padding: '16px 0' }}>
            {loading ? (
              <div className="page-loading"><div className="loading-pulse" /></div>
            ) : blocks.length === 0 ? (
              <div className="workout-review-section" style={{ textAlign: 'center', padding: 32 }}>
                <p style={{ color: 'var(--text-dim)' }}>No blocks for this day.</p>
                <button className="auth-btn" onClick={() => meta ? navigate(`/programs/${meta.program_id}`) : navigate(-1)} style={{ marginTop: 16 }}>Back</button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => meta ? navigate(`/programs/${meta.program_id}`) : navigate('/training-log')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: '4px 0', marginBottom: 12, color: 'var(--accent)', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
                  Back to program
                </button>
                {archived && (
                  <div style={{ margin: '0 0 12px', padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface2)', fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                    <strong style={{ color: 'var(--text)' }}>Archived program. View only.</strong>{' '}
                    This day can&apos;t be logged or changed. Anything you logged is shown under each block.
                  </div>
                )}
                <V3DayView
                  blocks={blocks}
                  sourceId={workoutId}
                  workoutText={workoutText}
                  logging={logController}
                  readOnly={archived}
                  onUpdateMovement={archived ? undefined : updateMovementField}
                  onUpdateBlock={archived ? undefined : updateBlockField}
                  onAddMovement={archived ? undefined : addMovementToBlock}
                  onRemoveMovement={archived ? undefined : removeMovementFromBlock}
                  coachBar={archived ? undefined :
                    /* The always-visible sign on the chat's door (founder,
                       2026-10-10: "people might not be aware that the AI
                       coach exists inside the day"). One line under the
                       intent row; tap scrolls to the chat and focuses it. */
                    <button
                      type="button"
                      onClick={() => {
                        chatRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        chatRef.current?.querySelector('input')?.focus({ preventScroll: true });
                      }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                        background: 'var(--accent-glow)', border: '1px solid var(--accent)',
                        borderRadius: 11, padding: '11px 12px', marginBottom: 10,
                        cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', color: 'var(--text)',
                      }}
                    >
                      <span aria-hidden style={{ flex: 'none', fontSize: 15 }}>💬</span>
                      <span style={{ flex: 1 }}>
                        <span style={{ display: 'block', fontSize: 13.5, fontWeight: 600 }}>Ask the coach</span>
                        <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text-dim)', marginTop: 1 }}>
                          Questions, scaling — or change today&apos;s workout
                        </span>
                      </span>
                      <span style={{ flex: 'none', color: 'var(--accent)', fontWeight: 700 }}>→</span>
                    </button>
                  }
                />

                {!archived && progress.logged.length > 0 && (
                  <div className="settings-card day-progress-card" role="status" style={{ marginTop: 14, textAlign: 'left', ...(progress.complete ? { borderColor: '#34d399' } : null) }}>
                    {progress.complete ? (
                      <>
                        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>
                          Day complete{here ? ` · ${here.week_day}` : ''}
                        </div>
                        {progress.logged.map((b, i) => (
                          <div key={i} style={{ display: 'flex', gap: 10, fontSize: 13.5, lineHeight: 1.6 }}>
                            <span style={{ flex: 'none', width: 84, color: 'var(--text-dim)' }}>{b.label}</span>
                            <span style={{ flex: 1 }}>{b.line || 'Logged'}</span>
                          </div>
                        ))}
                        {nextUp?.next && nextUp.next.day_id !== workoutId && (
                          <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                            <div style={{ fontSize: 13.5 }}>
                              <strong>Next up: {nextUp.next.name}</strong>
                              {nextUp.next.summary ? <span style={{ color: 'var(--text-dim)' }}> · {nextUp.next.summary}</span> : null}
                            </div>
                            <button
                              type="button"
                              className="auth-btn"
                              style={{ marginTop: 10, padding: '9px 16px', fontSize: 13 }}
                              onClick={() => navigate(nextUp.opens_day_page ? `/day/${nextUp.next!.day_id}` : `/programs/${nextUp.program_id}`)}
                            >
                              Open it →
                            </button>
                          </div>
                        )}
                        {nextUp && !nextUp.next && (
                          <div style={{ marginTop: 10, fontSize: 13, color: 'var(--text-dim)' }}>
                            You&apos;re up to date. Your next week is written as this one is finished.
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ fontSize: 13.5, lineHeight: 1.55 }}>
                        <strong>{progress.logged.length} of {progress.total} blocks logged.</strong>{' '}
                        Still to log: {progress.left.join(', ')}.
                      </div>
                    )}
                  </div>
                )}

                {/* Ask the AI Coach about this day — the day is passed as context. */}
                {!archived && (
                  <div ref={chatRef}>
                    <CoachChat session={_props.session} workoutId={workoutId ?? null} onDayChanged={() => setReloadKey(k => k + 1)} />
                  </div>
                )}

                {/* Done — the day auto-completes as each block is saved; this
                    just leaves. (Log a block via its own Save on the card.) */}
                <button
                  className="auth-btn"
                  style={{ width: '100%', marginTop: 20, background: 'var(--surface2)', color: 'var(--text)' }}
                  onClick={() => meta ? navigate(`/programs/${meta.program_id}`) : navigate('/training-log')}
                >
                  {archived ? 'Back' : 'Done'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

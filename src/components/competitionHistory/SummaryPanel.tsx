/**
 * SummaryPanel — the "Summary" tab of a member's competition history.
 *
 * Every figure here comes from the server (competition-summary): the count
 * of workouts, the grid of average worldwide percentiles by time length and
 * barbell, the skill cost table and the three best results. This panel shows
 * them and works nothing out. Tap a best result → its workout detail.
 */

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import type { NormalizedCompetitionHistory, CompetitionWorkoutEntry } from '../../lib/competitionHistory';
import type { SummaryAnswer } from '../../../supabase/functions/_shared/competition-summary-answer.ts';
import WorkoutDetail from './WorkoutDetail';

const MONO = "'JetBrains Mono', monospace";
const UNREAD = 'Your competition summary could not be loaded just now. Try again.';

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 8 }}>
      {children}
    </div>
  );
}

function Grid({ answer }: { answer: SummaryAnswer }) {
  const allColumn = answer.columns.indexOf('All');
  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 16px 12px', flex: '1 1 320px', minWidth: 0 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', marginBottom: 2 }}>Competition performance</div>
      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 10 }}>
        Average worldwide percentile · {answer.grid_workouts} workout{answer.grid_workouts === 1 ? '' : 's'}
      </div>
      <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 5 }}>
        <thead>
          <tr>
            <td />
            {answer.columns.map((c) => (
              <td key={c} style={{ textAlign: 'center', fontSize: 10.5, color: 'var(--text-muted)', paddingBottom: 1 }}>{c}</td>
            ))}
          </tr>
        </thead>
        <tbody>
          {answer.grid.map((row) => (
            <tr key={row.key}>
              <td style={{ fontSize: 11.5, color: 'var(--text-dim)', fontWeight: 600, width: 76 }}>{row.label}</td>
              {row.cells.map((cell, i) => {
                const isAll = i === allColumn;
                const isWeak = answer.weakest_column === i && cell.percentile != null;
                return (
                  <td key={answer.columns[i]} style={{
                    background: isAll ? 'var(--surface2, rgba(255,255,255,0.06))' : 'var(--bg, #101013)',
                    border: isWeak ? '1px solid var(--accent)' : isAll ? '1px solid var(--border)' : '1px solid transparent',
                    borderRadius: 7, padding: '7px 4px', textAlign: 'center',
                  }}>
                    <div style={{ fontFamily: MONO, fontSize: 14.5, fontWeight: 700, color: isWeak ? 'var(--accent)' : 'var(--text)' }}>
                      {cell.percentile ?? '—'}
                    </div>
                    <div style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{cell.workouts > 0 ? `${cell.workouts} ev` : ''}</div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SkillCost({ skills }: { skills: SummaryAnswer['skills'] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (skills.length === 0) return null;
  const toggle = (skill: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(skill)) next.delete(skill); else next.add(skill);
    return next;
  });
  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px 10px', marginTop: 14 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', marginBottom: 2 }}>Skill cost</div>
      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 10 }}>
        Average worldwide percentile when the movement appears vs your competition overall · ranked by cost · tap a row for the workouts
      </div>
      {skills.map((s) => {
        const isOpen = open.has(s.skill);
        const costly = s.cost === 'costly';
        const color = costly ? 'var(--accent)' : s.cost === 'mild' ? '#e8a33d' : 'var(--text-muted)';
        return (
          <div key={s.skill}>
            <div
              onClick={() => toggle(s.skill)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer',
                background: 'var(--bg, #101013)', border: costly ? '1px solid var(--accent)' : '1px solid transparent',
                borderRadius: 7, padding: '7px 12px', marginBottom: 4,
              }}
            >
              <span style={{ fontSize: 12, color: 'var(--text-dim)', flex: 1 }}>{s.skill}</span>
              <span style={{ fontFamily: MONO, fontSize: 13.5, fontWeight: 700, color: costly ? 'var(--accent)' : 'var(--text)' }}>{s.percentile}</span>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>· {s.workouts} ev</span>
              <span style={{ fontFamily: MONO, fontSize: 12, color, width: 44, textAlign: 'right' }}>
                {s.difference > 0 ? '+' : '−'}{String(s.difference).replace('-', '')}
              </span>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{isOpen ? '▴' : '▾'}</span>
            </div>
            {isOpen && (
              <div style={{ margin: '2px 0 8px', padding: '6px 12px 6px 14px', borderLeft: '2px solid var(--border)' }}>
                {s.results.map((r) => (
                  <div key={r.label} style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.7, fontFamily: MONO }}>
                    {r.label} · {r.percentile}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function SummaryPanel({
  name,
  seasonsCompeted,
  history,
  refreshKey,
}: {
  /** Linked athletes: their name and seasons, as the competition service
   *  gives them. Unlinked athletes with logged results have neither. */
  name?: string;
  seasonsCompeted?: number;
  /** Only used to open a best result's workout detail. */
  history: NormalizedCompetitionHistory;
  /** Changes when the member logs a result or links, so the figures are read again. */
  refreshKey?: unknown;
}) {
  const [selectedWorkout, setSelectedWorkout] = useState<CompetitionWorkoutEntry | null>(null);
  const [answer, setAnswer] = useState<SummaryAnswer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.functions.invoke<{ summary?: SummaryAnswer; error?: string }>(
        'competition-summary', { body: {} },
      );
      if (cancelled) return;
      if (error || !data?.summary) {
        setAnswer(null);
        setLoadError(data?.error ?? UNREAD);
        return;
      }
      setLoadError(null);
      setAnswer(data.summary);
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  if (loadError) return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>{loadError}</div>;
  if (!answer) return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>Loading summary…</div>;

  const total = answer.total_workouts;
  return (
    <div>
      {name ? (
        <>
          <div style={{ fontSize: 18, fontWeight: 700 }}>{name}</div>
          <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 2 }}>
            {seasonsCompeted ?? 0} season{seasonsCompeted === 1 ? '' : 's'}
            {total > 0 ? ` · ${total} competition workout${total === 1 ? '' : 's'}` : ''}
          </div>
        </>
      ) : (
        <div style={{ fontSize: 18, fontWeight: 700 }}>
          {total} logged workout{total === 1 ? '' : 's'}
        </div>
      )}

      {answer.grid_workouts > 0 && (
        <div style={{ marginTop: 20 }}>
          <Grid answer={answer} />
          <SkillCost skills={answer.skills} />
        </div>
      )}

      {answer.best.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <SectionLabel>Best results</SectionLabel>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {answer.best.map((b) => {
              const entry = history.byId[b.competition_workout_id];
              return (
                <button
                  key={b.competition_workout_id}
                  type="button"
                  disabled={!entry}
                  onClick={() => entry && setSelectedWorkout(entry)}
                  style={{
                    textAlign: 'left', padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 6,
                    background: 'var(--bg)', color: 'var(--text)', cursor: entry ? 'pointer' : 'default',
                    fontFamily: 'inherit', width: '100%',
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{b.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                    {b.score} · {b.finish}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {selectedWorkout && (
        <WorkoutDetail entry={selectedWorkout} onClose={() => setSelectedWorkout(null)} />
      )}
    </div>
  );
}

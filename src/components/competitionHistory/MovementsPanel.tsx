/**
 * MovementsPanel — the "All Movements" tab of /competition-history. Every
 * movement the athlete has competed with, grouped by level, with the average
 * worldwide percentile of the workouts that include it.
 *
 * Every figure, the dot colour and both orders come from the server
 * (competition-movements). This panel shows them and works nothing out.
 * Tap a row → the Map filtered to that movement.
 */

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { STAGE_ABBR, prettyMovementName } from '../../lib/competitionHistory';

interface MovementRow {
  name: string;
  workouts: number;
  worldwide_percentile: number | null;
  band: 'red' | 'yellow' | 'green' | null;
  logged: boolean;
}
interface MovementsAnswer {
  movement_count: number;
  min_workouts_for_read: number;
  levels: Array<{ stage: string; weakest_first: MovementRow[]; by_frequency: MovementRow[] }>;
}

const BAND_COLOR = { red: '#e5484d', yellow: '#d9a40e', green: '#2ec486' } as const;

function Dot({ band }: { band: MovementRow['band'] }) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: 8,
        height: 8,
        borderRadius: '50%',
        background: band == null ? 'var(--border)' : BAND_COLOR[band],
        flexShrink: 0,
      }}
    />
  );
}

/** 96 → "96th", 1 → "1st", 83 → "83rd", 11 → "11th". */
function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function sortBtnStyle(active: boolean) {
  return {
    fontSize: 12,
    padding: '3px 8px',
    borderRadius: 6,
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    background: active ? 'var(--accent)' : 'var(--surface2)',
    color: active ? '#fff' : 'var(--text)',
    cursor: 'pointer',
    fontFamily: 'inherit' as const,
  };
}

export default function MovementsPanel({
  refreshKey,
  onPick,
}: {
  /** Changes when the member logs a result, so the figures are read again. */
  refreshKey?: unknown;
  onPick: (movement: string) => void;
}) {
  const [sortMode, setSortMode] = useState<'weakest' | 'frequency'>('weakest');
  // Levels collapse by default; tap a level header to open it.
  const [openStages, setOpenStages] = useState<Set<string>>(new Set());
  const toggleStage = (stage: string) =>
    setOpenStages((prev) => {
      const next = new Set(prev);
      if (next.has(stage)) next.delete(stage); else next.add(stage);
      return next;
    });

  const [answer, setAnswer] = useState<MovementsAnswer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.functions.invoke<{ movements?: MovementsAnswer; error?: string }>(
        'competition-movements', { body: {} },
      );
      if (cancelled) return;
      if (error || !data?.movements) {
        setAnswer(null);
        setLoadError(data?.error ?? 'Your movement figures could not be loaded just now. Try again.');
        return;
      }
      setLoadError(null);
      setAnswer(data.movements);
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  if (loadError) {
    return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>{loadError}</div>;
  }
  if (!answer) {
    return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>Loading movements…</div>;
  }
  if (answer.levels.length === 0) {
    return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>No movement data yet.</div>;
  }
  const movementCount = answer.movement_count;
  const sections = answer.levels.map((l) => ({
    stage: l.stage,
    items: sortMode === 'frequency' ? l.by_frequency : l.weakest_first,
  }));

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>
          {movementCount} movement{movementCount === 1 ? '' : 's'} — % is your average worldwide percentile on workouts that include it ({answer.min_workouts_for_read}+ for a read), by level.
        </span>
        <span style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
          <button type="button" onClick={() => setSortMode('weakest')} style={sortBtnStyle(sortMode === 'weakest')}>Weakest first</button>
          <button type="button" onClick={() => setSortMode('frequency')} style={sortBtnStyle(sortMode === 'frequency')}>By frequency</button>
        </span>
      </div>

      {sections.map((sec) => {
        const isOpen = openStages.has(sec.stage);
        return (
        <div key={sec.stage} style={{ marginBottom: 4 }}>
          <button
            type="button"
            onClick={() => toggleStage(sec.stage)}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, width: '100%',
              padding: '8px 6px', background: 'none', border: 'none',
              borderBottom: '1px solid var(--border)', cursor: 'pointer',
              fontFamily: 'inherit', textAlign: 'left',
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.5px', color: 'var(--text-muted)' }}>
              {STAGE_ABBR[sec.stage] ?? sec.stage}
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>({sec.items.length})</span>
            <span style={{ marginLeft: 'auto', color: 'var(--text-dim)', fontSize: 12, width: 12, textAlign: 'center' }}>{isOpen ? '▾' : '▸'}</span>
          </button>
          {isOpen && (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {sec.items.map((it) => (
              <button
                key={`${sec.stage}-${it.name}`}
                type="button"
                onClick={() => onPick(it.name)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                  padding: '7px 6px', background: 'none', border: 'none',
                  borderBottom: '1px solid var(--border)', color: 'var(--text)',
                  cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, textAlign: 'left',
                }}
              >
                <Dot band={it.band} />
                <span style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{prettyMovementName(it.name)}</span>
                <span style={{ color: 'var(--text-dim)', flexShrink: 0, fontSize: 12 }}>
                  ({it.workouts}) {it.worldwide_percentile != null ? `${ordinal(it.worldwide_percentile)} percentile` : '—'}
                  {it.logged && <span style={{ marginLeft: 5, fontSize: 10, color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 3, padding: '0 4px', textTransform: 'uppercase', letterSpacing: '.3px' }}>logged</span>}
                </span>
              </button>
            ))}
          </div>
          )}
        </div>
        );
      })}
    </div>
  );
}

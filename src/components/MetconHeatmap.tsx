import { useState } from 'react';
import type { MetconsAnswer } from '../../supabase/functions/_shared/training-metcons-answer.ts';

type HeatmapCell = MetconsAnswer['heat']['cells'][number];
type DrillDownItem = MetconsAnswer['history'][number];

const TIME_DOMAINS = ['short', 'medium', 'long'] as const;
const TD_LABELS: Record<string, string> = { short: 'Short', medium: 'Medium', long: 'Long' };

function percentileColor(p: number): string {
  if (p >= 80) return 'rgba(34,197,94,.7)';
  if (p >= 60) return 'rgba(34,197,94,.35)';
  if (p >= 40) return 'rgba(250,204,21,.35)';
  if (p >= 20) return 'rgba(239,68,68,.3)';
  return 'rgba(239,68,68,.5)';
}

function percentileTextColor(p: number): string {
  if (p >= 80) return '#4ade80';
  if (p >= 60) return '#86efac';
  if (p >= 40) return '#facc15';
  if (p >= 20) return '#fca5a5';
  return '#f87171';
}

export default function MetconHeatmap({ heat, history }: { heat: MetconsAnswer['heat']; history: MetconsAnswer['history'] }) {
  // The server (training-metcons-answer.ts) sends every movement × time-domain
  // cell with at least one logged metcon, each metcon counted once.
  // `avg_percentile` is null on cells whose metcons all lack a percentile —
  // those render as "did the work, no benchmark". `scored` lists the cell's
  // scored metcons, newest first, for the drill-down.
  const cells = heat.cells;
  const [drillDown, setDrillDown] = useState<{ movement: string; td: string } | null>(null);
  const [expandedBlockId, setExpandedBlockId] = useState<string | null>(null);

  const movements = heat.movements;
  const cellMap = new Map<string, HeatmapCell>();
  for (const c of cells) {
    cellMap.set(`${c.movement}|${c.time_domain}`, c);
  }
  const drillItems: DrillDownItem[] = drillDown
    ? (cellMap.get(`${drillDown.movement}|${drillDown.td}`)?.scored ?? [])
      .map(id => history.find(h => h.id === id))
      .filter((h): h is DrillDownItem => !!h)
    : [];

  function openDrillDown(movement: string, td: string) {
    setDrillDown({ movement, td });
  }

  if (cells.length === 0) {
    return (
      <div className="engine-empty">
        <div className="engine-empty-title">No Metcon Data Yet</div>
        <div className="engine-empty-desc">
          Log scored metcon workouts to build your heat map. It fills in over time as you train.
        </div>
      </div>
    );
  }

  // Drill-down overlay
  if (drillDown) {
    return (
      <div className="engine-section">
        <button
          className="engine-btn engine-btn-secondary engine-btn-sm"
          onClick={() => setDrillDown(null)}
          style={{ alignSelf: 'flex-start' }}
        >
          Back
        </button>
        <h3 className="engine-header">
          {drillDown.movement} — {TD_LABELS[drillDown.td]}
        </h3>
        {drillItems.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No results found.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {drillItems.map((item) => {
              const isExpanded = expandedBlockId === item.id;
              return (
                <div
                  key={item.id}
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedBlockId(isExpanded ? null : item.id)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      padding: '12px 16px',
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text)',
                      fontFamily: 'inherit',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: 15,
                      fontWeight: 700,
                      color: percentileTextColor(item.percentile ?? 0),
                      minWidth: 36,
                    }}>
                      {item.percentile}
                    </span>
                    <span style={{ flex: 1, fontSize: 14, color: 'var(--text)' }}>
                      {item.label || 'Metcon'}
                    </span>
                    <span style={{
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: 13,
                      color: 'var(--text-dim)',
                    }}>
                      {item.score || '—'}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {item.date ? new Date(item.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 4 }}>
                      {isExpanded ? '▲' : '▼'}
                    </span>
                  </button>
                  {isExpanded && (
                    <div style={{
                      padding: '12px 16px',
                      borderTop: '1px solid var(--border)',
                      background: 'var(--surface2)',
                    }}>
                      {item.text ? (
                        <pre style={{
                          margin: 0,
                          fontFamily: 'inherit',
                          fontSize: 13,
                          lineHeight: 1.6,
                          color: 'var(--text-dim)',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}>
                          {item.text}
                        </pre>
                      ) : (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>
                          No workout details saved.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Heat map grid
  return (
    <div className="engine-section">
      {movements.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: 24 }}>
          No metcon data yet.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{
            width: '100%',
            borderCollapse: 'separate',
            borderSpacing: 4,
            fontFamily: "'Outfit', sans-serif",
          }}>
            <thead>
              <tr>
                <th style={{
                  textAlign: 'left',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--text-muted)',
                  textTransform: 'uppercase',
                  letterSpacing: '.5px',
                  padding: '8px 12px',
                }}>
                  Movement
                </th>
                {TIME_DOMAINS.map(td => (
                  <th key={td} style={{
                    textAlign: 'center',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '.5px',
                    padding: '8px 12px',
                    minWidth: 60,
                  }}>
                    {TD_LABELS[td]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {movements.map(movement => (
                <tr key={movement}>
                  <td style={{
                    fontSize: 14,
                    fontWeight: 600,
                    color: 'var(--text)',
                    padding: '10px 8px',
                    maxWidth: 140,
                    wordBreak: 'break-word',
                  }}>
                    {movement}
                  </td>
                  {TIME_DOMAINS.map(td => {
                    const cell = cellMap.get(`${movement}|${td}`);
                    // Three states, single layout:
                    //  1. no cell / N=0 → muted "—", no count
                    //  2. N>0, percentile null → muted "—" + count (did the work, no benchmark)
                    //  3. N>0, percentile set → colored bg, percentile big, count small
                    if (!cell || cell.count <= 0) {
                      return (
                        <td key={td} style={{
                          textAlign: 'center',
                          padding: '10px 8px',
                          borderRadius: 6,
                          background: 'var(--surface2)',
                        }}>
                          <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>—</span>
                        </td>
                      );
                    }
                    const hasPercentile = cell.avg_percentile != null;
                    return (
                      <td
                        key={td}
                        onClick={hasPercentile ? () => openDrillDown(movement, td) : undefined}
                        style={{
                          textAlign: 'center',
                          padding: '10px 8px',
                          borderRadius: 6,
                          background: hasPercentile ? percentileColor(cell.avg_percentile!) : 'var(--surface2)',
                          cursor: hasPercentile ? 'pointer' : 'default',
                          transition: 'opacity .15s',
                        }}
                      >
                        <div style={{
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: 15,
                          fontWeight: 700,
                          color: hasPercentile ? percentileTextColor(cell.avg_percentile!) : 'var(--text-muted)',
                        }}>
                          {hasPercentile ? cell.avg_percentile : '—'}
                        </div>
                        <div style={{
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          marginTop: 2,
                        }}>
                          {cell.count}x
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

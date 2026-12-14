import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import Nav from '../components/Nav';
import {
  loadCompletedSessions,
  loadTimeTrialBaselines,
  loadAllTimeTrials,
  type EngineWorkoutSession,
  type EngineTimeTrial,
} from '../lib/engineService';
import EnginePaywall from '../components/engine/EnginePaywall';
import { useEntitlements } from '../hooks/useEntitlements';
import { ChevronLeft, Clock, Activity, ArrowLeft } from 'lucide-react';
// ONE CALCULATION (founder, 2026-11-11): the formulas live in the shared
// module the sequencer's diagnosis also uses, so what the athlete sees here
// is exactly what the AI is given.
import {
  availableWorkRestRatios,
  calculatePace,
  comparisons as computeComparisons,
  energySystemPaces,
  heartRate as computeHeartRate,
  inUnit,
  machineUnit,
  overview as computeOverview,
  personalRecords,
  workRest as computeWorkRest,
} from '../../supabase/functions/_shared/engine-analytics.ts';

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Adaptive-precision formatter for analytics values. Keeps enough decimals
 * to preserve signal for small-magnitude metrics (e.g. miles) while staying
 * readable for large cal/meter values. Always keeps at least 1 decimal so
 * averages retain precision.
 *
 *   v < 1      → 3 decimals   0.142
 *   1 ≤ v < 10 → 2 decimals   1.42
 *   v ≥ 10     → 1 decimal    18.5, 285.0
 */
function formatCompactNumber(value: number | null | undefined): string {
  if (value == null || !isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs < 1) return value.toFixed(3);
  if (abs < 10) return value.toFixed(2);
  return value.toFixed(1);
}

// ── Types ────────────────────────────────────────────────────────────

type View =
  | 'menu'
  | 'overview'
  | 'history'
  | 'comparisons'
  | 'time-trials'
  | 'targets'
  | 'records'
  | 'heart-rate'
  | 'work-rest';

// ── Helpers ──────────────────────────────────────────────────────────

function dayTypeBadge(dayType: string): string {
  switch (dayType) {
    case 'endurance': case 'endurance_long': case 'interval': case 'max_aerobic_power': case 'hybrid_aerobic': return 'engine-badge--endurance';
    case 'threshold': case 'threshold_stepped': case 'anaerobic': case 'descending_devour': case 'ascending': return 'engine-badge--strength';
    case 'polarized': case 'flux': case 'flux_stages': case 'rocket_races_a': case 'rocket_races_b': case 'afterburner': return 'engine-badge--power';
    case 'time_trial': case 'devour': case 'ascending_devour': case 'infinity': case 'towers': case 'synthesis': case 'atomic': case 'hybrid_anaerobic': return 'engine-badge--hypertrophy';
    default: return 'engine-badge--default';
  }
}

// Session and trial dates are calendar dates (YYYY-MM-DD). `new Date()` reads
// those as UTC midnight, which shows the previous day west of UTC, so parse
// them as local dates.
function parseDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
}

function formatDate(iso: string): string {
  return parseDate(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function pctColor(ratio: number): string {
  if (ratio >= 1.05) return '#4ade80';
  if (ratio >= 0.95) return 'var(--text)';
  if (ratio >= 0.85) return '#facc15';
  return '#f87171';
}

function barWidth(value: number, max: number): string {
  if (max <= 0) return '0%';
  return `${Math.min((value / max) * 100, 100)}%`;
}

function formatModality(mod: string): string {
  return mod.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function formatDayType(dt: string): string {
  return dt.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// ── Shared components ────────────────────────────────────────────────

function PillSelector({ items, selected, onSelect, label }: {
  items: string[];
  selected: string;
  onSelect: (v: string) => void;
  label?: string;
}) {
  return (
    <div className="engine-card" style={{ padding: 16 }}>
      {label && <div className="ea-pill-label">{label}</div>}
      <div className="ea-pills">
        {items.map(item => (
          <button
            key={item}
            className={'ea-pill' + (selected === item ? ' active' : '')}
            onClick={() => onSelect(item)}
          >
            {formatModality(item)}
          </button>
        ))}
      </div>
    </div>
  );
}

function PillMultiSelector({ items, selected, onToggle, label }: {
  items: string[];
  selected: string[];
  onToggle: (v: string) => void;
  label?: string;
}) {
  return (
    <div className="engine-card" style={{ padding: 16 }}>
      {label && <div className="ea-pill-label">{label}</div>}
      <div className="ea-pills">
        {items.map(item => (
          <button
            key={item}
            className={'ea-pill' + (selected.includes(item) ? ' active' : '')}
            onClick={() => onToggle(item)}
          >
            {formatDayType(item)}
          </button>
        ))}
      </div>
    </div>
  );
}

function HorizontalBarChart({ data, labels, maxValue, unit = '' }: {
  data: number[];
  labels: string[];
  maxValue: number;
  unit?: string;
}) {
  return (
    <div>
      {data.map((value, i) => {
        const pct = maxValue > 0 ? (value / maxValue) * 100 : 0;
        return (
          <div key={i} className="ea-bar-row">
            <span className="ea-bar-label" title={labels[i]}>{labels[i]}</span>
            <div className="ea-bar-track">
              <div className="ea-bar-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="ea-bar-value">{formatCompactNumber(value)}{unit}</span>
          </div>
        );
      })}
    </div>
  );
}

function ViewHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="ea-view-header">
      <button
        className="engine-btn engine-btn-secondary engine-btn-sm"
        onClick={onBack}
      >
        <ArrowLeft size={14} /> Back
      </button>
      <h3 className="engine-header" style={{ margin: 0 }}>{title}</h3>
    </div>
  );
}

// ── Main Component ───────────────────────────────────────────────────

export default function EngineAnalyticsPage({ session }: { session: Session }) {
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>('menu');

  // Data
  const [sessions, setSessions] = useState<EngineWorkoutSession[]>([]);
  const [baselines, setBaselines] = useState<EngineTimeTrial[]>([]);
  const [allTrials, setAllTrials] = useState<EngineTimeTrial[]>([]);
  const { hasFeature, hasEngineAccess } = useEntitlements(session.user.id);
  // An athlete whose Engine access has lapsed can still look back at their
  // own sessions here, read-only (founder, 2026-12-13: it makes them more
  // likely to come back). Starting a workout, the dashboard and the training
  // days stay behind the subscription. hasAccess is computed below, once the
  // sessions are loaded.

  // View-level state
  const [selModality, setSelModality] = useState('');
  const [selDayType, setSelDayType] = useState('');
  const [selDayTypes, setSelDayTypes] = useState<string[]>([]);
  const [selMetric, setSelMetric] = useState<string>('output');
  const [selRatios, setSelRatios] = useState<string[]>([]);

  useEffect(() => {
    (async () => {
      const [sessResult, blResult, allTrialResult] = await Promise.allSettled([
        loadCompletedSessions(),
        loadTimeTrialBaselines(),
        loadAllTimeTrials(),
      ]);
      if (sessResult.status === 'fulfilled') setSessions(sessResult.value);
      if (blResult.status === 'fulfilled') setBaselines(blResult.value);
      if (allTrialResult.status === 'fulfilled') setAllTrials(allTrialResult.value);
      setLoading(false);
    })();
  }, [session.user.id]);

  const lookBack = !hasEngineAccess && sessions.length > 0;
  const hasAccess = hasEngineAccess || lookBack;

  // Reset sub-selectors when switching views
  function goTo(v: View) {
    setSelModality('');
    setSelDayType('');
    setSelDayTypes([]);
    // HR Analytics has its own metric ids; 'output' matched none of them, so
    // the view opened on "No heart rate data" with no pill selected.
    setSelMetric(v === 'heart-rate' ? 'avg_hr' : 'output');
    setSelRatios([]);
    setView(v);
  }

  // ── Derived data ──

  const totalSessions = sessions.length;
  const regularSessions = useMemo(() => sessions.filter(s => s.day_type !== 'time_trial'), [sessions]);

  const ov = useMemo(() => computeOverview(sessions, allTrials), [sessions, allTrials]);
  const avgRatio = ov.avg_performance ?? 0;
  const avgRPE = ov.avg_rpe ?? 0;

  // Unique modalities/day types from sessions
  const availableModalities = useMemo(() => {
    const set = new Set<string>();
    regularSessions.forEach(s => { if (s.modality) set.add(s.modality); });
    return Array.from(set).sort();
  }, [regularSessions]);

  const availableDayTypes = useMemo(() => {
    const set = new Set<string>();
    regularSessions.forEach(s => {
      if (s.day_type && (!selModality || s.modality === selModality)) set.add(s.day_type);
    });
    return Array.from(set).sort();
  }, [regularSessions, selModality]);

  // Group sessions by day type & modality
  const byDayType = useMemo(() => {
    const map = new Map<string, EngineWorkoutSession[]>();
    for (const s of regularSessions) {
      const dt = s.day_type ?? 'unknown';
      if (!map.has(dt)) map.set(dt, []);
      map.get(dt)!.push(s);
    }
    return map;
  }, [regularSessions]);

  const byModality = useMemo(() => {
    const map = new Map<string, EngineWorkoutSession[]>();
    for (const s of regularSessions) {
      const mod = s.modality ?? 'unknown';
      if (!map.has(mod)) map.set(mod, []);
      map.get(mod)!.push(s);
    }
    return map;
  }, [regularSessions]);

  const dayTypes = Array.from(byDayType.keys()).sort();
  const modalities = Array.from(byModality.keys()).sort();

  // ── Summary: Energy System Ratios ──

  const energy = useMemo(
    () => (selModality ? energySystemPaces(regularSessions, allTrials, selModality) : null),
    [regularSessions, allTrials, selModality],
  );
  const summaryRatios = {
    glycolytic: energy?.glycolytic ?? null,
    aerobic: energy?.aerobic ?? null,
    systems: energy?.systems ?? null,
  };
  const paceStats = {
    peak: energy?.peak ?? null,
    average: energy?.average ?? null,
    units: energy?.units ?? '',
  };

  // ── Render: Menu (landing) ──

  function renderMenu() {
    const options: { id: View; title: string; desc: string }[] = [
      { id: 'overview', title: 'Overview', desc: 'Summary stats, breakdowns, ratios' },
      { id: 'history', title: 'My History', desc: 'Filtered trends by modality & type' },
      { id: 'comparisons', title: 'Comparisons', desc: 'Side-by-side day type analysis' },
      { id: 'time-trials', title: 'Time Trials', desc: 'Baseline progression charts' },
      { id: 'targets', title: 'Targets vs Actual', desc: 'Performance against targets' },
      { id: 'records', title: 'Personal Records', desc: 'Best pace per day type' },
      { id: 'heart-rate', title: 'HR Analytics', desc: 'Heart rate & efficiency' },
      { id: 'work-rest', title: 'Work:Rest Ratio', desc: 'Interval structure analysis' },
    ];

    return (
      <div className="engine-section">
        {/* Quick summary */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 10 }}>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value">{regularSessions.length}</div>
            <div className="engine-stat-label">Workouts</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value">{allTrials.length}</div>
            <div className="engine-stat-label">Time Trials</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value" style={{ color: avgRatio > 0 ? pctColor(avgRatio) : undefined }}>
              {avgRatio > 0 ? `${(avgRatio * 100).toFixed(0)}%` : '—'}
            </div>
            <div className="engine-stat-label">Avg Perf</div>
          </div>
        </div>

        {/* Analytics menu */}
        <h3 className="engine-header">Analytics</h3>
        <div className="ea-menu-grid">
          {options.map(opt => (
            <button key={opt.id} className="ea-menu-card" onClick={() => goTo(opt.id)}>
              <span className="ea-menu-card-title">{opt.title}</span>
              <span className="ea-menu-card-desc">{opt.desc}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // ── Render: Overview ──

  function renderOverview() {
    return (
      <div className="engine-section">
        <ViewHeader title="Overview" onBack={() => goTo('menu')} />

        {/* Stats grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10 }}>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value">{totalSessions}</div>
            <div className="engine-stat-label">Sessions</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value" style={{ color: avgRatio > 0 ? pctColor(avgRatio) : undefined }}>
              {avgRatio > 0 ? `${(avgRatio * 100).toFixed(0)}%` : '—'}
            </div>
            <div className="engine-stat-label">Avg Performance</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value">{avgRPE > 0 ? avgRPE.toFixed(1) : '—'}</div>
            <div className="engine-stat-label">Avg RPE</div>
          </div>
        </div>

        <hr className="engine-divider" />

        {/* Sessions by modality */}
        <h3 className="engine-header">Sessions by Equipment</h3>
        {modalities.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No sessions recorded yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {modalities.map(mod => {
              const count = byModality.get(mod)?.length ?? 0;
              return (
                <div key={mod} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-dim)', minWidth: 90, textTransform: 'capitalize' }}>
                    {formatModality(mod)}
                  </span>
                  <div style={{ flex: 1 }}>
                    <div className="engine-progress-bar" style={{ height: 8 }}>
                      <div className="engine-progress-fill" style={{ width: barWidth(count, regularSessions.length), borderRadius: 4 }} />
                    </div>
                  </div>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, color: 'var(--text-dim)', minWidth: 28, textAlign: 'right' }}>
                    {count}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <hr className="engine-divider" />

        {/* Sessions by day type */}
        <h3 className="engine-header">Sessions by Day Type</h3>
        {dayTypes.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No sessions recorded yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {dayTypes.map(dt => {
              const count = byDayType.get(dt)?.length ?? 0;
              return (
                <div key={dt} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span className={'engine-badge ' + dayTypeBadge(dt)} style={{ width: 160, textAlign: 'center', flexShrink: 0 }}>
                    {dt.replace(/_/g, ' ')}
                  </span>
                  <div style={{ flex: 1 }}>
                    <div className="engine-progress-bar" style={{ height: 8 }}>
                      <div className="engine-progress-fill" style={{ width: barWidth(count, regularSessions.length), borderRadius: 4 }} />
                    </div>
                  </div>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, color: 'var(--text-dim)', minWidth: 28, textAlign: 'right' }}>
                    {count}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <hr className="engine-divider" />

        {/* Energy System Ratios + Pace Stats */}
        <h3 className="engine-header">Energy System Paces</h3>
        {availableModalities.length > 0 ? (
          <>
            <PillSelector items={availableModalities} selected={selModality} onSelect={setSelModality} label="Select Modality" />
            {/* Pace bars share ONE denominator (the time trial) and scale to
                the tallest bar, with the 1.00× baseline drawn as a reference
                — proportions finally match the numbers (founder revision,
                2026-10-02). Systems is a different denominator, so it is NOT
                a bar: it gets the hero box below. */}
            {selModality && (summaryRatios.glycolytic !== null || summaryRatios.aerobic !== null) && (() => {
              const maxRatio = Math.max(summaryRatios.glycolytic ?? 0, summaryRatios.aerobic ?? 0, 1);
              const h = (v: number) => `${Math.max((v / maxRatio) * 100, 3)}%`;
              return (
                <div className="engine-card">
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', textAlign: 'center', marginBottom: 4 }}>
                    Each bar is a multiple of your time-trial pace.
                  </div>
                  <div className="ea-ratio-bars">
                    <div className="ea-ratio-col">
                      <div className="ea-ratio-value" style={{ color: 'var(--text-dim)' }}>1.00&times;</div>
                      <div className="ea-ratio-bar-bg">
                        <div className="ea-ratio-bar-fill" style={{ height: h(1), background: 'var(--surface)', border: '1px dashed var(--text-muted)', boxSizing: 'border-box' }} />
                      </div>
                      <div className="ea-ratio-label">Time Trial</div>
                      <div className="ea-ratio-sub">your baseline</div>
                    </div>
                    {summaryRatios.aerobic !== null && (
                      <div className="ea-ratio-col">
                        <div className="ea-ratio-value">{summaryRatios.aerobic.toFixed(2)}&times;</div>
                        <div className="ea-ratio-bar-bg">
                          <div className="ea-ratio-bar-fill" style={{ height: h(summaryRatios.aerobic) }} />
                        </div>
                        <div className="ea-ratio-label">Aerobic</div>
                        <div className="ea-ratio-sub">max aerobic vs TT</div>
                      </div>
                    )}
                    {summaryRatios.glycolytic !== null && (
                      <div className="ea-ratio-col">
                        <div className="ea-ratio-value">{summaryRatios.glycolytic.toFixed(2)}&times;</div>
                        <div className="ea-ratio-bar-bg">
                          <div className="ea-ratio-bar-fill" style={{ height: h(summaryRatios.glycolytic) }} />
                        </div>
                        <div className="ea-ratio-label">Glycolytic</div>
                        <div className="ea-ratio-sub">anaerobic vs TT</div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
            {/* The headline number — a concept, not a bar: the gap between
                the two engines. Immune to time-trial re-baselines by
                construction (both terms share the denominator). */}
            {selModality && summaryRatios.systems !== null && (
              <div className="engine-card" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text)' }}>
                  Energy Systems Ratio
                </div>
                <div className="engine-stat-value" style={{ fontSize: 30, margin: '6px 0' }}>
                  {summaryRatios.systems.toFixed(2)}&times;
                </div>
                <p style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-dim)', maxWidth: '46ch', margin: '0 auto' }}>
                  Your anaerobic pace against your max aerobic pace — the{' '}
                  <strong style={{ color: 'var(--text)' }}>glycolytic reserve</strong>: the gap between what you can
                  produce in a burst and what you can sustain. The program trains both ends, and this number is how
                  you watch them move relative to each other.
                </p>
              </div>
            )}
            {selModality && summaryRatios.glycolytic === null && summaryRatios.aerobic === null && summaryRatios.systems === null && (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center' }}>
                Need anaerobic, max aerobic power, or time trial data for this modality to calculate ratios.
              </div>
            )}
            {selModality && paceStats.peak !== null && (
              <div className="engine-card" style={{ display: 'flex', gap: 24, justifyContent: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>{formatCompactNumber(paceStats.peak!)}</div>
                  <div className="engine-stat-label">Peak Pace ({paceStats.units}/min)</div>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>{formatCompactNumber(paceStats.average!)}</div>
                  <div className="engine-stat-label">Avg Pace ({paceStats.units}/min)</div>
                </div>
              </div>
            )}
          </>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Complete workouts to see energy system ratios.</div>
        )}
      </div>
    );
  }

  // ── Render: Filtered History ──

  function renderHistory() {
    // One unit per machine (its main unit), so one chart never mixes units.
    const filteredSessions = (!selDayType || !selModality) ? [] :
      inUnit(regularSessions, machineUnit(regularSessions, allTrials, selModality)).filter(s =>
        s.day_type === selDayType && s.modality === selModality
      ).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    if (regularSessions.length === 0) {
      return (
        <div className="engine-section">
          <ViewHeader title="My History" onBack={() => goTo('menu')} />
          <div className="engine-empty">
            <Clock size={32} />
            <div className="engine-empty-title">No Sessions Yet</div>
            <div className="engine-empty-desc">Complete a training day to see your workout history here.</div>
          </div>
        </div>
      );
    }

    return (
      <div className="engine-section">
        <ViewHeader title="My History" onBack={() => goTo('menu')} />

        <PillSelector items={availableModalities} selected={selModality} onSelect={(v) => { setSelModality(v); setSelDayType(''); }} label="Select Modality" />

        {selModality && (
          <PillSelector
            items={availableDayTypes}
            selected={selDayType}
            onSelect={setSelDayType}
            label="Select Day Type"
          />
        )}

        {selDayType && selModality && filteredSessions.length > 0 && (
          <>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center' }}>
              {filteredSessions.length} session{filteredSessions.length !== 1 ? 's' : ''}
            </div>

            {/* Metric toggle */}
            <div className="engine-card" style={{ padding: 12 }}>
              <div className="ea-pills">
                <button className={'ea-pill' + (selMetric === 'output' ? ' active' : '')} onClick={() => setSelMetric('output')}>Output</button>
                <button className={'ea-pill' + (selMetric === 'pace' ? ' active' : '')} onClick={() => setSelMetric('pace')}>Pace</button>
              </div>
            </div>

            {/* Chart */}
            <div className="engine-card">
              <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center' }}>
                {selMetric === 'output' ? 'Output Over Time' : 'Pace Over Time'}
              </h4>
              {(() => {
                // Newest first, like the Time Trials chart. (Was sorted by value,
                // which made an "over time" chart a ranking.)
                const sorted = [...filteredSessions].sort((a, b) => parseDate(b.date).getTime() - parseDate(a.date).getTime());
                const vals = sorted.map(s => selMetric === 'output' ? (s.total_output ?? 0) : (calculatePace(s) ?? 0));
                const labels = sorted.map(s => formatDate(s.date));
                const unit = selMetric === 'output' ? ` ${sorted[0]?.units ?? ''}` : ` ${sorted[0]?.units ?? ''}/min`;
                return <HorizontalBarChart data={vals} labels={labels} maxValue={Math.max(...vals, 1)} unit={unit} />;
              })()}
            </div>
          </>
        )}

        {selDayType && selModality && filteredSessions.length === 0 && (
          <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: 20 }}>
            No sessions found for this combination.
          </div>
        )}
      </div>
    );
  }

  // ── Render: Comparisons ──

  function renderComparisons() {
    const comparisonData = (!selModality || selDayTypes.length === 0) ? [] :
      computeComparisons(regularSessions, selModality, selDayTypes)
        .map(c => ({ dayType: c.day_type, count: c.count, avgOutput: c.avg_output, avgPace: c.avg_pace, units: c.units }));

    const sorted = [...comparisonData].sort((a, b) => {
      const aVal = selMetric === 'output' ? a.avgOutput : a.avgPace;
      const bVal = selMetric === 'output' ? b.avgOutput : b.avgPace;
      return bVal - aVal;
    });

    return (
      <div className="engine-section">
        <ViewHeader title="Comparisons" onBack={() => goTo('menu')} />

        <PillSelector items={availableModalities} selected={selModality} onSelect={(v) => { setSelModality(v); setSelDayTypes([]); }} label="Select Modality" />

        {selModality && (
          <PillMultiSelector
            items={availableDayTypes}
            selected={selDayTypes}
            onToggle={dt => setSelDayTypes(prev => prev.includes(dt) ? prev.filter(x => x !== dt) : [...prev, dt])}
            label="Select Day Types to Compare"
          />
        )}

        {sorted.length > 0 && (
          <>
            <div className="engine-card" style={{ padding: 12 }}>
              <div className="ea-pills">
                <button className={'ea-pill' + (selMetric === 'output' ? ' active' : '')} onClick={() => setSelMetric('output')}>Avg Output</button>
                <button className={'ea-pill' + (selMetric === 'pace' ? ' active' : '')} onClick={() => setSelMetric('pace')}>Avg Pace</button>
              </div>
            </div>

            <div className="engine-card">
              <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center' }}>
                {selMetric === 'output' ? 'Average Output Comparison' : 'Average Pace Comparison'}
              </h4>
              <HorizontalBarChart
                data={sorted.map(d => selMetric === 'output' ? d.avgOutput : d.avgPace)}
                labels={sorted.map(d => `${formatDayType(d.dayType)} (${d.count})`)}
                maxValue={Math.max(...sorted.map(d => selMetric === 'output' ? d.avgOutput : d.avgPace), 1)}
                unit={selMetric === 'output' ? ` ${sorted[0]?.units ?? ''}` : ` ${sorted[0]?.units ?? ''}/min`}
              />
            </div>
          </>
        )}
      </div>
    );
  }

  // ── Render: Time Trials ──

  function renderTimeTrials() {
    const trialModalities = (() => {
      const set = new Set<string>();
      allTrials.forEach(t => { if (t.modality) set.add(t.modality); });
      return Array.from(set).sort();
    })();

    const filteredTrials = !selModality ? [] :
      inUnit(allTrials, machineUnit(regularSessions, allTrials, selModality)).filter(t => t.modality === selModality && t.total_output > 0)
        .sort((a, b) => parseDate(b.date).getTime() - parseDate(a.date).getTime());

    if (allTrials.length === 0) {
      return (
        <div className="engine-section">
          <ViewHeader title="Time Trials" onBack={() => goTo('menu')} />
          <div className="engine-empty">
            <Activity size={32} />
            <div className="engine-empty-title">No Time Trials</div>
            <div className="engine-empty-desc">Complete a time trial to establish pace baselines for each piece of equipment.</div>
          </div>
        </div>
      );
    }

    return (
      <div className="engine-section">
        <ViewHeader title="Time Trials" onBack={() => goTo('menu')} />

        <PillSelector items={trialModalities} selected={selModality} onSelect={setSelModality} label="Select Modality" />

        {selModality && filteredTrials.length > 0 && (
          <>
            <div className="engine-card">
              <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center' }}>
                Output Over Time ({filteredTrials.length} trial{filteredTrials.length !== 1 ? 's' : ''})
              </h4>
              <HorizontalBarChart
                data={filteredTrials.map(t => t.total_output)}
                labels={filteredTrials.map(t => formatDate(t.date))}
                maxValue={Math.max(...filteredTrials.map(t => t.total_output), 1)}
                unit={` ${filteredTrials[0]?.units ?? ''}`}
              />
            </div>

            {/* Current baseline card */}
            {baselines.filter(b => b.modality === selModality).map(bl => (
              <div key={bl.id} className="engine-card" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                  Time Trial Baseline
                </div>
                <div className="engine-stat-value" style={{ fontSize: 28 }}>{bl.total_output}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{bl.units ?? 'cal'} in 10 min</div>
                {bl.calculated_rpm != null && (
                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>
                    {formatCompactNumber(bl.calculated_rpm)} {bl.units ?? 'cal'}/min
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    );
  }

  // ── Render: Targets vs Actual ──

  function renderTargets() {
    const filteredSessions = (!selDayType || !selModality) ? [] :
      inUnit(regularSessions, machineUnit(regularSessions, allTrials, selModality)).filter(s =>
        s.day_type === selDayType && s.modality === selModality && s.target_pace && s.actual_pace
      ).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    return (
      <div className="engine-section">
        <ViewHeader title="Targets vs Actual" onBack={() => goTo('menu')} />

        <PillSelector items={availableModalities} selected={selModality} onSelect={(v) => { setSelModality(v); setSelDayType(''); }} label="Select Modality" />

        {selModality && (
          <PillSelector items={availableDayTypes} selected={selDayType} onSelect={setSelDayType} label="Select Day Type" />
        )}

        {filteredSessions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filteredSessions.map((s, i) => {
              const target = s.target_pace ?? 0;
              const actual = s.actual_pace ?? 0;
              const maxPace = Math.max(target, actual, 1);
              return (
                <div key={s.id ?? i} className="engine-card" style={{ padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{formatDate(s.date)}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Day {s.sequence_position ?? s.program_day_number}</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
                    Pace in {s.units ?? 'cal'}/min{target > 0 ? ` · ${Math.round((actual / target) * 100)}% of target` : ''}
                  </div>
                  <div className="ea-dual-bar">
                    <div className="ea-dual-row">
                      <span className="ea-dual-label" style={{ color: '#3b82f6' }}>Target</span>
                      <div className="ea-dual-track">
                        <div className="ea-dual-fill-target" style={{ width: `${(target / maxPace) * 100}%` }} />
                      </div>
                      <span className="ea-dual-value">{formatCompactNumber(target)}</span>
                    </div>
                    <div className="ea-dual-row">
                      <span className="ea-dual-label" style={{ color: 'var(--accent)' }}>Actual</span>
                      <div className="ea-dual-track">
                        <div className="ea-dual-fill-actual" style={{ width: `${(actual / maxPace) * 100}%` }} />
                      </div>
                      <span className="ea-dual-value">{formatCompactNumber(actual)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {selDayType && selModality && filteredSessions.length === 0 && (
          <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: 20 }}>
            No sessions with both target and actual pace for this combination.
          </div>
        )}
      </div>
    );
  }

  // ── Render: Personal Records ──

  function renderRecords() {
    const records = selModality ? personalRecords(regularSessions, selModality) : [];

    return (
      <div className="engine-section">
        <ViewHeader title="Personal Records" onBack={() => goTo('menu')} />

        <PillSelector items={availableModalities} selected={selModality} onSelect={setSelModality} label="Select Modality" />

        {selModality && records.length > 0 && (
          <div className="engine-card">
            <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center' }}>
              Best Pace by Day Type
            </h4>
            <HorizontalBarChart
              data={records.map(r => r.pace)}
              labels={records.map(r => formatDayType(r.day_type ?? ''))}
              maxValue={Math.max(...records.map(r => r.pace), 1)}
              unit={` ${records[0]?.units ?? ''}/min`}
            />
            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {records.map(r => (
                <div key={r.day_type} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)' }}>
                  <span>{formatDayType(r.day_type)}</span>
                  <span>{formatDate(r.date)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {selModality && records.length === 0 && (
          <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: 20 }}>
            No sessions with a pace for this modality.
          </div>
        )}
      </div>
    );
  }

  // ── Render: HR Analytics ──

  function renderHeartRate() {
    const hrModalities = (() => {
      const set = new Set<string>();
      regularSessions.forEach(s => {
        if (s.modality && (s.average_heart_rate || s.peak_heart_rate)) set.add(s.modality);
      });
      return Array.from(set).sort();
    })();

    const hrMetrics = [
      { id: 'sessions', label: 'Sessions', unit: '' },
      { id: 'avg_hr', label: 'Avg HR', unit: ' bpm' },
      { id: 'avg_peak_hr', label: 'Avg Peak HR', unit: ' bpm' },
      { id: 'max_peak_hr', label: 'Max Peak HR', unit: ' bpm' },
      { id: 'efficiency', label: 'Efficiency', unit: '' },
      { id: 'training_load', label: 'Load', unit: '' },
    ];

    const chartData = computeHeartRate(regularSessions, allTrials, selModality || null)
      .map(h => {
        const stats: Record<string, number> = {
          sessions: h.sessions,
          avg_hr: h.avg_hr ?? 0,
          avg_peak_hr: h.avg_peak_hr ?? 0,
          max_peak_hr: h.max_peak_hr ?? 0,
          efficiency: h.efficiency ?? 0,
          training_load: h.training_load ?? 0,
        };
        return { dayType: h.day_type, value: stats[selMetric] || 0 };
      })
      .filter(i => i.value > 0)
      .sort((a, b) => b.value - a.value);
    const currentMetric = hrMetrics.find(m => m.id === selMetric);

    return (
      <div className="engine-section">
        <ViewHeader title="HR Analytics" onBack={() => goTo('menu')} />

        {hrModalities.length === 0 ? (
          <div className="engine-empty">
            <Activity size={32} />
            <div className="engine-empty-title">No Heart Rate Data</div>
            <div className="engine-empty-desc">Log heart rate during workouts to see analytics here.</div>
          </div>
        ) : (
          <>
            <PillSelector items={hrModalities} selected={selModality} onSelect={setSelModality} label="Select Modality" />

            <div className="engine-card" style={{ padding: 12 }}>
              <div className="ea-pill-label">Select Metric</div>
              <div className="ea-pills">
                {hrMetrics.map(m => (
                  <button key={m.id} className={'ea-pill' + (selMetric === m.id ? ' active' : '')} onClick={() => setSelMetric(m.id)}>
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {chartData.length > 0 ? (
              <div className="engine-card">
                <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center' }}>
                  {currentMetric?.label} by Day Type
                </h4>
                <HorizontalBarChart
                  data={chartData.map(d => d.value)}
                  labels={chartData.map(d => formatDayType(d.dayType))}
                  maxValue={Math.max(...chartData.map(d => d.value), 1)}
                  unit={currentMetric?.unit ?? ''}
                />
                {selMetric === 'efficiency' && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>
                    Pace per heartbeat: your pace divided by your average heart rate, × 1000. Higher means more output for the same effort.
                  </div>
                )}
                {selMetric === 'training_load' && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>
                    A relative score per session from how hard you went against your time-trial pace, your average heart rate and how long you worked. Compare day types with each other; it has no unit.
                  </div>
                )}
              </div>
            ) : (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: 20 }}>
                No heart rate data for this selection.
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // ── Render: Work:Rest Ratio ──

  function renderWorkRest() {
    const wrModalities = (() => {
      const set = new Set<string>();
      regularSessions.forEach(s => {
        const wd = s.workout_data as Record<string, unknown> | null;
        if (s.modality && wd?.avg_work_rest_ratio) set.add(s.modality);
      });
      return Array.from(set).sort();
    })();

    const availableRatios = selModality ? availableWorkRestRatios(regularSessions, selModality) : [];
    const chartData = (!selModality || selRatios.length === 0)
      ? null
      : computeWorkRest(regularSessions, selModality, selRatios)
          .map(w => ({ ratio: w.ratio, count: w.count, avgPace: w.avg_pace, units: w.units }));
    return (
      <div className="engine-section">
        <ViewHeader title="Work:Rest Ratio" onBack={() => goTo('menu')} />

        {wrModalities.length === 0 ? (
          <div className="engine-empty">
            <Activity size={32} />
            <div className="engine-empty-title">No Work:Rest Data</div>
            <div className="engine-empty-desc">Work:rest data is recorded during interval workouts.</div>
          </div>
        ) : (
          <>
            <PillSelector items={wrModalities} selected={selModality} onSelect={(v) => { setSelModality(v); setSelRatios([]); }} label="Select Modality" />

            {selModality && availableRatios.length > 0 && (
              <div className="engine-card" style={{ padding: 16 }}>
                <div className="ea-pill-label">Select Ratio(s) to Compare</div>
                <div className="ea-pills">
                  {availableRatios.map(r => (
                    <button
                      key={r}
                      className={'ea-pill' + (selRatios.includes(r) ? ' active' : '')}
                      onClick={() => setSelRatios(prev => prev.includes(r) ? prev.filter(x => x !== r) : [...prev, r])}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {chartData && chartData.length > 0 && (
              <div className="engine-card">
                <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center' }}>
                  Average Pace by Ratio
                </h4>
                <HorizontalBarChart
                  data={chartData.map(d => d.avgPace)}
                  labels={chartData.map(d => `${d.ratio} (${d.count})`)}
                  maxValue={Math.max(...chartData.map(d => d.avgPace), 1)}
                  unit={` ${chartData[0]?.units ?? ''}/min`}
                />
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // ── Main Render ──

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1>Analytics</h1>
        </header>

        {loading ? (
          <div className="page-loading"><div className="loading-pulse" /></div>
        ) : !hasAccess ? (
          <EnginePaywall hasFeature={hasFeature} />
        ) : (
          <div className="engine-page">
            <div className="engine-section">
              {/* Look-back for a lapsed athlete: their history, and a way back
                  in. The dashboard is not open to them, so no back link. */}
              {view === 'menu' && lookBack && (
                <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                  Your Engine history.{' '}
                  <button
                    type="button"
                    onClick={() => navigate('/engine')}
                    style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    Pick Engine back up
                  </button>{' '}
                  to keep training.
                </div>
              )}
              {/* Back link to dashboard – only shown on the analytics menu */}
              {view === 'menu' && !lookBack && (
                <button
                  className="engine-btn engine-btn-secondary engine-btn-sm"
                  onClick={() => navigate('/engine')}
                  style={{ alignSelf: 'flex-start' }}
                >
                  <ChevronLeft size={16} /> Dashboard
                </button>
              )}

              {view === 'menu' && renderMenu()}
              {view === 'overview' && renderOverview()}
              {view === 'history' && renderHistory()}
              {view === 'comparisons' && renderComparisons()}
              {view === 'time-trials' && renderTimeTrials()}
              {view === 'targets' && renderTargets()}
              {view === 'records' && renderRecords()}
              {view === 'heart-rate' && renderHeartRate()}
              {view === 'work-rest' && renderWorkRest()}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

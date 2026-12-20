import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import Nav from '../components/Nav';
import { supabase } from '../lib/supabase';
import EnginePaywall from '../components/engine/EnginePaywall';
import { useEntitlements } from '../hooks/useEntitlements';
import { ChevronLeft, Clock, Activity, ArrowLeft } from 'lucide-react';
// ONE CALCULATION, ON THE SERVER (stage 3c, 2026-12-16): every figure on this
// page is worked out by the engine-analytics function. This page picks a
// machine, a day type or a metric out of that answer and draws it. It reads
// no table and adds nothing up.
import type { AnalyticsAnswer, Bar, Tone } from '../../supabase/functions/_shared/engine-analytics-answer.ts';

// ── Helpers ──────────────────────────────────────────────────────────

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

const TONE_COLOR: Record<Tone, string> = { above: '#4ade80', on: 'var(--text)', below: '#facc15', well_below: '#f87171' };

/** An answer with nothing in it, drawn until the server's arrives. */
const NO_ANALYTICS: AnalyticsAnswer = {
  tiles: { sessions: 0, workouts: 0, time_trials: 0, avg_performance: '—', avg_performance_tone: null, avg_rpe: '—' },
  by_modality: [], by_day_type: [], modalities: [], trial_modalities: [], heart_rate_modalities: [], work_rest_modalities: [],
  heart_rate_all: {}, machines: {},
};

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

/** Bars drawn against the longest one. The figures and their wording are the
 *  server's; only the bar's length on the screen is set here. */
function HorizontalBarChart({ rows, unit = '' }: {
  rows: { label: string; bar: Bar }[];
  unit?: string;
}) {
  const longest = Math.max(...rows.map(r => r.bar.value), 1);
  return (
    <div>
      {rows.map((r, i) => (
        <div key={i} className="ea-bar-row">
          <span className="ea-bar-label" title={r.label}>{r.label}</span>
          <div className="ea-bar-track">
            <div className="ea-bar-fill" style={{ width: `${(r.bar.value / longest) * 100}%` }} />
          </div>
          <span className="ea-bar-value">{r.bar.text}{unit}</span>
        </div>
      ))}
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

  // The server's answer: who may see the page, and the page itself.
  const [access, setAccess] = useState<'full' | 'look_back' | 'none'>('none');
  const [analytics, setAnalytics] = useState<AnalyticsAnswer>(NO_ANALYTICS);
  const [loadError, setLoadError] = useState(false);
  const { hasFeature } = useEntitlements(session.user.id);
  // An athlete whose Engine access has lapsed can still look back at their
  // own sessions here, read-only (founder, 2026-12-13: it makes them more
  // likely to come back). Starting a workout, the dashboard and the training
  // days stay behind the subscription. The server decides which it is.

  // View-level state
  const [selModality, setSelModality] = useState('');
  const [selDayType, setSelDayType] = useState('');
  const [selDayTypes, setSelDayTypes] = useState<string[]>([]);
  const [selMetric, setSelMetric] = useState<string>('output');
  const [selRatios, setSelRatios] = useState<string[]>([]);

  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.functions.invoke('engine-analytics', { body: {} });
      if (error || !data || data.error) {
        setLoadError(true);
      } else {
        setAccess(data.access);
        if (data.analytics) setAnalytics(data.analytics as AnalyticsAnswer);
      }
      setLoading(false);
    })();
  }, [session.user.id]);

  const lookBack = access === 'look_back';
  const hasAccess = access !== 'none';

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

  // ── What is drawn: the chosen machine's part of the answer ──
  const tiles = analytics.tiles;
  const machine = selModality ? (analytics.machines[selModality] ?? null) : null;
  const availableModalities = analytics.modalities;
  const availableDayTypes = machine?.day_types ?? [];
  const energy = machine?.energy ?? null;
  const perfColor = tiles.avg_performance_tone ? TONE_COLOR[tiles.avg_performance_tone] : undefined;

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
            <div className="engine-stat-value">{tiles.workouts}</div>
            <div className="engine-stat-label">Workouts</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value">{tiles.time_trials}</div>
            <div className="engine-stat-label">Time Trials</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value" style={{ color: perfColor }}>
              {tiles.avg_performance}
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
            <div className="engine-stat-value">{tiles.sessions}</div>
            <div className="engine-stat-label">Sessions</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value" style={{ color: perfColor }}>
              {tiles.avg_performance}
            </div>
            <div className="engine-stat-label">Avg Performance</div>
          </div>
          <div className="engine-stat" style={{ textAlign: 'center' }}>
            <div className="engine-stat-value">{tiles.avg_rpe}</div>
            <div className="engine-stat-label">Avg RPE</div>
          </div>
        </div>

        <hr className="engine-divider" />

        {/* Sessions by modality */}
        <h3 className="engine-header">Sessions by Equipment</h3>
        {analytics.by_modality.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No sessions recorded yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {analytics.by_modality.map(({ key: mod, count, bar }) => {
              return (
                <div key={mod} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-dim)', minWidth: 90, textTransform: 'capitalize' }}>
                    {formatModality(mod)}
                  </span>
                  <div style={{ flex: 1 }}>
                    <div className="engine-progress-bar" style={{ height: 8 }}>
                      <div className="engine-progress-fill" style={{ width: `${bar}%`, borderRadius: 4 }} />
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
        {analytics.by_day_type.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No sessions recorded yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {analytics.by_day_type.map(({ key: dt, count, bar }) => {
              return (
                <div key={dt} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span className={'engine-badge ' + dayTypeBadge(dt)} style={{ width: 160, textAlign: 'center', flexShrink: 0 }}>
                    {dt.replace(/_/g, ' ')}
                  </span>
                  <div style={{ flex: 1 }}>
                    <div className="engine-progress-bar" style={{ height: 8 }}>
                      <div className="engine-progress-fill" style={{ width: `${bar}%`, borderRadius: 4 }} />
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
            {selModality && energy && (energy.glycolytic !== null || energy.aerobic !== null) && (() => {
              const h = (bar: number) => `${bar}%`;
              return (
                <div className="engine-card">
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', textAlign: 'center', marginBottom: 4 }}>
                    Each bar is a multiple of your time-trial pace.
                  </div>
                  <div className="ea-ratio-bars">
                    <div className="ea-ratio-col">
                      <div className="ea-ratio-value" style={{ color: 'var(--text-dim)' }}>1.00&times;</div>
                      <div className="ea-ratio-bar-bg">
                        <div className="ea-ratio-bar-fill" style={{ height: h(energy.baseline_bar), background: 'var(--surface)', border: '1px dashed var(--text-muted)', boxSizing: 'border-box' }} />
                      </div>
                      <div className="ea-ratio-label">Time Trial</div>
                      <div className="ea-ratio-sub">your baseline</div>
                    </div>
                    {energy.aerobic !== null && (
                      <div className="ea-ratio-col">
                        <div className="ea-ratio-value">{energy.aerobic.text}&times;</div>
                        <div className="ea-ratio-bar-bg">
                          <div className="ea-ratio-bar-fill" style={{ height: h(energy.aerobic.bar) }} />
                        </div>
                        <div className="ea-ratio-label">Aerobic</div>
                        <div className="ea-ratio-sub">max aerobic vs TT</div>
                      </div>
                    )}
                    {energy.glycolytic !== null && (
                      <div className="ea-ratio-col">
                        <div className="ea-ratio-value">{energy.glycolytic.text}&times;</div>
                        <div className="ea-ratio-bar-bg">
                          <div className="ea-ratio-bar-fill" style={{ height: h(energy.glycolytic.bar) }} />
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
            {selModality && energy && energy.systems !== null && (
              <div className="engine-card" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text)' }}>
                  Energy Systems Ratio
                </div>
                <div className="engine-stat-value" style={{ fontSize: 30, margin: '6px 0' }}>
                  {energy.systems}&times;
                </div>
                <p style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-dim)', maxWidth: '46ch', margin: '0 auto' }}>
                  Your anaerobic pace against your max aerobic pace — the{' '}
                  <strong style={{ color: 'var(--text)' }}>glycolytic reserve</strong>: the gap between what you can
                  produce in a burst and what you can sustain. The program trains both ends, and this number is how
                  you watch them move relative to each other.
                </p>
              </div>
            )}
            {selModality && (!energy || (energy.glycolytic === null && energy.aerobic === null && energy.systems === null)) && (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center' }}>
                Need anaerobic, max aerobic power, or time trial data for this modality to calculate ratios.
              </div>
            )}
            {selModality && energy && energy.peak !== null && (
              <div className="engine-card" style={{ display: 'flex', gap: 24, justifyContent: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>{energy.peak}</div>
                  <div className="engine-stat-label">Peak Pace{energy.units ? ` (${energy.units}/min)` : ''}</div>
                </div>
                <div style={{ textAlign: 'center' }}>
                  <div className="engine-stat-value" style={{ fontSize: 22 }}>{energy.average}</div>
                  <div className="engine-stat-label">Avg Pace{energy.units ? ` (${energy.units}/min)` : ''}</div>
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
    const history = (selDayType && machine) ? (machine.history[selDayType] ?? null) : null;
    const filteredSessions = history?.output ?? [];

    if (analytics.tiles.workouts === 0) {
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

        {history && filteredSessions.length > 0 && (
          <>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center' }}>
              {history.count_text}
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
              <HorizontalBarChart
                rows={(selMetric === 'output' ? history.output : history.pace).map(r => ({ label: formatDate(r.date), bar: r }))}
                unit={selMetric === 'output' ? history.output_unit : history.pace_unit}
              />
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
    const comparisonData = (!machine || selDayTypes.length === 0) ? [] :
      machine.comparisons.filter(c => selDayTypes.includes(c.day_type));
    const metricOf = (c: (typeof comparisonData)[number]) => (selMetric === 'output' ? c.avg_output : c.avg_pace);
    const sorted = [...comparisonData].sort((a, b) => (metricOf(a).value < metricOf(b).value ? 1 : metricOf(a).value > metricOf(b).value ? -1 : 0));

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
                rows={sorted.map(d => ({ label: `${formatDayType(d.day_type)} (${d.count})`, bar: metricOf(d) }))}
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
    const trialModalities = analytics.trial_modalities;
    const filteredTrials = machine?.trials.rows ?? [];

    if (analytics.tiles.time_trials === 0) {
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
                {machine?.trials.title}
              </h4>
              <HorizontalBarChart
                rows={filteredTrials.map(t => ({ label: formatDate(t.date), bar: t }))}
                unit={machine?.trials.unit ?? ''}
              />
            </div>

            {/* Current baseline card */}
            {(machine?.trials.baselines ?? []).map(bl => (
              <div key={bl.id} className="engine-card" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                  Time Trial Baseline
                </div>
                <div className="engine-stat-value" style={{ fontSize: 28 }}>{bl.output}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{bl.unit_line}</div>
                {bl.pace != null && (
                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>
                    {bl.pace}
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
    const filteredSessions = (!selDayType || !machine) ? [] : (machine.targets[selDayType] ?? []);

    return (
      <div className="engine-section">
        <ViewHeader title="Targets vs Actual" onBack={() => goTo('menu')} />

        <PillSelector items={availableModalities} selected={selModality} onSelect={(v) => { setSelModality(v); setSelDayType(''); }} label="Select Modality" />

        {selModality && (
          <PillSelector items={availableDayTypes} selected={selDayType} onSelect={setSelDayType} label="Select Day Type" />
        )}

        {filteredSessions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filteredSessions.map((s) => {
              return (
                <div key={s.id} className="engine-card" style={{ padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{formatDate(s.date)}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Day {s.day}</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
                    {s.line}
                  </div>
                  <div className="ea-dual-bar">
                    <div className="ea-dual-row">
                      <span className="ea-dual-label" style={{ color: '#3b82f6' }}>Target</span>
                      <div className="ea-dual-track">
                        <div className="ea-dual-fill-target" style={{ width: `${s.target_bar}%` }} />
                      </div>
                      <span className="ea-dual-value">{s.target}</span>
                    </div>
                    <div className="ea-dual-row">
                      <span className="ea-dual-label" style={{ color: 'var(--accent)' }}>Actual</span>
                      <div className="ea-dual-track">
                        <div className="ea-dual-fill-actual" style={{ width: `${s.actual_bar}%` }} />
                      </div>
                      <span className="ea-dual-value">{s.actual}</span>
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
    const records = machine?.records.rows ?? [];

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
              rows={records.map(r => ({ label: formatDayType(r.day_type), bar: r }))}
              unit={machine?.records.unit ?? ''}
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
    const hrModalities = analytics.heart_rate_modalities;

    const hrMetrics = [
      { id: 'sessions', label: 'Sessions', unit: '' },
      { id: 'avg_hr', label: 'Avg HR', unit: ' bpm' },
      { id: 'avg_peak_hr', label: 'Avg Peak HR', unit: ' bpm' },
      { id: 'max_peak_hr', label: 'Max Peak HR', unit: ' bpm' },
      { id: 'efficiency', label: 'Efficiency', unit: '' },
      { id: 'training_load', label: 'Load', unit: '' },
    ];

    const chartData = (machine ? machine.heart_rate : analytics.heart_rate_all)[selMetric] ?? [];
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
                  rows={chartData.map(d => ({ label: formatDayType(d.day_type), bar: d }))}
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
    const wrModalities = analytics.work_rest_modalities;
    const availableRatios = machine?.work_rest.ratios ?? [];
    const chartData = (!machine || selRatios.length === 0)
      ? null
      : machine.work_rest.stats.filter(w => selRatios.includes(w.ratio));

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
                  rows={chartData.map(d => ({ label: `${d.ratio} (${d.count})`, bar: d.avg_pace }))}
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
        ) : loadError ? (
          <div className="engine-page">
            <div className="engine-section">
              <div style={{ fontSize: 13, color: 'var(--text-muted)', textAlign: 'center', padding: 20 }}>
                Your analytics could not be loaded. Check your connection and open this page again.
              </div>
            </div>
          </div>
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

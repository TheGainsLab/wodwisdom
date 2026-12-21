/**
 * PowerPanel — the "Power" tab. Two views of every workout the athlete has a
 * power read for, under one short/medium/long time-length filter:
 *   - Historical Power: W/kg in competition order (year, stage, workout).
 *   - A ranking by W/kg, highest first.
 *
 * Every figure, both orders, the average and the counts come from the server
 * (competition-power). This panel shows them and works nothing out. Tapping a
 * row opens the same WorkoutDetail modal used everywhere else.
 */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { CompetitionWorkoutEntry, NormalizedCompetitionHistory } from '../../lib/competitionHistory';
import WorkoutDetail from './WorkoutDetail';
import { BucketLegend, Stat, WkgBarChart } from '../WkgBarChart';
import { resultKey, useCompetitionPower, type PowerRow } from '../../lib/competitionPower';

const STAGE_LABEL: Record<string, string> = {
  open: 'Open',
  quarterfinals: 'Quarterfinals',
  semifinals: 'Semifinals',
  regional: 'Regionals',
  games: 'Games',
};

type DomainFilter = 'any' | 'short' | 'medium' | 'long';
const DOMAIN_FILTERS: { id: DomainFilter; label: string }[] = [
  { id: 'any', label: 'Any' },
  { id: 'short', label: 'Short' },
  { id: 'medium', label: 'Medium' },
  { id: 'long', label: 'Long' },
];

/** The entry behind a server row, for the detail modal. */
function entryOf(history: NormalizedCompetitionHistory, row: PowerRow): CompetitionWorkoutEntry | null {
  const source = row.logged ? 'logged' : 'competed';
  for (const season of history.seasons) {
    for (const stage of season.stages) {
      for (const e of stage.entries) {
        if (e.competition_workout_id === row.competition_workout_id && e.source === source) return e;
      }
    }
  }
  return null;
}

export default function PowerPanel({
  history,
  onLogAgain,
}: {
  history: NormalizedCompetitionHistory;
  onLogAgain?: (entry: CompetitionWorkoutEntry) => void;
}) {
  const [domain, setDomain] = useState<DomainFilter>('any');
  const [selected, setSelected] = useState<CompetitionWorkoutEntry | null>(null);
  const { state } = useCompetitionPower();

  if (state.status === 'loading') {
    return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>Loading power…</div>;
  }
  if (state.status === 'failed') {
    return <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>{state.error}</div>;
  }
  const answer = state.answer;
  const view = answer.views[domain];
  const rowsOf = (keys: string[]) => keys.map((k) => ({ row: answer.rows[k], read: answer.results[k] }));
  const rows = rowsOf(view.ranked);
  const chronological = rowsOf(view.oldest_first);
  const avgWPerKg = view.average_w_per_kg;
  const open = (row: PowerRow) => { const e = entryOf(history, row); if (e) setSelected(e); };

  return (
    <div>
      {/* Time-domain filter */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        {DOMAIN_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setDomain(f.id)}
            style={{
              padding: '5px 12px',
              fontSize: 12,
              fontWeight: domain === f.id ? 700 : 500,
              color: domain === f.id ? 'var(--accent)' : 'var(--text-dim)',
              background: domain === f.id ? 'var(--accent-glow)' : 'var(--surface2)',
              border: `1px solid ${domain === f.id ? 'var(--accent)' : 'var(--border)'}`,
              borderRadius: 6,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      {!answer.bodyweight_on_file && answer.with_power > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 12 }}>
          Competition power is shown at standard body mass.{' '}
          <Link to="/profile" style={{ color: 'var(--accent)', fontWeight: 600 }}>Add your bodyweight →</Link>
        </div>
      )}

      {chronological.length > 0 && (
        <div style={{ padding: 14, marginBottom: 16, background: 'var(--surface2)', borderRadius: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: 0.8, color: 'var(--text)', textTransform: 'uppercase', marginBottom: 10 }}>
            Historical Power
          </div>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12 }}>
            <Stat label="Workouts" value={view.workouts.toString()} />
            <Stat label="Average" value={avgWPerKg != null ? `${avgWPerKg.toFixed(2)} W/kg` : '—'} />
          </div>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>
            Competition workouts, oldest → newest
          </div>
          <BucketLegend />
          <div style={{ height: 8 }} />
          <WkgBarChart
            items={chronological.map(({ row, read }) => ({
              key: row.key,
              label: `${row.year} ${STAGE_LABEL[row.stage] ?? row.stage} ${row.workout_name}${row.logged ? ' (logged)' : ''}`,
              value: read.power?.w_per_kg ?? 0,
              bucket: row.time_length ?? undefined,
            }))}
            referenceValue={avgWPerKg}
            peakValue={view.peak_w_per_kg}
            selectedKey={selected ? resultKey(selected) : null}
            onSelect={(k) => { const row = answer.rows[k]; if (row) open(row); }}
          />
        </div>
      )}

      {/* Coverage — power only exists for movements with a power model. */}
      <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 10 }}>
        {answer.with_power} of {answer.total_workouts} workout{answer.total_workouts === 1 ? '' : 's'} have a power read · ranked by W/kg
      </div>

      {rows.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-dim)', padding: '12px 0' }}>
          {answer.with_power === 0
            ? (
              <>
                No power figures yet — power needs your gender and bodyweight.{' '}
                <Link to="/profile" style={{ color: 'var(--accent)', fontWeight: 600 }}>Complete Tier 1 of your profile →</Link>
                {' '}(power is calculated when you log a workout, so log again after completing your profile.)
              </>
            )
            : 'No workouts of this time length.'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {rows.map(({ row: e, read }) => {
            const stageLabel = STAGE_LABEL[e.stage] ?? e.stage;
            const bucket = e.time_length;
            const power = read.power!;
            const atOrAbove = read.at_or_above_top1;
            return (
              <button
                key={e.key}
                type="button"
                onClick={() => open(e)}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  textAlign: 'left',
                  padding: '10px 12px',
                  background: 'var(--surface2)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  color: 'var(--text)',
                  width: '100%',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {e.year} {stageLabel} {e.workout_name}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
                    {power.watts.toLocaleString()} W
                    {bucket ? ` · ${bucket} time domain` : ''}
                    {` · ${power.basis_words}`}
                  </div>
                </div>
                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 700,
                      display: 'inline-block',
                      ...(atOrAbove
                        ? { border: '1.5px solid #2ec486', borderRadius: 6, padding: '2px 8px', color: '#2ec486' }
                        : {}),
                    }}
                  >
                    {power.w_per_kg?.toFixed(1)}
                    <span style={{ fontSize: 11, fontWeight: 500, color: atOrAbove ? '#2ec486' : 'var(--text-dim)' }}> W/kg</span>
                  </div>
                  {read.top1_age_division_w_per_kg != null && (
                    <div style={{ fontSize: 11, color: '#e5484d', fontWeight: 600, marginTop: 4 }}>
                      Top 1% in your age division · {read.top1_age_division_w_per_kg.toFixed(1)}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selected && (
        <WorkoutDetail
          entry={selected}
          onClose={() => setSelected(null)}
          onLogAgain={onLogAgain}
        />
      )}
    </div>
  );
}

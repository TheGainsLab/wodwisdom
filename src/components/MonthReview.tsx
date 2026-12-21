/**
 * The month in review, drawn (founder, 2026-12-08): the program's and the
 * Engine's. Everything shown was counted in code from the member's own logs
 * (lib/monthReview.ts). Every list starts closed, shows its first six and
 * offers the rest; nothing is shown for what was not logged.
 */
import { useState, type ReactNode } from 'react';
import {
  reviewDay, reviewSpan,
  type EngineReview, type EngineReviewSession, type ProgramReview, type ReviewBlock, type ReviewBlockCounts, type ReviewMetcon,
} from '../lib/monthReview';

const FIRST = 6;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The first six of a list, then "+ N more" to open the rest. */
function FirstSix<T>({ items, children }: { items: T[]; children: (item: T, index: number) => ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST);
  return (
    <>
      {shown.map(children)}
      {!all && items.length > FIRST && (
        <button type="button" className="mr-more" onClick={() => setAll(true)}>+ {items.length - FIRST} more</button>
      )}
    </>
  );
}

/** One row that opens to show more. Closed until tapped. */
function Item({ head, right, className = '', children }: { head: ReactNode; right?: ReactNode; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`mr-item ${className}`}>
      <button type="button" className="mr-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {head}
        <span className="mr-right">{right != null && <i>{right}</i>}<em>{open ? '▾' : '▸'}</em></span>
      </button>
      {open && children}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mr-h2">{title}{count != null && <span>{count}</span>}</h2>
      <div className="mr-card">{children}</div>
    </section>
  );
}

// Counts only, no "of N" (founder, 2026-12-12): the review credits what was
// done. The dots still show which days of each week were trained.
function Attendance({ count, label, weeks }: { count: number; label: string; weeks: Array<{ week: number; count: number; days: Array<{ label: number; on: boolean }> }> }) {
  return (
    <Section title="Attendance">
      <div className="mr-big"><b>{count}</b><span>{label}</span></div>
      {weeks.map((w) => (
        <div className="mr-week" key={w.week}>
          <span className="mr-week-label">Week {w.week}</span>
          <span>{w.days.map((d) => <span key={d.label} className={`mr-dot${d.on ? ' on' : ''}`}>{d.label}</span>)}</span>
          <span className="mr-week-count">{w.count}</span>
        </div>
      ))}
    </Section>
  );
}

// ── The program ──────────────────────────────────────────────────────────────

// Counts are the server's (review.counts): the page counts nothing.
function Block({ title, unit, block, counts, kind }: { title: string; unit: [string, string]; block: ReviewBlock; counts: ReviewBlockCounts; kind: 'strength' | 'accessory' | 'skills' }) {
  if (block.items.length === 0) return null;
  return (
    <Section title={title} count={plural(counts.items, unit[0], unit[1])}>
      <FirstSix items={block.items}>
        {(item) => (
          <Item key={item.name} head={<span>{item.name}</span>} right={kind === 'skills' && item.total ? item.total : plural(counts.sessions[item.name], 'session')}>
            {item.sessions.map((s, i) => (
              <div key={`${s.date}-${i}`}>
                {s.lines.map((l, j) => (
                  <div className="mr-ses" key={j}>
                    <span className="mr-date">{j === 0 ? reviewDay(s.date) : ''}</span>
                    <span className="mr-what">{l.what}</span>
                    <span className="mr-weight">{l.weight}</span>
                    <span className="mr-pct">{l.pct}</span>
                  </div>
                ))}
                {s.effort != null && <div className="mr-meta">Effort {s.effort}</div>}
                {s.note && <div className="mr-quote">“{s.note}”</div>}
              </div>
            ))}
          </Item>
        )}
      </FirstSix>
      {block.notes.length > 0 && (
        <Item className="mr-notes" head={<span>Notes</span>} right={counts.notes}>
          <FirstSix items={block.notes}>
            {(n, i) => (
              <div className="mr-note" key={`${n.date}-${i}`}>
                <span className="mr-date">{reviewDay(n.date)}</span>
                <span className="mr-note-body"><small>{n.movements.join(', ')}</small>“{n.note}”</span>
              </div>
            )}
          </FirstSix>
        </Item>
      )}
    </Section>
  );
}

function Metcon({ m }: { m: ReviewMetcon }) {
  return (
    <Item className="mr-metcon" head={<><span className="mr-date">{reviewDay(m.date)}</span><span className="mr-format">{m.format}</span></>}>
      {m.lines.map((l, i) => <div className="mr-line" key={i}>{l}</div>)}
      <div className="mr-result"><span>Result</span><b>{m.result}{m.capped ? ' (capped)' : ''}</b></div>
      <div className="mr-meta">
        {m.effort != null && `Effort ${m.effort} · `}
        <span className={`mr-badge${m.rx ? ' rx' : ''}`}>{m.rx ? 'Rx' : 'Modified'}</span>
      </div>
      {m.note && <div className="mr-quote">“{m.note}”</div>}
    </Item>
  );
}

export function ProgramReviewView({ review }: { review: ProgramReview }) {
  const span = reviewSpan(review.from, review.to);
  return (
    <div className="mr">
      <h1 className="mr-title">Month {review.month} in review</h1>
      <div className="mr-sub">{span ? `${span} · ` : ''}from your own logs</div>
      <Attendance
        count={review.attendance.trained}
        label="days trained"
        weeks={review.attendance.weeks.map((w) => ({ week: w.week, count: review.counts.weeks[String(w.week)], days: w.days.map((d) => ({ label: d.day, on: d.trained })) }))}
      />
      <Block title="Strength" unit={['lift', 'lifts']} block={review.strength} counts={review.counts.strength} kind="strength" />
      <Block title="Accessory" unit={['movement', 'movements']} block={review.accessory} counts={review.counts.accessory} kind="accessory" />
      <Block title="Skills" unit={['skill', 'skills']} block={review.skills} counts={review.counts.skills} kind="skills" />
      {review.metcons.length > 0 && (
        <Section title="Metcons" count={`${review.counts.metcons} logged`}>
          <FirstSix items={review.metcons}>{(m, i) => <Metcon key={`${m.date}-${i}`} m={m} />}</FirstSix>
        </Section>
      )}
      {review.outside.length > 0 && (
        <Section title="Outside the program" count={`${review.counts.outside} logged`}>
          <FirstSix items={review.outside}>
            {(a, i) => (
              <div className="mr-ses mr-outside" key={`${a.date}-${i}`}>
                <span className="mr-date">{reviewDay(a.date)}</span>
                <span className="mr-grow">{a.text}</span>
                <span className="mr-pct">{a.minutes ? `${a.minutes} min` : ''}</span>
              </div>
            )}
          </FirstSix>
        </Section>
      )}
    </div>
  );
}

// ── The Engine ───────────────────────────────────────────────────────────────

function EngineSession({ s }: { s: EngineReviewSession }) {
  const paceAndTarget = [s.pace, s.target].filter(Boolean).join(' · ');
  const effortAndHeart = [s.effort != null ? `Effort ${s.effort}` : '', s.heartRate ? `HR ${s.heartRate}` : ''].filter(Boolean).join(' · ');
  return (
    <div>
      <div className="mr-ses mr-engine-ses">
        <span className="mr-date">{reviewDay(s.date)}</span>
        <span className="mr-grow"><b>{s.machine}</b><small>{s.structure}</small></span>
        <span className="mr-output"><b>{s.output}</b></span>
      </div>
      {paceAndTarget && <div className="mr-meta">{paceAndTarget}</div>}
      {s.intervals.length > 0 && <div className="mr-meta">Intervals: {s.intervals.join(' · ')}</div>}
      {effortAndHeart && <div className="mr-meta">{effortAndHeart}</div>}
    </div>
  );
}

export function EngineReviewView({ review }: { review: EngineReview }) {
  const span = reviewSpan(review.from, review.to);
  return (
    <div className="mr">
      <h1 className="mr-title">Engine: month {review.month} in review</h1>
      <div className="mr-sub">{span ? `${span} · ` : ''}from your own logs</div>
      <Attendance
        count={review.attendance.completed}
        label="days completed"
        weeks={review.attendance.weeks.map((w) => ({ week: w.week, count: review.counts.weeks[String(w.week)], days: w.days.map((d) => ({ label: d.position, on: d.done })) }))}
      />
      {review.machines.length > 0 && (
        <Section title="Machines" count={`${review.counts.machines} used`}>
          <FirstSix items={review.machines}>
            {(m) => <div className="mr-row" key={m.name}><span>{m.name}</span><span className="mr-right"><i>{plural(m.sessions, 'session')}</i></span></div>}
          </FirstSix>
        </Section>
      )}
      {review.timeTrials.length > 0 && (
        <Section title="Time trials" count={`${review.counts.time_trials} done`}>
          {review.timeTrials.map((t, i) => (
            <div className="mr-row" key={`${t.date}-${i}`}>
              <span>{t.machine}<br /><small>{[reviewDay(t.date), t.structure].filter(Boolean).join(' · ')}</small></span>
              <span className="mr-right"><b>{t.output}</b><br /><small>{t.pace}</small></span>
            </div>
          ))}
        </Section>
      )}
      {review.types.length > 0 && (
        <Section title="Sessions by type of day" count={plural(review.counts.sessions, 'session')}>
          <FirstSix items={review.types}>
            {(t) => (
              <Item key={t.name} head={<span>{t.name}</span>} right={plural(review.counts.types[t.name], 'session')}>
                {t.sessions.map((s, i) => <EngineSession key={`${s.date}-${i}`} s={s} />)}
              </Item>
            )}
          </FirstSix>
        </Section>
      )}
    </div>
  );
}

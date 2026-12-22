import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { supabase } from '../../lib/supabase';
import { TIMELINE_GROUPS, eventColor, eventTitle, eventDetail, eventLink } from './timelineEvents';
import { groupIntoVisits, type FeedEvent } from './feedVisits';

// The Activity tab of the admin page: what members did over the last N days
// (admin_activity_feed, window clamped server-side to 1–30 days), newest
// first.
//
//  - Rows are grouped into visits: one member's events with no gap of
//    30 minutes (feedVisits.ts) between them read as one block, under their name
//    and their stage now.
//  - Filter by category, by stage, and by member.
//  - Where someone went (page views) is left out unless the Navigation
//    category is chosen.
//
// Filters live in this component, not the address: the admin page owns the
// address and its own "group" means a member sub-group.

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const LIMIT = 50;
const DAY_OPTIONS = [1, 3, 5, 7] as const;

export default function ActivityFeed({ stages, renderStage, onNavigate }: {
  stages: Array<{ key: string; label: string }>;
  renderStage: (stage: string | null, group: string | null) => ReactNode;
  onNavigate: (path: string) => void;
}) {
  const [days, setDays] = useState(3);
  const [group, setGroup] = useState('all');
  const [stage, setStage] = useState('all');
  const [member, setMember] = useState<{ id: string; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [activeUsers, setActiveUsers] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [before, setBefore] = useState<string | null>(null);
  // false once the server refuses the stage and member filters (before the
  // 2026-12-23 migration): the feed then asks the old way and hides them.
  const [canFilter, setCanFilter] = useState(true);

  useEffect(() => {
    let off = false;
    (async () => {
      setLoading(true);
      setError('');
      const types = group === 'all' ? null : TIMELINE_GROUPS.find((g) => g.key === group)?.types ?? null;
      const base = { p_days: days, p_limit: LIMIT, p_before: before, p_types: types };
      let res = canFilter
        ? await supabase.rpc('admin_activity_feed', { ...base, p_stage: stage === 'all' ? null : stage, p_user: member?.id ?? null })
        : await supabase.rpc('admin_activity_feed', base);
      if (res.error && canFilter) {
        const old = await supabase.rpc('admin_activity_feed', base);
        if (!old.error) { res = old; if (!off) setCanFilter(false); }
      }
      if (off) return;
      if (res.error) setError(res.error.message);
      else if (res.data) {
        const rows: FeedEvent[] = res.data.events ?? [];
        setEvents((prev) => (before === null ? rows : [...prev, ...rows]));
        setCounts(res.data.counts ?? {});
        setActiveUsers(res.data.active_users ?? 0);
        setHasMore(!!res.data.has_more);
      }
      setLoading(false);
    })();
    return () => { off = true; };
  }, [days, group, stage, member, before, canFilter]);

  const pick = <T,>(set: (v: T) => void) => (v: T) => { set(v); setBefore(null); };
  const groupCount = (key: string) =>
    TIMELINE_GROUPS.find((g) => g.key === key)!.types.reduce((n, t) => n + (counts[t] ?? 0), 0);
  // Navigation is counted on its own chip, not in the total: it is not shown unless chosen.
  const totalCount = Object.entries(counts).reduce((n, [t, c]) => (t === 'page_view' ? n : n + c), 0);
  const visits = useMemo(() => groupIntoVisits(events), [events]);

  return (
    <div style={{ maxWidth: 760, margin: '0 auto' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {DAY_OPTIONS.map((d) => (
            <Chip key={d} label={d === 1 ? 'Today' : `${d} days`} active={days === d} onClick={() => pick(setDays)(d)} />
          ))}
        </div>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {totalCount} events · {activeUsers} {activeUsers === 1 ? 'member' : 'members'}
        </span>
      </div>

      {/* Category */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 8, flexWrap: 'wrap' }}>
        <Chip label={`All (${totalCount})`} active={group === 'all'} onClick={() => pick(setGroup)('all')} />
        {TIMELINE_GROUPS.map((g) => {
          const n = groupCount(g.key);
          if (n === 0) return null;
          return <Chip key={g.key} label={`${g.label} (${n})`} active={group === g.key} dot={eventColor(g.types[0])} onClick={() => pick(setGroup)(g.key)} />;
        })}
      </div>

      {/* Stage and member */}
      {canFilter && (
        <div style={{ display: 'flex', gap: 4, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <Chip label="Any stage" active={stage === 'all'} onClick={() => pick(setStage)('all')} />
          {stages.map((s) => (
            <Chip key={s.key} label={s.label} active={stage === s.key} onClick={() => pick(setStage)(s.key)} />
          ))}
          {member && (
            <Chip label={`Only ${member.name} ✕`} active onClick={() => pick(setMember)(null)} />
          )}
        </div>
      )}

      {error && <div className="auth-error" style={{ display: 'block', marginBottom: 16 }}>{error}</div>}
      {loading && before === null && <div className="page-loading"><div className="loading-pulse" /></div>}

      {!loading && events.length === 0 && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
          No activity in this window.
        </div>
      )}

      {visits.map((v) => {
        const newest = v.events[0].event_at;
        const oldest = v.events[v.events.length - 1].event_at;
        return (
          <div key={v.key} data-visit style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 16px 2px', marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 2 }}>
              {v.user_id ? (
                <button
                  onClick={() => onNavigate(`/admin/users/${v.user_id}`)}
                  title={v.email ?? undefined}
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, fontWeight: 700, color: 'var(--accent)', fontFamily: 'inherit' }}
                >
                  {v.who}
                </button>
              ) : (
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-dim)' }}>{v.who}</span>
              )}
              {renderStage(v.stage, v.stage_group)}
              {canFilter && v.user_id && !member && (
                <button
                  onClick={() => pick(setMember)({ id: v.user_id!, name: v.who })}
                  title="Show only this member's activity"
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 11, color: 'var(--text-muted)', fontFamily: 'inherit', textDecoration: 'underline' }}
                >
                  only this member
                </button>
              )}
              <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono', monospace" }}>
                {day(newest)} · {v.events.length > 1 ? `${clock(oldest)} – ${clock(newest)}` : clock(newest)}
              </span>
            </div>
            {v.events.map((ev, i) => <FeedRow key={`${ev.type}-${ev.event_at}-${i}`} ev={ev} last={i === v.events.length - 1} onNavigate={onNavigate} />)}
          </div>
        );
      })}

      {hasMore && events.length > 0 && (
        <button
          onClick={() => setBefore(events[events.length - 1].event_at)}
          disabled={loading}
          style={{ display: 'block', margin: '16px auto', padding: '8px 20px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, color: 'var(--text)', cursor: 'pointer', fontFamily: "'Outfit', sans-serif" }}
        >
          {loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </div>
  );
}

function FeedRow({ ev, last, onNavigate }: { ev: FeedEvent; last: boolean; onNavigate: (path: string) => void }) {
  const link = ev.user_id ? eventLink(ev, ev.user_id) : null;
  const detail = eventDetail(ev);
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '7px 0', borderBottom: last ? 'none' : '1px solid var(--border)' }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: eventColor(ev.type), marginTop: 6 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        {link ? (
          <button
            onClick={() => onNavigate(link)}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontWeight: 500, fontFamily: 'inherit', textAlign: 'left' }}
          >
            {eventTitle(ev)}
          </button>
        ) : (
          <span style={{ fontSize: 13, color: 'var(--text)', fontWeight: 500 }}>{eventTitle(ev)}</span>
        )}
        {detail && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail}</div>
        )}
      </div>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0, fontFamily: "'JetBrains Mono', monospace" }}>{clock(ev.event_at)}</span>
    </div>
  );
}

function Chip({ label, active, dot, onClick }: { label: string; active: boolean; dot?: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: 6,
        background: active ? 'var(--accent-glow)' : 'var(--surface)',
        border: '1px solid var(--border)',
        color: active ? 'var(--accent)' : 'var(--text-dim)',
        padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
        fontFamily: "'Outfit', sans-serif", fontWeight: 500,
      }}
    >
      {dot && <span style={{ width: 7, height: 7, borderRadius: '50%', background: dot }} />}
      {label}
    </button>
  );
}

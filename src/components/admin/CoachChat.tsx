import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { supabase } from '../../lib/supabase';
import { THEME_GROUPS, themeLabel } from './chatThemes';

// The Coach chat tab of the admin page: access to what members ask the AI
// coach, two ways.
//
//  - By member (admin_coach_chat_members): one row per member who has asked
//    anything, with their stage now, how much they ask, what about, and
//    whether they have disputed the coach or mentioned pain. Sortable.
//  - By question (admin_coach_chat_questions): the questions newest first,
//    the coach's answer opening in place, filtered by theme, member, stage,
//    a mark, and a search. Button taps and one- or two-word replies are
//    hidden unless asked for.
//
// Choosing a member in either view shows only their questions. Filters live
// in this component, not the address (the admin page owns the address).

type MemberRow = {
  user_id: string; user_name: string | null; user_email: string | null;
  stage: string | null; stage_group: string | null;
  questions_7d: number; questions_30d: number; questions_total: number;
  last_asked_at: string; disputes: number; pain: number;
  top_themes: Array<{ theme: string; n: number }>;
};
type Question = {
  id: string; user_id: string; user_name: string | null; user_email: string | null;
  stage: string | null; stage_group: string | null;
  asked_at: string; question: string; answer: string | null; screen: string | null;
  tap: boolean; theme: string | null; dispute: boolean; pain: boolean; not_english: boolean;
  lasting?: boolean; kept?: boolean;
};
type SortKey = 'questions_7d' | 'questions_30d' | 'questions_total' | 'last_asked_at' | 'disputes' | 'pain';

const LIMIT = 50;
const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'questions_7d', label: '7 days' },
  { key: 'questions_30d', label: '30 days' },
  { key: 'questions_total', label: 'All time' },
  { key: 'last_asked_at', label: 'Last asked' },
  { key: 'disputes', label: 'Disputes' },
  { key: 'pain', label: 'Pain' },
];
const SCREENS: Record<string, string> = { engine_day: 'Engine day', workout: 'Program workout' };
const who = (r: { user_name: string | null; user_email: string | null }) => r.user_name || r.user_email || 'Unknown member';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const nameStyle = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, fontWeight: 700, color: 'var(--accent)', fontFamily: 'inherit' } as const;
const numStyle = { fontFamily: "'JetBrains Mono', monospace", color: 'var(--text)' } as const;
const inputStyle = { background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 8px', fontSize: 12, fontFamily: 'inherit' } as const;

export default function CoachChat({ stages, renderStage, onNavigate }: {
  stages: Array<{ key: string; label: string }>;
  renderStage: (stage: string | null, group: string | null) => ReactNode;
  onNavigate: (path: string) => void;
}) {
  const [view, setView] = useState<'members' | 'questions'>('members');
  const [stage, setStage] = useState('all');
  const [error, setError] = useState('');

  // By member
  const [members, setMembers] = useState<MemberRow[] | null>(null);
  const [sort, setSort] = useState<SortKey>('questions_7d');

  // By question
  const [theme, setTheme] = useState('all');
  const [mark, setMark] = useState<'all' | 'dispute' | 'pain' | 'not_kept'>('all');
  const [member, setMember] = useState<{ id: string; name: string } | null>(null);
  const [taps, setTaps] = useState(false);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [before, setBefore] = useState<string | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [total, setTotal] = useState(0);
  const [askers, setAskers] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let off = false;
    supabase.rpc('admin_coach_chat_members').then(({ data, error: err }) => {
      if (off) return;
      if (err) setError(err.message);
      else setMembers((data as MemberRow[] | null) ?? []);
    });
    return () => { off = true; };
  }, []);

  useEffect(() => {
    if (view !== 'questions') return;
    let off = false;
    (async () => {
      setLoading(true);
      const { data, error: err } = await supabase.rpc('admin_coach_chat_questions', {
        p_limit: LIMIT, p_before: before,
        p_theme: theme === 'all' ? null : theme,
        p_user: member?.id ?? null,
        p_stage: stage === 'all' ? null : stage,
        p_mark: mark === 'all' ? null : mark,
        p_search: search || null,
        p_taps: taps,
      });
      if (off) return;
      if (err) setError(err.message);
      else if (data) {
        const rows: Question[] = data.questions ?? [];
        setQuestions((prev) => (before === null ? rows : [...prev, ...rows]));
        setTotal(data.total ?? 0);
        setAskers(data.members ?? 0);
        setHasMore(!!data.has_more);
      } else if (before === null) { setQuestions([]); setTotal(0); setAskers(0); setHasMore(false); }
      setLoading(false);
    })();
    return () => { off = true; };
  }, [view, theme, mark, member, stage, taps, search, before]);

  // Any change of filter starts the list again from the newest.
  const pick = <T,>(set: (v: T) => void) => (v: T) => { set(v); setBefore(null); };
  const showMember = (id: string, name: string) => { setMember({ id, name }); setBefore(null); setView('questions'); };

  const shownMembers = useMemo(() => {
    const rows = (members ?? []).filter((m) => stage === 'all' || m.stage === stage);
    const val = (m: MemberRow) => (sort === 'last_asked_at' ? new Date(m.last_asked_at).getTime() : m[sort]);
    return [...rows].sort((a, b) => val(b) - val(a) || b.questions_total - a.questions_total);
  }, [members, stage, sort]);

  return (
    <div style={{ maxWidth: 860, margin: '0 auto' }}>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <Chip label="By member" active={view === 'members'} onClick={() => setView('members')} />
        <Chip label="By question" active={view === 'questions'} onClick={() => setView('questions')} />
        <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 8 }}>
          {view === 'members'
            ? `${shownMembers.length} ${shownMembers.length === 1 ? 'member has' : 'members have'} asked the coach`
            : `${total} ${total === 1 ? 'question' : 'questions'} · ${askers} ${askers === 1 ? 'member' : 'members'}`}
        </span>
      </div>

      {/* Stage: applies to both views */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 8, flexWrap: 'wrap' }}>
        <Chip label="Any stage" active={stage === 'all'} onClick={() => pick(setStage)('all')} />
        {stages.map((s) => (
          <Chip key={s.key} label={s.label} active={stage === s.key} onClick={() => pick(setStage)(s.key)} />
        ))}
      </div>

      {error && <div className="auth-error" style={{ display: 'block', marginBottom: 16 }}>{error}</div>}

      {view === 'members' ? (
        <>
          <div style={{ display: 'flex', gap: 4, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', marginRight: 4 }}>Most first:</span>
            {SORTS.map((s) => <Chip key={s.key} label={s.label} active={sort === s.key} onClick={() => setSort(s.key)} />)}
          </div>
          {members === null && !error && <div className="page-loading"><div className="loading-pulse" /></div>}
          {members !== null && shownMembers.length === 0 && <Empty text="No member at this stage has asked the coach anything." />}
          {shownMembers.map((m) => (
            <div key={m.user_id} data-chat-member style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 16px', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button onClick={() => showMember(m.user_id, who(m))} title="Show this member's questions" style={nameStyle}>{who(m)}</button>
                {renderStage(m.stage, m.stage_group)}
                {m.disputes > 0 && <Mark color="#e0a030" text={`${m.disputes} ${m.disputes === 1 ? 'dispute' : 'disputes'}`} />}
                {m.pain > 0 && <Mark color="#e06060" text={`pain ×${m.pain}`} />}
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>last asked {day(m.last_asked_at)}</span>
              </div>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 6, fontSize: 12, color: 'var(--text-dim)' }}>
                <span><b style={numStyle}>{m.questions_7d}</b> in 7 days</span>
                <span><b style={numStyle}>{m.questions_30d}</b> in 30 days</span>
                <span><b style={numStyle}>{m.questions_total}</b> all time</span>
                {m.top_themes.length > 0 && (
                  <span style={{ color: 'var(--text-muted)' }}>
                    Mostly: {m.top_themes.map((t) => `${themeLabel(t.theme)} (${t.n})`).join(' · ')}
                  </span>
                )}
              </div>
            </div>
          ))}
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select aria-label="Theme" value={theme} onChange={(e) => pick(setTheme)(e.target.value)} style={inputStyle}>
              <option value="all">Any theme</option>
              {THEME_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.themes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                </optgroup>
              ))}
            </select>
            <form onSubmit={(e) => { e.preventDefault(); pick(setSearch)(typed.trim()); }} style={{ display: 'flex', gap: 4 }}>
              <input aria-label="Search questions" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search questions" style={{ ...inputStyle, width: 180 }} />
              <button type="submit" className="source-btn" style={{ fontSize: 11, padding: '4px 10px' }}>Search</button>
            </form>
          </div>
          <div style={{ display: 'flex', gap: 4, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            <Chip label="All" active={mark === 'all'} onClick={() => pick(setMark)('all')} />
            <Chip label="Disputes the coach" active={mark === 'dispute'} dot="#e0a030" onClick={() => pick(setMark)('dispute')} />
            <Chip label="Mentions pain" active={mark === 'pain'} dot="#e06060" onClick={() => pick(setMark)('pain')} />
            <Chip label="Lasting request, nothing saved" active={mark === 'not_kept'} dot="#6090e0" onClick={() => pick(setMark)('not_kept')} />
            <Chip label={taps ? 'Button taps shown' : 'Button taps hidden'} active={taps} onClick={() => pick(setTaps)(!taps)} />
            {search && <Chip label={`“${search}” ✕`} active onClick={() => { setTyped(''); pick(setSearch)(''); }} />}
            {member && <Chip label={`Only ${member.name} ✕`} active onClick={() => pick(setMember)(null)} />}
            {member && (
              <button onClick={() => onNavigate(`/admin/users/${member.id}/chat`)} style={{ ...nameStyle, fontSize: 11, fontWeight: 600 }}>
                Full conversation →
              </button>
            )}
          </div>

          {loading && before === null && <div className="page-loading"><div className="loading-pulse" /></div>}
          {!loading && questions.length === 0 && !error && <Empty text="No questions match." />}

          {questions.map((q) => (
            <div key={q.id} data-chat-question style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 16px', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                <button onClick={() => showMember(q.user_id, who(q))} title="Show only this member's questions" style={nameStyle}>{who(q)}</button>
                {renderStage(q.stage, q.stage_group)}
                {q.theme && <Mark color="var(--text-muted)" text={themeLabel(q.theme)} />}
                {q.dispute && <Mark color="#e0a030" text="dispute" />}
                {q.pain && <Mark color="#e06060" text="pain" />}
                {q.lasting && <Mark color="#6090e0" text={q.kept ? 'lasting request, saved' : 'lasting request, nothing saved'} />}
                {q.tap && <Mark color="var(--text-muted)" text="button or short reply" />}
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>
                  {q.screen && SCREENS[q.screen] ? `${SCREENS[q.screen]} · ` : ''}{when(q.asked_at)}
                </span>
              </div>
              <button
                onClick={() => setOpen((o) => ({ ...o, [q.id]: !o[q.id] }))}
                aria-expanded={!!open[q.id]}
                style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, color: 'var(--text)', whiteSpace: 'pre-wrap', lineHeight: 1.45 }}
              >
                {q.question}
                <span style={{ display: 'block', fontSize: 11, color: 'var(--accent)', marginTop: 4 }}>{open[q.id] ? 'Hide the answer' : "Show the coach's answer"}</span>
              </button>
              {open[q.id] && (
                <div data-chat-answer style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)', fontSize: 12.5, color: 'var(--text-dim)', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                  {q.answer || 'No answer was saved.'}
                </div>
              )}
            </div>
          ))}

          {hasMore && questions.length > 0 && (
            <button
              className="source-btn"
              disabled={loading}
              onClick={() => setBefore(questions[questions.length - 1].asked_at)}
              style={{ display: 'block', margin: '12px auto', fontSize: 12, padding: '6px 16px' }}
            >
              {loading ? 'Loading…' : 'Show older'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Chip({ label, active, dot, onClick }: { label: string; active: boolean; dot?: string; onClick: () => void }) {
  return (
    <button className={'source-btn ' + (active ? 'active' : '')} onClick={onClick} style={{ fontSize: 11, padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      {dot && <span style={{ width: 6, height: 6, borderRadius: 3, background: dot, display: 'inline-block' }} />}
      {label}
    </button>
  );
}

function Mark({ color, text }: { color: string; text: string }) {
  return <span style={{ fontSize: 10, fontWeight: 600, color, border: `1px solid ${color}`, borderRadius: 6, padding: '1px 6px', whiteSpace: 'nowrap' }}>{text}</span>;
}

function Empty({ text }: { text: string }) {
  return <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>{text}</div>;
}

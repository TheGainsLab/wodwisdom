import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import Nav from '../components/Nav';
import ActivityFeed from '../components/admin/ActivityFeed';

type Tab = 'overview' | 'engagement' | 'users' | 'activity';
const TAB_LABELS: Record<Tab, string> = { users: 'Members', activity: 'Activity', overview: 'Overview', engagement: 'Engagement' };

interface ContinuumPopulationRegion { label: string; avg_m_measured: number | null; n_measured: number; avg_m_all: number | null; n_all: number }
interface ContinuumPopulation { athletes_with_curve: number; regions: ContinuumPopulationRegion[] }
type CompetitionFilter = 'all' | 'linked' | 'not_linked';
type UserSort = 'last_active' | 'signup_date' | 'question_count' | 'engine_sessions_count' | 'workouts_logged' | 'nutrition_days_logged' | 'total_tokens' | 'needs_contact';

const USER_SORTS: { key: UserSort; label: string; kind: 'date' | 'number' | 'contact' }[] = [
  { key: 'last_active', label: 'Last active', kind: 'date' },
  // Outreach worklist order: never-contacted first, then coldest contact first
  // (last_email_at ascending). Covers every send — automated and composer.
  { key: 'needs_contact', label: 'Longest since contact', kind: 'contact' },
  { key: 'signup_date', label: 'Newest signup', kind: 'date' },
  { key: 'question_count', label: 'Questions', kind: 'number' },
  { key: 'engine_sessions_count', label: 'Engine sessions', kind: 'number' },
  { key: 'workouts_logged', label: 'Workouts', kind: 'number' },
  { key: 'nutrition_days_logged', label: 'Nutrition days', kind: 'number' },
  { key: 'total_tokens', label: 'Tokens', kind: 'number' },
];

// ── Tile → user-list view filters ──
//
// Each key names a saved filter over admin_user_list_v2 rows; clicking a
// mapped stat tile on Overview jumps to the Users tab with it applied, so
// every dashboard number is one click from the people behind it. 'ent:<f>'
// keys filter by active entitlement feature and are generated dynamically.
const VIEW_FILTERS: Record<string, { label: string; test: (u: any) => boolean }> = {
  signups_7d: { label: 'Signed up in the last 7 days', test: u => !!u.signup_date && Date.now() - new Date(u.signup_date).getTime() <= 7 * 86400000 },
  signups_30d: { label: 'Signed up in the last 30 days', test: u => !!u.signup_date && Date.now() - new Date(u.signup_date).getTime() <= 30 * 86400000 },
  with_lifts: { label: 'Profiles with lifts', test: u => !!u.has_lifts },
  with_eval: { label: 'Ran an evaluation', test: u => !!u.has_evaluation },
  with_program: { label: 'Has a generated program', test: u => !!u.has_generated_program },
  lifts_no_eval: { label: 'Lifts entered, no evaluation yet', test: u => !!u.has_lifts && !u.has_evaluation },
  eval_no_program: { label: 'Evaluated, no program yet', test: u => !!u.has_evaluation && !u.has_generated_program },
  with_access: { label: 'Users with access', test: u => (u.entitlements ?? []).length > 0 },
};

function getViewFilter(key: string | null): { label: string; test: (u: any) => boolean } | null {
  if (!key) return null;
  if (key.startsWith('ent:')) {
    const feature = key.slice(4);
    return { label: `Entitlement: ${feature.replace(/_/g, ' ')}`, test: u => (u.entitlements ?? []).includes(feature) };
  }
  return VIEW_FILTERS[key] ?? null;
}

// ── Shared Components ──

function StatCard({ label, value, sub, onClick }: { label: string; value: string | number; sub?: string; onClick?: () => void }) {
  return (
    <div
      className="admin-stat-card"
      onClick={onClick}
      style={onClick ? { cursor: 'pointer', transition: 'border-color .15s' } : undefined}
      onMouseEnter={onClick ? e => (e.currentTarget.style.borderColor = 'var(--accent)') : undefined}
      onMouseLeave={onClick ? e => (e.currentTarget.style.borderColor = '') : undefined}
    >
      <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text)', marginBottom: 8 }}>
        {label}
      </div>
      <div style={{ fontSize: 28, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" }}>
        {typeof value === 'number' ? value.toLocaleString() : value}
      </div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <h3 style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--accent)', marginTop: 32, marginBottom: 12 }}>
      {children}
    </h3>
  );
}

/** A row of buttons to other admin pages. */
function LinkRow({ links, go }: { links: Array<[label: string, to: string]>; go: (to: string) => void }) {
  return (
    <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {links.map(([label, to]) => (
        <button
          key={to}
          onClick={() => go(to)}
          style={{
            background: 'var(--accent-glow)', color: 'var(--accent)',
            border: '1px solid var(--border)', borderRadius: 8,
            padding: '8px 16px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
            fontFamily: "'Outfit', sans-serif",
          }}
        >
          {label} →
        </button>
      ))}
    </div>
  );
}

function FeatureBadge({ feature }: { feature: string }) {
  const colors: Record<string, string> = {
    ai_chat: '#2ec486',
    nutrition: '#6ea8fe',
    programming: 'var(--accent)',
    engine: '#f0a050',
  };
  const color = colors[feature] || '#666';
  return (
    <span style={{
      fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5,
      color, background: color + '20',
      padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap',
    }}>
      {feature.replace(/_/g, ' ')}
    </span>
  );
}

// Pipeline stages, in funnel order. Keys mirror admin_user_list_v2's
// pipeline_stage exactly — the RPC computes the stage live (no cron, no
// stored status), the UI only labels and filters it.
// 'emailed' was a stage until 2026-12-22: it said what we did, not what the
// member did. It is now a sub-group of Evaluated (member_facts()).
const PIPELINE_STAGES: Array<{ key: string; label: string; color: string }> = [
  { key: 'signed_up', label: 'Signed up', color: '#8a8878' },
  { key: 'profile_started', label: 'Profile', color: '#6ea8fe' },
  { key: 'evaluated', label: 'Evaluated', color: '#f0a050' },
  { key: 'checkout_started', label: 'Checkout', color: '#f1c40f' },
  { key: 'subscriber', label: 'Subscriber', color: '#2ec486' },
  { key: 'leaving', label: 'Leaving', color: '#e67e22' },
  { key: 'churned', label: 'Churned', color: '#e74c3c' },
];

/** Sub-groups of a stage, in the order to show them (member_facts().sub_group). */
const STAGE_GROUPS: Record<string, Array<[key: string, label: string]>> = {
  signed_up: [['confirmed', 'email confirmed'], ['unconfirmed', 'not confirmed']],
  profile_started: [['basics_missing', 'basics missing'], ['athletic_unsaved', 'athletic data not saved'], ['eval_ready', 'ready to evaluate']],
  evaluated: [['not_emailed', 'not yet emailed'], ['emailed', 'follow-up sent']],
  checkout_started: [['this_week', 'this week'], ['older', 'older']],
  subscriber: [['not_started', 'not started'], ['active', 'active'], ['quiet', 'quiet 14+ days']],
  leaving: [['active', 'still active'], ['quiet', 'quiet 14+ days']],
  churned: [['recent', 'last 30 days'], ['older', 'older']],
};
/** What the people in a stage, or in one of its sub-groups, need. */
const STAGE_NEEDS: Record<string, string> = {
  signed_up: 'Made an account and have not started a profile.',
  'signed_up/confirmed': 'Made an account and have not started a profile.',
  'signed_up/unconfirmed': 'Never confirmed their email, so a message may not reach them.',
  profile_started: 'Started a profile and have not run their free evaluation.',
  'profile_started/basics_missing': 'Started the profile; the basics (age, height, bodyweight, gender, units) are not all in.',
  'profile_started/athletic_unsaved': 'Basics done; the athletic data section has not been saved.',
  'profile_started/eval_ready': 'Can run their free evaluation now and have not.',
  evaluated: 'Ran their evaluation and have not opened checkout.',
  'evaluated/not_emailed': 'Ran their evaluation; the automatic follow-up has not gone out yet.',
  'evaluated/emailed': 'Ran their evaluation and got the automatic follow-up; have not opened checkout.',
  checkout_started: 'Opened checkout and did not pay.',
  'checkout_started/this_week': 'Opened checkout in the last 7 days and did not pay.',
  'checkout_started/older': 'Opened checkout more than 7 days ago and did not pay.',
  subscriber: 'Paying now.',
  'subscriber/not_started': 'Paying, and have never logged an Engine session or a workout.',
  'subscriber/active': 'Paying, and in the app within the last 14 days.',
  'subscriber/quiet': 'Paying, with nothing in the app for 14 days or more.',
  leaving: 'Paying, with a cancellation scheduled.',
  'leaving/active': 'Cancellation scheduled; still using the app.',
  'leaving/quiet': 'Cancellation scheduled; nothing in the app for 14 days or more.',
  churned: 'Were paying and are not now.',
  'churned/recent': 'Stopped paying within the last 30 days.',
  'churned/older': 'Stopped paying more than 30 days ago.',
};

/** A recent moment worth knowing before writing to a member (admin_member_signals). */
type Signal = { user_id: string; kind: string; last_at: string; times: number; detail: string | null };
const SIGNAL_LABELS: Record<string, string> = {
  paywall: 'hit a paywall', upgrade: 'tapped upgrade', checkout: 'opened checkout, did not pay',
  billing_portal: 'opened billing', save_failed: 'a save failed', buying_intent: 'asked about buying',
};
const signalText = (g: Signal): string => {
  const times = Number(g.times) > 1 ? ` ×${g.times}` : '';
  const what = g.detail && g.kind !== 'save_failed' ? ` (${g.detail.replace(/_/g, ' ')})` : '';
  return `${SIGNAL_LABELS[g.kind] ?? g.kind}${what}${times} · ${new Date(g.last_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
};

/** A share as a whole percent, worked out for display only. */
const STAGE_OUTCOME_PCT = (part: number, whole: number): string => `${Math.round((part * 100) / whole)}%`;

/** What a member can hold, in the order to offer it as a filter. */
const PRODUCTS: Array<[feature: string, label: string]> = [
  ['engine', 'Engine'], ['programming', 'Programming'], ['nutrition', 'Nutrition'], ['ai_chat', 'AI Coach'],
];

const groupLabel = (stage: string | null, group: string | null): string =>
  (STAGE_GROUPS[stage ?? ''] ?? []).find(([k]) => k === group)?.[1] ?? '';

/** The member's stage as this page reads it. Before the 2026-12-22 migration
 *  runs the list still says 'emailed', which is Evaluated with the follow-up sent. */
function stageOfUser(u: { pipeline_stage?: string | null; stage_group?: string | null }): { stage: string | null; group: string | null } {
  if (u.pipeline_stage === 'emailed') return { stage: 'evaluated', group: 'emailed' };
  return { stage: u.pipeline_stage ?? null, group: u.stage_group ?? null };
}

function StageBadge({ stage, group }: { stage: string | null; group?: string | null }) {
  const spec = PIPELINE_STAGES.find(s => s.key === stage);
  if (!spec) return null;
  const sub = groupLabel(stage, group ?? null);
  return (
    <span style={{
      fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5,
      color: spec.color, background: spec.color + '20',
      padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap', flexShrink: 0,
    }}>
      {spec.label}{sub ? <span style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}> · {sub}</span> : null}
    </span>
  );
}

// ── Main Component ──

export default function AdminPage({ session }: { session: Session }) {
  const navigate = useNavigate();
  // The users view lives in the URL (tab + filters) so browser-back from a
  // user detail page restores the same category instead of resetting to the
  // overview (2026-10-26). States initialize from the URL; a sync effect
  // below writes them back with history replacement.
  const [searchParams, setSearchParams] = useSearchParams();
  const [navOpen, setNavOpen] = useState(false);
  const [role, setRole] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>(() => {
    const t = searchParams.get('tab');
    return t === 'overview' || t === 'engagement' || t === 'activity' ? t : 'users';
  });
  const [error, setError] = useState('');

  // Overview data
  const [overviewStats, setOverviewStats] = useState<any>(null);

  // Engagement data
  const [featureUsage, setFeatureUsage] = useState<any>(null);
  const [engagementPeriod, setEngagementPeriod] = useState(30);

  // AI Chat Insights (classified questions) — own window so the all-time
  // taxonomy mix stays available regardless of the engagement period.
  const [chatInsights, setChatInsights] = useState<any>(null);
  // Continuum population diagnostic (Phase 0): avg M per region across athletes — near 1.0 = the static curve is right.
  const [continuumPop, setContinuumPop] = useState<ContinuumPopulation | null>(null);
  const [insightsPeriod, setInsightsPeriod] = useState<number | null>(null); // null = all time

  useEffect(() => {
    if (activeTab !== 'engagement' || role !== 'admin') return;
    supabase.rpc('admin_chat_insights', { days_back: insightsPeriod })
      .then(({ data, error: err }) => {
        if (!err) setChatInsights(data);
      });
  }, [activeTab, insightsPeriod, role]);

  // Users data
  const [users, setUsers] = useState<any[]>([]);
  // Per stage: of the people you emailed there, how many later reached a
  // further stage and how many went on to pay (admin_stage_outcomes).
  // Per member: what they did in the last 14 days, newest first.
  const [signals, setSignals] = useState<Record<string, Signal[]>>({});
  const [signalOnly, setSignalOnly] = useState(() => searchParams.get('sig') === '1');
  const [outcomes, setOutcomes] = useState<Array<{ stage: string; emailed: number; moved_on: number; subscribed: number }>>([]);
  const [viewFilter, setViewFilter] = useState<string | null>(() => searchParams.get('view'));
  const [userSearch, setUserSearch] = useState(() => searchParams.get('q') ?? '');
  const [userSort, setUserSort] = useState<UserSort>(() => (searchParams.get('sort') as UserSort) || 'last_active');
  // What the member holds (an entitlement feature), or 'all'. The old
  // Subscribers / Non-subscribers row said what the stage bar says.
  const [productFilter, setProductFilter] = useState<string>(() => searchParams.get('product') ?? 'all');
  const [moreOpen, setMoreOpen] = useState(() => searchParams.get('dup') === '1' || (searchParams.get('comp') ?? 'all') !== 'all');
  const [showContacted, setShowContacted] = useState(false);
  const [competitionFilter, setCompetitionFilter] = useState<CompetitionFilter>(() => (searchParams.get('comp') as CompetitionFilter) || 'all');
  const [stageFilter, setStageFilter] = useState<string>(() => searchParams.get('stage') ?? 'all');
  const [groupFilter, setGroupFilter] = useState<string>(() => searchParams.get('group') ?? 'all');
  // Admin accounts are not members: left out of the list and of every count
  // unless asked for (to find your own test account).
  const [showAdmins, setShowAdmins] = useState(false);
  const [dupNamesOnly, setDupNamesOnly] = useState(() => searchParams.get('dup') === '1');

  // Mirror the users view into the URL. replace (not push) so filter clicks
  // never stack history entries — back always leaves the admin page.
  useEffect(() => {
    const p = new URLSearchParams();
    if (activeTab !== 'users') p.set('tab', activeTab);
    if (viewFilter) p.set('view', viewFilter);
    if (userSearch) p.set('q', userSearch);
    if (userSort !== 'last_active') p.set('sort', userSort);
    if (productFilter !== 'all') p.set('product', productFilter);
    if (signalOnly) p.set('sig', '1');
    if (competitionFilter !== 'all') p.set('comp', competitionFilter);
    if (stageFilter !== 'all') p.set('stage', stageFilter);
    if (stageFilter !== 'all' && groupFilter !== 'all') p.set('group', groupFilter);
    if (dupNamesOnly) p.set('dup', '1');
    setSearchParams(p, { replace: true });
  }, [activeTab, viewFilter, userSearch, userSort, productFilter, signalOnly, competitionFilter, stageFilter, groupFilter, dupNamesOnly, setSearchParams]);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    supabase.from('profiles').select('role').eq('id', session.user.id).single()
      .then(({ data }) => {
        setRole(data?.role || 'user');
        if (data?.role === 'admin') loadTab(activeTab);
        else setLoading(false);
      });
  }, []);

  const loadTab = async (tab: Tab) => {
    setError('');
    setLoading(true);
    try {
      switch (tab) {
        case 'overview': {
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
          const { data, error } = await supabase.rpc('admin_overview_stats', { tz });
          if (error) throw new Error(error.message);
          setOverviewStats(data);
          // best-effort: the diagnostic must never block the overview
          supabase.rpc('admin_continuum_population').then(({ data: pop }) => setContinuumPop((pop as ContinuumPopulation | null) ?? null), () => setContinuumPop(null));
          break;
        }
        case 'engagement': {
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
          const { data, error } = await supabase.rpc('admin_feature_usage', { days_back: engagementPeriod, tz });
          if (error) throw new Error(error.message);
          setFeatureUsage(data);
          break;
        }
        case 'users': {
          const { data, error } = await supabase.rpc('admin_user_list_v2');
          if (error) throw new Error(error.message);
          setUsers(data || []);
          // Its own call, and allowed to fail: before the 2026-12-22 migration
          // the function is not there, and the list still shows.
          const out = await supabase.rpc('admin_stage_outcomes');
          setOutcomes(Array.isArray(out.data) ? out.data : []);
          // The same: no signals, and no signal filter, until its migration runs.
          const sig = await supabase.rpc('admin_member_signals', { p_days: 14 });
          const byMember: Record<string, Signal[]> = {};
          for (const g of (Array.isArray(sig.data) ? sig.data : []) as Signal[]) (byMember[g.user_id] ??= []).push(g);
          setSignals(byMember);
          break;
        }
      }
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  };

  const switchTab = (tab: Tab) => {
    setActiveTab(tab);
    loadTab(tab);
  };

  // A dashboard tile was clicked: jump to Users with its filter applied.
  const openUserView = (key: string) => {
    setViewFilter(key);
    switchTab('users');
  };

  // Access denied
  if (role !== null && role !== 'admin') {
    return (
      <div className="app-layout">
        <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
        <div className="main-content">
          <header className="page-header">
            <button className="menu-btn" onClick={() => setNavOpen(true)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
            </button>
            <h1>Admin</h1>
          </header>
          <div className="page-body">
            <div className="empty-state"><p>Access denied. Admin role required.</p></div>
          </div>
        </div>
      </div>
    );
  }

  // How many accounts share each display name (normalized) — the fingerprint of
  // spam signups (one name across many emails). Only names held by 2+ accounts
  // land in the map; a lookup miss means "unique name".
  const members = showAdmins ? users : users.filter(u => u.role !== 'admin');
  const nameCounts = new Map<string, number>();
  for (const u of members) {
    const key = (u.full_name || '').trim().toLowerCase();
    if (!key) continue;
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const dupCountFor = (u: any): number => {
    const key = (u.full_name || '').trim().toLowerCase();
    if (!key) return 0;
    return nameCounts.get(key) ?? 0;
  };

  // Bulk-delete is reserved for unmistakable spam clusters: a display name
  // shared by this many+ zero-activity accounts. Small name collisions (e.g.
  // two real new users both named "Mike Johnson") never qualify — handle those
  // individually if ever needed.
  const SPAM_CLUSTER_MIN = 10;

  // Client-side preview of what the server will accept for deletion: a large
  // name cluster AND zero activity, never active, not paid, not admin. The edge
  // function re-checks the activity/paid/admin rails authoritatively — this is
  // just to size the button + confirm dialog (the cluster-size gate is
  // client-side, since the server gets only the ids the UI chooses to send).
  const isEligibleForDelete = (u: any): boolean =>
    dupCountFor(u) >= SPAM_CLUSTER_MIN &&
    u.role !== 'admin' &&
    !u.is_paid_subscriber &&
    !u.last_active &&
    Number(u.question_count ?? 0) === 0 &&
    Number(u.engine_sessions_count ?? 0) === 0 &&
    Number(u.nutrition_days_logged ?? 0) === 0 &&
    Number(u.workouts_logged ?? 0) === 0 &&
    Number(u.programs_count ?? 0) === 0;

  const deleteEligibleInView = async () => {
    const targets = filteredUsers.filter(isEligibleForDelete).map(u => u.id);
    if (targets.length === 0) return;
    const ok = window.confirm(
      `Permanently delete ${targets.length} zero-activity account${targets.length === 1 ? '' : 's'} in the current view?\n\n` +
      `Only accounts with NO activity, no paid subscription, and not admins will be removed (the server re-checks). This cannot be undone.`,
    );
    if (!ok) return;
    setDeleting(true);
    setError('');
    let deleted = 0, skipped = 0, failed = 0;
    try {
      for (let i = 0; i < targets.length; i += 100) {
        const chunk = targets.slice(i, i + 100);
        const { data, error } = await supabase.functions.invoke('admin-delete-users', { body: { ids: chunk } });
        if (error) throw new Error(error.message);
        if (data?.error) throw new Error(data.error);
        deleted += (data?.deleted?.length ?? 0);
        skipped += (data?.skipped?.length ?? 0);
        failed += (data?.failed?.length ?? 0);
      }
      await loadTab('users');
      alert(`Done. Deleted ${deleted}, skipped ${skipped}, failed ${failed}.`);
    } catch (e: any) {
      setError(`Delete failed: ${e.message}`);
    }
    setDeleting(false);
  };

  // Filtered users
  const activeViewFilter = getViewFilter(viewFilter);
  const filteredUsers = members.filter(u => {
    if (activeViewFilter && !activeViewFilter.test(u)) return false;
    if (stageFilter !== 'all' && stageOfUser(u).stage !== stageFilter) return false;
    if (stageFilter !== 'all' && groupFilter !== 'all' && stageOfUser(u).group !== groupFilter) return false;
    if (productFilter !== 'all' && !(u.entitlements ?? []).includes(productFilter)) return false;
    if (signalOnly && !signals[u.id]) return false;
    if (competitionFilter === 'linked' && !u.competition_linked) return false;
    if (competitionFilter === 'not_linked' && u.competition_linked) return false;
    if (dupNamesOnly && dupCountFor(u) < 2) return false;
    if (userSearch) {
      const q = userSearch.toLowerCase();
      if (
        !(u.full_name || '').toLowerCase().includes(q) &&
        !(u.email || '').toLowerCase().includes(q)
      ) return false;
    }
    return true;
  }).sort((a, b) => {
    // Descending; the RPC's default order is last_active DESC, so re-sorting
    // by it here is a no-op unless another sort was chosen and reverted.
    const spec = USER_SORTS.find(s => s.key === userSort)!;
    if (spec.kind === 'contact') {
      // Ascending by last contact, never-contacted at the very top — the
      // opposite polarity of every other sort, because this one is a to-do
      // list: the most neglected user is the most urgent row.
      // "Contact" is an email you wrote; a list without that column (before
      // the 2026-12-22 migration) falls back to any email.
      const at = (u: (typeof users)[number]) => u.personal_email_count !== undefined ? u.last_personal_email_at : u.last_email_at;
      const av = at(a) ? new Date(at(a)).getTime() : -1;
      const bv = at(b) ? new Date(at(b)).getTime() : -1;
      return av - bv;
    }
    if (spec.kind === 'date') {
      const av = a[userSort] ? new Date(a[userSort]).getTime() : 0;
      const bv = b[userSort] ? new Date(b[userSort]).getTime() : 0;
      return bv - av;
    }
    return Number(b[userSort] ?? 0) - Number(a[userSort] ?? 0);
  });

  const maxTrend = featureUsage?.chat_by_day
    ? Math.max(...featureUsage.chat_by_day.map((d: any) => d.questions), 1)
    : 1;

  // A chosen stage is worked as a list: the people you have not written to
  // yourself first, the ones you have folded away below. "Written to
  // yourself" is an email from the composer (last_personal_email_at); the
  // automatic ones reach nearly everyone. Until the list carries that column
  // (the 2026-12-22 migration) the stage is shown as one list.
  const knowsContact = users.some(u => u.personal_email_count !== undefined);
  const splitList = stageFilter !== 'all' && knowsContact;
  const toGo = filteredUsers.filter(u => !u.last_personal_email_at);
  const contacted = filteredUsers.filter(u => !!u.last_personal_email_at);

  const renderMemberRow = (u: (typeof users)[number]) => (
                    <div
                      key={u.id}
                      onClick={() => navigate(`/admin/users/${u.id}`)}
                      style={{
                        background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10,
                        padding: '14px 18px', cursor: 'pointer', transition: 'border-color .15s',
                      }}
                      onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--border-light)')}
                      onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)')}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 600 }}>{u.full_name || 'No name'}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.email}</div>
                        </div>
                        <StageBadge stage={stageOfUser(u).stage} group={stageOfUser(u).group} />
                        {/* No badge for "contacted": it counted automatic emails
                            too and disagreed with the line below, which says
                            whether you have written to them yourself. */}
                        {dupCountFor(u) >= 2 && (
                          <span
                            title={`${dupCountFor(u)} accounts share the name "${u.full_name}"`}
                            style={{ fontSize: 10, fontWeight: 700, color: '#e74c3c', background: '#e74c3c20', padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap' }}
                          >
                            ⚠ {dupCountFor(u)}× name
                          </span>
                        )}
                        {!u.email_confirmed && (
                          <span
                            title="Email never confirmed"
                            style={{ fontSize: 10, fontWeight: 600, color: '#f1c40f', background: '#f1c40f20', padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap' }}
                          >
                            unconfirmed
                          </span>
                        )}
                        {u.competition_linked && (
                          <span
                            title={u.competition_athlete_label ? `Competition linked: ${u.competition_athlete_label}` : 'Competition linked'}
                            style={{ fontSize: 10, fontWeight: 600, color: '#2ec486', background: '#2ec48620', padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}
                          >
                            🔗 {u.competition_athlete_label || 'Linked'}
                          </span>
                        )}
                        {u.past_user && (
                          <span
                            title={u.past_user_unsubscribed
                              ? 'Past customer who unsubscribed from email on a previous platform: think before writing to them'
                              : 'Past customer — matched a Resend audience from the previous platforms'}
                            style={{
                              fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap',
                              color: u.past_user_unsubscribed ? '#e8a33d' : '#b389f0',
                              background: u.past_user_unsubscribed ? '#e8a33d20' : '#b389f020',
                            }}
                          >
                            {u.past_user_unsubscribed ? 'past user · unsubscribed' : 'past user'}
                          </span>
                        )}
                        {u.role === 'admin' && (
                          <span style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase', color: 'var(--accent)', background: 'var(--accent-glow)', padding: '2px 8px', borderRadius: 4 }}>Admin</span>
                        )}
                        {/* Straight to the member's page and its email composer.
                            The outreach tag ("never ran the free evaluation")
                            is pre-checked only for the two stages it is true
                            of; it used to be pre-checked for everyone. */}
                        <button
                          onClick={e => { e.stopPropagation(); navigate(`/admin/users/${u.id}${['signed_up', 'profile_started'].includes(stageOfUser(u).stage ?? '') ? '?outreach=1' : ''}`); }}
                          title="Email this member (opens their page and the composer)"
                          style={{
                            fontSize: 11, fontWeight: 600, padding: '4px 10px', borderRadius: 6,
                            border: '1px solid var(--border)', background: 'var(--surface2)',
                            color: 'var(--text-dim)', cursor: 'pointer', fontFamily: "'Outfit', sans-serif",
                            whiteSpace: 'nowrap',
                          }}
                        >
                          ✉ Message
                        </button>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="2"><polyline points="9 18 15 12 9 6" /></svg>
                      </div>

                      {/* Entitlements */}
                      {u.entitlements && u.entitlements.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
                          {u.entitlements.map((f: string) => <FeatureBadge key={f} feature={f} />)}
                        </div>
                      )}

                      {/* Signals: the two newest things they did in the last 14
                          days; the rest are on the hover. */}
                      {signals[u.id] && (
                        <div
                          style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}
                          title={signals[u.id].map(signalText).join('\n')}
                        >
                          {signals[u.id].slice(0, 2).map(g => (
                            <span key={g.kind} style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent)', background: 'var(--accent-glow)', padding: '2px 8px', borderRadius: 4 }}>
                              {signalText(g)}
                            </span>
                          ))}
                          {signals[u.id].length > 2 && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>and {signals[u.id].length - 2} more</span>}
                        </div>
                      )}

                      {/* Activity summary */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono', monospace" }}>
                        {u.question_count > 0 && <span>{u.question_count} questions</span>}
                        {u.engine_sessions_count > 0 && <span>{u.engine_sessions_count} engine</span>}
                        {u.nutrition_days_logged > 0 && <span>{u.nutrition_days_logged}d nutrition</span>}
                        {u.workouts_logged > 0 && <span>{u.workouts_logged} workouts</span>}
                        {u.programs_count > 0 && <span>{u.programs_count} program{u.programs_count > 1 ? 's' : ''}</span>}
                        {u.last_active && (
                          <span>last seen {new Date(u.last_active).toLocaleDateString()}</span>
                        )}
                        {!u.last_active && <span>never seen</span>}
                        {/* What the Subscriber health table had: for someone
                            holding a product, is it a live subscription, do
                            they still sign in, is the app on their phone. */}
                        {u.entitlement_sources && u.entitlements?.length > 0 && (
                          <>
                            <span>{u.last_sign_in_at ? `signed in ${new Date(u.last_sign_in_at).toLocaleDateString()}` : 'never signed in'}</span>
                            <span>{u.pwa_installed ? 'app installed' : 'app not installed'}</span>
                            {!u.entitlement_sources.includes('stripe') && (
                              <span title={`Access from: ${u.entitlement_sources.join(', ')}`} style={{ color: '#e8a33d' }}>not a Stripe subscription</span>
                            )}
                          </>
                        )}
                        {u.last_personal_email_at && <span>you emailed {new Date(u.last_personal_email_at).toLocaleDateString()}</span>}
                        {u.personal_email_count !== undefined && !u.last_personal_email_at && <span>not emailed by you</span>}
                      </div>
                    </div>
  );

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1>Admin</h1>
          <div className="source-toggle" style={{ marginLeft: 'auto' }}>
            {/* Members (the member list, key 'users') opens first: it is where the
                work is. Overview and Engagement are the totals. */}
            {(['users', 'activity', 'overview', 'engagement'] as const).map(tab => (
              <button
                key={tab}
                className={'source-btn ' + (activeTab === tab ? 'active' : '')}
                onClick={() => switchTab(tab)}
              >
                {TAB_LABELS[tab]}
              </button>
            ))}
          </div>
        </header>
        <div className="page-body">
          <div style={{ maxWidth: 900, margin: '0 auto' }}>
            {error && <div className="auth-error" style={{ display: 'block', marginBottom: 16 }}>{error}</div>}

            {loading ? <div className="page-loading"><div className="loading-pulse" /></div> :

            /* ===== Overview Tab ===== */
            activeTab === 'overview' && overviewStats ? (
              <>
                <SectionHeader>Active Users</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Today" value={overviewStats.active_today} />
                  <StatCard label="7 Days" value={overviewStats.active_7d} />
                  <StatCard label="30 Days" value={overviewStats.active_30d} />
                  <StatCard label="Total Users" value={overviewStats.total_users} />
                </div>
                <LinkRow links={[['Reports', '/admin/reports']]} go={navigate} />

                <SectionHeader>Signups</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Last 7 Days" value={overviewStats.new_signups_7d} onClick={() => openUserView('signups_7d')} />
                  <StatCard label="Last 30 Days" value={overviewStats.new_signups_30d} onClick={() => openUserView('signups_30d')} />
                </div>

                <SectionHeader>Entitlements</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Users with Access" value={overviewStats.users_with_entitlements} sub={`of ${overviewStats.total_users} total`} onClick={() => openUserView('with_access')} />
                  {overviewStats.entitled_users && overviewStats.entitled_users.map((e: any) => (
                    <StatCard key={e.feature} label={e.feature.replace(/_/g, ' ')} value={e.count} onClick={() => openUserView(`ent:${e.feature}`)} />
                  ))}
                </div>

                <SectionHeader>Profile → Program Funnel</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Profiles with Lifts" value={overviewStats.profiles_with_lifts} onClick={() => openUserView('with_lifts')} />
                  <StatCard label="With Evaluation" value={overviewStats.profiles_with_evaluation} onClick={() => openUserView('with_eval')} />
                  <StatCard label="With Program" value={overviewStats.profiles_with_program} onClick={() => openUserView('with_program')} />
                  {/* Where people stalled. Counted by the server (they were one
                      total minus another, subtracted here, and matched no list).
                      '—' until the 2026-12-22 migration has run. */}
                  <StatCard
                    label="Lifts, No Eval"
                    value={overviewStats.lifts_no_eval ?? '—'}
                    sub="stalled before evaluation"
                    onClick={() => openUserView('lifts_no_eval')}
                  />
                  <StatCard
                    label="Eval, No Program"
                    value={overviewStats.eval_no_program ?? '—'}
                    sub="stalled before program"
                    onClick={() => openUserView('eval_no_program')}
                  />
                </div>

                {/* Not about members: the system's own checks and the content consoles. */}
                <SectionHeader>Tools</SectionHeader>
                <LinkRow links={[['Ops Health', '/admin/ops'], ['Research Library', '/admin/research'], ['Signatures', '/admin/signatures'], ['Program Score', '/admin/program-score']]} go={navigate} />
              </>
            ) :

            /* ===== Engagement Tab ===== */
            activeTab === 'engagement' && featureUsage ? (
              <>
                {/* Period selector */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 24 }}>
                  {[7, 30, 90].map(d => (
                    <button
                      key={d}
                      className={'source-btn ' + (engagementPeriod === d ? 'active' : '')}
                      onClick={() => { setEngagementPeriod(d); loadTab('engagement'); }}
                    >
                      {d}d
                    </button>
                  ))}
                </div>

                <SectionHeader>Chat</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Questions" value={featureUsage.chat_questions} />
                  <StatCard label="Users" value={featureUsage.chat_users} />
                  <StatCard label="Input Tokens" value={Number(featureUsage.total_input_tokens).toLocaleString()} />
                  <StatCard label="Output Tokens" value={Number(featureUsage.total_output_tokens).toLocaleString()} />
                </div>
                <div style={{ marginTop: 12 }}>
                  <button
                    onClick={() => navigate('/admin/ratings')}
                    style={{
                      background: 'var(--accent-glow)', color: 'var(--accent)',
                      border: '1px solid var(--border)', borderRadius: 8,
                      padding: '8px 16px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                      fontFamily: "'Outfit', sans-serif",
                    }}
                  >
                    View Chat Ratings →
                  </button>
                </div>

                {/* Conditioning continuum — population diagnostic (spec §3.6) */}
                {continuumPop && (continuumPop.athletes_with_curve ?? 0) > 0 && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 32, marginBottom: 12 }}>
                      <h3 style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--accent)', margin: 0 }}>
                        Continuum · population
                      </h3>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 'auto' }}>
                        {continuumPop.athletes_with_curve} athletes with a curve · avg M by region (1.0 = balanced; a region off 1.0 across athletes means the reference curve is wrong there)
                      </span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table className="admin-table" style={{ fontSize: 12 }}>
                        <thead><tr><th>region</th>{(continuumPop.regions ?? []).map((r) => <th key={r.label}>{r.label}</th>)}</tr></thead>
                        <tbody>
                          <tr><td>avg M (measured)</td>{(continuumPop.regions ?? []).map((r) => <td key={r.label}>{r.avg_m_measured ?? '—'}</td>)}</tr>
                          <tr><td>athletes measured</td>{(continuumPop.regions ?? []).map((r) => <td key={r.label}>{r.n_measured}</td>)}</tr>
                          <tr><td>avg M (all)</td>{(continuumPop.regions ?? []).map((r) => <td key={r.label}>{r.avg_m_all ?? '—'}</td>)}</tr>
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {/* AI Chat Insights — classified question labels */}
                {chatInsights && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 32, marginBottom: 12 }}>
                      <h3 style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--accent)', margin: 0 }}>
                        AI Chat Insights
                      </h3>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {([[null, 'All'], [90, '90d'], [30, '30d'], [7, '7d']] as const).map(([d, label]) => (
                          <button
                            key={label}
                            className={'source-btn ' + (insightsPeriod === d ? 'active' : '')}
                            onClick={() => setInsightsPeriod(d)}
                            style={{ fontSize: 11, padding: '4px 10px' }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 'auto' }}>
                        {chatInsights.total_classified} classified
                        {chatInsights.unclassified > 0 && ` · ${chatInsights.unclassified} pending`}
                      </span>
                    </div>

                    {/* Topic distribution */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 14 }}>
                      {(chatInsights.topics ?? []).map((t: any) => {
                        const total = Math.max(chatInsights.total_classified, 1);
                        const pct = (t.n / total) * 100;
                        return (
                          <div key={t.topic} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11, color: 'var(--text-dim)', width: 88, flexShrink: 0, textTransform: 'capitalize' }}>{t.topic}</span>
                            <div className="admin-trend-bar" style={{ width: Math.max(2, pct * 2.4) }} />
                            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: 'var(--text-dim)' }}>
                              {t.n} <span style={{ color: 'var(--text-muted)' }}>({pct.toFixed(1)}%)</span>
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Signal counts */}
                    <div className="admin-stats-grid">
                      <StatCard label="Feature Requests" value={(chatInsights.intents ?? []).find((i: any) => i.intent === 'feature_request')?.n ?? 0} />
                      <StatCard label="Complaints" value={(chatInsights.intents ?? []).find((i: any) => i.intent === 'complaint')?.n ?? 0} />
                      <StatCard label="Review Worthy" value={chatInsights.review_worthy_n ?? 0} />
                      <StatCard label="Buying Intent" value={chatInsights.buying_intent_n ?? 0} />
                    </div>

                    {/* Feature request + review feeds */}
                    {([
                      ['Latest Feature Requests', chatInsights.feature_requests],
                      ['Review Queue', chatInsights.review_queue],
                    ] as const).map(([title, rows]) => (rows ?? []).length > 0 && (
                      <div key={title} style={{ marginTop: 14 }}>
                        <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 6 }}>
                          {title}
                        </div>
                        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '2px 12px' }}>
                          {(rows as any[]).map((r, i) => (
                            <button
                              key={i}
                              onClick={() => navigate(`/admin/users/${r.user_id}/chat`)}
                              style={{
                                display: 'flex', alignItems: 'baseline', gap: 10, width: '100%',
                                padding: '7px 0', textAlign: 'left', background: 'none', border: 'none',
                                borderBottom: '1px solid var(--border)', cursor: 'pointer', fontFamily: 'inherit',
                              }}
                            >
                              <span style={{ flex: 1, fontSize: 12, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {r.question}
                              </span>
                              <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono', monospace", flexShrink: 0 }}>
                                {new Date(r.asked_at).toLocaleDateString('en', { month: 'short', day: 'numeric' })}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </>
                )}

                {/* Daily trend */}
                {featureUsage.chat_by_day && featureUsage.chat_by_day.length > 0 && (
                  <>
                    <SectionHeader>Daily Questions</SectionHeader>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {featureUsage.chat_by_day.map((d: any) => (
                        <div key={d.day} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
                          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: 'var(--text-muted)', width: 52, flexShrink: 0 }}>
                            {new Date(d.day).toLocaleDateString('en', { month: 'short', day: 'numeric' })}
                          </span>
                          <div className="admin-trend-bar" style={{ width: Math.max(2, (d.questions / maxTrend) * 200) }} />
                          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: 'var(--text-dim)', width: 24 }}>{d.questions}</span>
                          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, color: 'var(--text-muted)' }}>{d.users}u</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                <SectionHeader>Engine</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Sessions" value={featureUsage.engine_sessions} />
                  <StatCard label="Users" value={featureUsage.engine_users} />
                </div>

                <SectionHeader>Nutrition</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Entries" value={featureUsage.nutrition_entries} />
                  <StatCard label="Users" value={featureUsage.nutrition_users} />
                  <StatCard label="Days Logged" value={featureUsage.nutrition_days_logged} />
                </div>

                <SectionHeader>Programs & Workouts</SectionHeader>
                <div className="admin-stats-grid">
                  <StatCard label="Programs Generated" value={featureUsage.programs_generated} />
                  <StatCard label="Evaluations Run" value={featureUsage.evaluations_run} />
                  <StatCard label="Workouts Logged" value={featureUsage.workouts_logged} />
                  <StatCard label="Workout Users" value={featureUsage.workout_users} />
                </div>
              </>
            ) :

            /* ===== Users Tab ===== */
            activeTab === 'activity' ? (
              <ActivityFeed
                stages={PIPELINE_STAGES}
                renderStage={(stage, group) => <StageBadge stage={stage} group={group} />}
                onNavigate={navigate}
              />
            ) : activeTab === 'users' ? (
              <>
                {/* Active tile-view filter (set by clicking a dashboard stat) */}
                {activeViewFilter && (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12,
                    padding: '10px 14px', background: 'var(--accent-glow)',
                    border: '1px solid var(--accent)', borderRadius: 8,
                  }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', flex: 1 }}>
                      {activeViewFilter.label} — {filteredUsers.length} user{filteredUsers.length !== 1 ? 's' : ''}
                    </span>
                    <button
                      onClick={() => setViewFilter(null)}
                      style={{
                        background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer',
                        fontSize: 13, fontWeight: 700, fontFamily: "'Outfit', sans-serif", padding: '2px 6px',
                      }}
                    >
                      ✕ Clear
                    </button>
                  </div>
                )}

                {/* Search */}
                <div style={{ marginBottom: 12 }}>
                  <input
                    type="text"
                    placeholder="Search by name or email..."
                    value={userSearch}
                    onChange={e => setUserSearch(e.target.value)}
                    style={{
                      width: '100%', padding: '10px 14px', fontSize: 14,
                      background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
                      color: 'var(--text)', fontFamily: "'Outfit', sans-serif",
                    }}
                  />
                </div>

                {/* Sort */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Sort by</span>
                  <select
                    value={userSort}
                    onChange={e => setUserSort(e.target.value as UserSort)}
                    style={{
                      background: 'var(--surface)', color: 'var(--text)',
                      border: '1px solid var(--border)', borderRadius: 6,
                      padding: '6px 10px', fontSize: 12, fontFamily: "'Outfit', sans-serif",
                    }}
                  >
                    {USER_SORTS.map(s => (
                      <option key={s.key} value={s.key}>{s.label}</option>
                    ))}
                  </select>
                </div>

                {/* Pipeline stage filter — one stage per user, computed live
                    by the RPC. Counts are across ALL users so the chips read
                    as a funnel snapshot regardless of other filters. */}
                <div className="source-toggle" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
                  {[{ key: 'all', label: 'All', color: '' }, ...PIPELINE_STAGES].map(s => {
                    const count = s.key === 'all'
                      ? members.length
                      : members.filter(u => stageOfUser(u).stage === s.key).length;
                    return (
                      <button
                        key={s.key}
                        className={'source-btn ' + (stageFilter === s.key ? 'active' : '')}
                        onClick={() => { setStageFilter(s.key); setGroupFilter('all'); }}
                      >
                        {s.label} <span style={{ opacity: 0.6 }}>{count}</span>
                      </button>
                    );
                  })}
                </div>

                {/* The chosen stage's sub-groups: who in it needs what. */}
                {stageFilter !== 'all' && STAGE_GROUPS[stageFilter] && (
                  <div className="source-toggle" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
                    {[['all', 'All'] as [string, string], ...STAGE_GROUPS[stageFilter]].map(([key, label]) => {
                      const inStage = members.filter(u => stageOfUser(u).stage === stageFilter);
                      const count = key === 'all' ? inStage.length : inStage.filter(u => stageOfUser(u).group === key).length;
                      return (
                        <button
                          key={key}
                          className={'source-btn ' + (groupFilter === key ? 'active' : '')}
                          onClick={() => setGroupFilter(key)}
                        >
                          {label} <span style={{ opacity: 0.6 }}>{count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Product: what the member holds. */}
                <div className="source-toggle" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
                  {[['all', 'Any product'] as [string, string], ...PRODUCTS].map(([key, label]) => (
                    <button
                      key={key}
                      className={'source-btn ' + (productFilter === key ? 'active' : '')}
                      onClick={() => setProductFilter(key)}
                    >
                      {label}
                      {key !== 'all' && <span style={{ opacity: 0.6 }}> {members.filter(u => (u.entitlements ?? []).includes(key)).length}</span>}
                    </button>
                  ))}
                  {Object.keys(signals).length > 0 && (
                    <button
                      className={'source-btn ' + (signalOnly ? 'active' : '')}
                      onClick={() => setSignalOnly(v => !v)}
                      title="Members who hit a paywall, tapped upgrade, opened checkout or billing, had a save fail, or asked about buying, in the last 14 days"
                    >
                      {signalOnly ? '✓ ' : ''}Has a signal
                      <span style={{ opacity: 0.6 }}> {members.filter(u => signals[u.id]).length}</span>
                    </button>
                  )}
                  <button
                    className={'source-btn ' + (moreOpen ? 'active' : '')}
                    onClick={() => setMoreOpen(v => !v)}
                    title="Competition link, duplicate names, admin accounts"
                  >
                    More filters {moreOpen ? '▴' : '▾'}
                  </button>
                </div>

                {/* The filters used now and then. */}
                {moreOpen && (
                  <>
                    <div className="source-toggle" style={{ marginBottom: 12 }}>
                      {([
                        ['all', 'All'],
                        ['linked', 'Competition linked'],
                        ['not_linked', 'Not linked'],
                      ] as const).map(([key, label]) => (
                        <button
                          key={key}
                          className={'source-btn ' + (competitionFilter === key ? 'active' : '')}
                          onClick={() => setCompetitionFilter(key)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {/* Abuse signal: isolate accounts sharing a display name. */}
                    <div className="source-toggle" style={{ marginBottom: 12 }}>
                      <button
                        className={'source-btn ' + (dupNamesOnly ? 'active' : '')}
                        onClick={() => setDupNamesOnly(v => !v)}
                      >
                        {dupNamesOnly ? '✓ ' : ''}Duplicate names only
                      </button>
                      <button
                        className={'source-btn ' + (showAdmins ? 'active' : '')}
                        onClick={() => setShowAdmins(v => !v)}
                        title="Admin accounts are left out of the list and of every count"
                      >
                        {showAdmins ? '✓ ' : ''}Show admin accounts
                      </button>
                    </div>
                  </>
                )}

                {/* The chosen stage as a list to get through: what these people
                    need, and how many you have written to yourself. */}
                {stageFilter !== 'all' && (
                  <div style={{ marginBottom: 12, padding: '12px 16px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface)' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8, justifyContent: 'space-between' }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>
                        {PIPELINE_STAGES.find(x => x.key === stageFilter)?.label ?? stageFilter}
                        {groupFilter !== 'all' && <span style={{ fontWeight: 500 }}> · {groupLabel(stageFilter, groupFilter)}</span>}
                      </div>
                      {knowsContact && (
                        <div style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {toGo.length} to go · {contacted.length} emailed by you
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                      {STAGE_NEEDS[groupFilter !== 'all' ? `${stageFilter}/${groupFilter}` : stageFilter] ?? ''}
                    </div>
                    {/* What followed your emails at this stage. It is the whole
                        stage's figure also with a sub-group chosen: which
                        sub-group someone was in back then is not kept. */}
                    {(() => {
                      const o = outcomes.find(x => x.stage === stageFilter);
                      if (!o || Number(o.emailed) === 0) return null;
                      const emailed = Number(o.emailed), moved = Number(o.moved_on), paid = Number(o.subscribed);
                      return (
                        <div
                          style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}
                          title="Counts anyone who reached a later stage at any time after your first email to them at this stage, whether or not the email was the reason."
                        >
                          Of {emailed} {emailed === 1 ? 'person' : 'people'} you emailed at this stage{groupFilter !== 'all' ? ' (all sub-groups)' : ''}, {moved} later moved on ({STAGE_OUTCOME_PCT(moved, emailed)}) · {paid} went on to pay
                        </div>
                      );
                    })()}
                  </div>
                )}

                {(() => {
                  const confirmed = filteredUsers.filter(u => u.email_confirmed).length;
                  const unconfirmed = filteredUsers.length - confirmed;
                  return (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                      {filteredUsers.length} member{filteredUsers.length !== 1 ? 's' : ''}
                      {' · '}
                      {confirmed} confirmed, {unconfirmed} unconfirmed
                    </div>
                  );
                })()}

                {/* Danger zone — only when the duplicate-names filter is on, so
                    bulk-delete is never one click away during normal browsing. */}
                {dupNamesOnly && (() => {
                  const eligible = filteredUsers.filter(isEligibleForDelete).length;
                  return (
                    <div style={{ marginBottom: 12, padding: 12, border: '1px solid #e74c3c', background: '#e74c3c14', borderRadius: 8 }}>
                      <div style={{ fontSize: 12, color: 'var(--text)', marginBottom: 8 }}>
                        {eligible} of {filteredUsers.length} in view are eligible to delete
                        {' '}(name shared by {SPAM_CLUSTER_MIN}+ accounts · zero activity · not paid · not admin).
                        {' '}Other accounts are protected.
                      </div>
                      <button
                        onClick={deleteEligibleInView}
                        disabled={deleting || eligible === 0}
                        style={{
                          fontSize: 13, fontWeight: 600, padding: '8px 16px', borderRadius: 6,
                          border: 'none', cursor: deleting || eligible === 0 ? 'default' : 'pointer',
                          background: eligible === 0 ? 'var(--surface)' : '#e74c3c',
                          color: eligible === 0 ? 'var(--text-muted)' : '#fff',
                          opacity: deleting ? 0.6 : 1,
                        }}
                      >
                        {deleting ? 'Deleting…' : `Delete ${eligible} zero-activity account${eligible === 1 ? '' : 's'}`}
                      </button>
                    </div>
                  );
                })()}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(splitList ? toGo : filteredUsers).map(renderMemberRow)}
                  {filteredUsers.length === 0 && <div className="empty-state"><p>No members found.</p></div>}
                  {splitList && toGo.length === 0 && filteredUsers.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '8px 2px' }}>Nobody left to go in this group.</div>
                  )}
                  {splitList && contacted.length > 0 && (
                    <>
                      <button
                        onClick={() => setShowContacted(v => !v)}
                        style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', padding: '8px 2px', fontFamily: "'Outfit', sans-serif" }}
                      >
                        {showContacted ? '▾' : '▸'} {showContacted ? 'Hide' : 'Show'} the {contacted.length} you have emailed
                      </button>
                      {showContacted && contacted.map(renderMemberRow)}
                    </>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

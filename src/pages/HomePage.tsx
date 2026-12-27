import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { useEntitlements } from '../hooks/useEntitlements';
import Nav from '../components/Nav';
import { MessageSquare, Trophy, Flame, Dumbbell, Apple, BookOpen, Gauge, User, ChevronRight, Lock, Settings, Shield } from 'lucide-react';
import type { PositionAnswer } from '../../supabase/functions/_shared/program-position-answer.ts';
import { fetchProfilePage } from '../lib/profileSteps';
import { READY_TO_GENERATE } from '../lib/profileFormRules';
import InstallPrompt from '../components/InstallPrompt';

/**
 * HomePage — the persistent landing at `/` (chat moved to `/chat`).
 *
 * One unified layout for everyone:
 *   - A context-aware primary card (the obvious next action given the user's
 *     profile / eval / program state; for a no-program user it leads with the
 *     free AI Coach trial).
 *   - A full tile grid. Free/owned surfaces are active; paid surfaces the user
 *     doesn't have render dimmed + locked and route to checkout. Coach (free
 *     trial), Athlete Data (free), and Profile are always active.
 */
export default function HomePage({ session }: { session: Session }) {
  const navigate = useNavigate();
  const { hasFeature, hasEngineAccess, isAdmin, loading: entLoading } = useEntitlements(session.user.id);
  const [navOpen, setNavOpen] = useState(false);
  const [hasProfile, setHasProfile] = useState(false);
  // DB-truth step flags (2026-10-08): the welcome card's checkmarks and CTA
  // must match what the profile page itself shows. basicsDone mirrors Step 1
  // (saved basics data); profileReviewed mirrors Step 2 (athletic_reviewed_at
  // — stamped only by Save My Numbers). The old any-numbers heuristic showed
  // step 1 red after Basics saved, and green from a single unsaved lift.
  const [basicsDone, setBasicsDone] = useState(false);
  const [profileReviewed, setProfileReviewed] = useState(false);
  // Step 3 (AI Programming) is filled in, by the profile page's own rule.
  const [step3Done, setStep3Done] = useState(false);
  const [hasEvaluation, setHasEvaluation] = useState(false);
  // Holds the Engine and not Programming: the server's answer.
  const [engineOnly, setEngineOnly] = useState(false);
  const [hasProgram, setHasProgram] = useState(false);
  // Their next program day, from the server (program-position).
  const [nextUp, setNextUp] = useState<PositionAnswer | null>(null);
  const [hasEngineProgram, setHasEngineProgram] = useState(false);
  const [hasCompetitionLink, setHasCompetitionLink] = useState(false);
  // Their newest evaluation, as its own first lines say it (see the card).
  const [evaluationCard, setEvaluationCard] = useState<{ when: string; headline: string; priority: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const hasProgramming = isAdmin || hasFeature('programming');
  const hasEngine = hasEngineAccess;
  const hasNutrition = isAdmin || hasFeature('nutrition');
  // Show the All Access bundle CTA to anyone missing at least one paid module
  // (hidden for all-access users + admin).
  const showAllAccess = !isAdmin && !(hasProgramming && hasEngine && hasNutrition);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [progRes, profileRes, answer] = await Promise.all([
          // Archived programs (2026-11-21) are kept to look back on but are not
          // "a program": a returner sees what a new subscriber sees.
          supabase.from('programs').select('id').eq('user_id', session.user.id).neq('committed', false).is('archived_at', null).limit(1),
          supabase.from('athlete_profiles').select('competition_athlete_id, engine_program_version').eq('user_id', session.user.id).maybeSingle(),
          // Which profile steps are done, whether the profile holds any numbers,
          // whether a finished evaluation counts, and which story Home tells: the
          // server's answer, never worked out here. Unknown (null) leaves every
          // step not shown as done.
          fetchProfilePage(),
        ]);
        if (cancelled) return;
        if (profileRes.data) {
          const d = profileRes.data as { competition_athlete_id?: string | null; engine_program_version?: string | null };
          setHasEngineProgram(!!d.engine_program_version);
          setHasCompetitionLink(!!d.competition_athlete_id);
        }
        const steps = answer?.steps ?? null;
        setBasicsDone(steps?.tier1.complete === true);
        setProfileReviewed(steps?.tier2.complete === true);
        setStep3Done(steps?.tier3.complete === true);
        setHasProfile(answer?.page.has_profile_data === true);
        // After an archive only an evaluation run since then counts.
        setHasEvaluation(answer?.page.has_evaluation === true);
        setEngineOnly(answer?.page.engine_only === true);
        setHasProgram(!!(progRes.data && progRes.data.length > 0));
        if (answer?.page.has_evaluation === true) {
          // Read after the page is up; a failed read leaves the card out.
          const { data } = await supabase
            .from('profile_evaluations')
            .select('structured_evaluation, created_at')
            .eq('user_id', session.user.id).eq('visible', true).eq('status', 'complete')
            .order('created_at', { ascending: false }).limit(1)
            .then((r) => r, () => ({ data: null }));
          const row = ((data as unknown[] | null) ?? [])[0] as { structured_evaluation?: { headline_takeaway?: unknown; weaknesses_and_priorities?: unknown } | null; created_at?: string | null } | undefined;
          const headline = typeof row?.structured_evaluation?.headline_takeaway === 'string' ? row.structured_evaluation.headline_takeaway.trim() : '';
          const first = Array.isArray(row?.structured_evaluation?.weaknesses_and_priorities) ? row.structured_evaluation.weaknesses_and_priorities[0] : null;
          if (!cancelled) {
            setEvaluationCard(row ? {
              when: row.created_at ? new Date(row.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '',
              headline,
              priority: typeof first === 'string' ? first.trim() : '',
            } : null);
          }
        }
        if (progRes.data && progRes.data.length > 0) {
          // Read after the page is up; a failed read leaves the plain card.
          const { data } = await supabase.functions.invoke('program-position', { body: {} }).catch(() => ({ data: null }));
          if (!cancelled) setNextUp((data as { position?: PositionAnswer | null } | null)?.position ?? null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [session.user.id]);

  // ── Resident welcome card (2026-10-08): until the user's evaluation
  // exists, the hero is the same three-step story the /welcome screen told
  // — where you are, what each step costs, what you get. It suppresses the
  // other setup-nudge cards (one next-action per screen) and retires the
  // moment an evaluation exists. Buyers get their purchase acknowledged in
  // the headline; the CTA tracks their actual next step.
  // Engine-only (founder, 2026-11-11): an account that holds the Engine and
  // not Programming paid for conditioning, and the Engine never reads the
  // lifts profile — so the profile/evaluation story is the wrong hero for
  // them. They get an Engine hero instead (set up → train); the profile and
  // evaluation stay one tile away. Programming / All Access keep this card:
  // the evaluation is required for a program.
  const showWelcomeCard = !hasEvaluation && !engineOnly;

  // ── After the evaluation, on a free account (2026-12-27). The welcome
  // card retires the moment an evaluation exists and nothing took its place:
  // Home did not mention the evaluation again. This card says what it found,
  // in its own first lines, and gives the two next steps. The offer opens on
  // the profile, under the evaluation — never straight to checkout.
  const showEvaluationCard = hasEvaluation && !hasProgramming && !hasEngine && evaluationCard != null;

  // ── Context card: the single most relevant next action. ──
  const primary = ((): { kicker?: string; title: string; body: string; cta: string; to: string; also?: { label: string; to: string } } | null => {
    if (showWelcomeCard) return null; // the welcome card is the hero
    if (hasProgramming && !hasProgram) {
      // The most expensive stall in the funnel: paid, evaluated, never
      // generated. Product named in the kicker, outcome named on the button,
      // the real section and steps in between (founder, 2026-10-11 — the old
      // "fun part / tell the coach" copy sold a chat that isn't there).
      // Step 3 already filled in: only Generate is left, so say that and not
      // "tell us about your schedule, goals, and equipment" (2026-12-11).
      if (step3Done) return { kicker: 'AI Programming', title: READY_TO_GENERATE.title, body: READY_TO_GENERATE.body, cta: READY_TO_GENERATE.cta, to: '/profile' };
      return { kicker: 'AI Programming', title: "Let's build it", body: "Click below and tell us about your schedule, goals, and equipment — then hit Generate.", cta: 'Build my program', to: '/profile' };
    }
    if (hasProgram) {
      // One tap to the workout (2026-12-11): the card used to open the list
      // of programs, five taps from the day.
      if (nextUp?.next) {
        return {
          kicker: 'AI Programming', title: `Next up: ${nextUp.next.name}`,
          body: nextUp.next.summary ?? 'Your next training day is written and ready.',
          cta: 'Open the workout', to: nextUp.opens_day_page ? `/day/${nextUp.next.day_id}` : `/programs/${nextUp.program_id}`,
          also: { label: 'See the whole program', to: `/programs/${nextUp.program_id}` },
        };
      }
      // Nothing is next: the card's words are the server's (it does not say
      // every day is logged when earlier days were left untrained).
      if (nextUp?.up_to_date) {
        return { kicker: 'AI Programming', title: nextUp.up_to_date.title, body: nextUp.up_to_date.body, cta: 'Open my program', to: `/programs/${nextUp.program_id}` };
      }
      return { title: "Today's training", body: 'Pick up your program — view your calendar, start a session, and log your results.', cta: 'Open My Programs', to: '/programs' };
    }
    if (hasEngine && !hasEngineProgram) {
      // Paid for the Engine, never set it up — the Engine's own intake is the
      // next action, not the lifts profile.
      return { kicker: 'Year of the Engine', title: 'Set up your Engine', body: 'Pick your days, set a goal, and start with a time trial. Month one is your assessment — then the Engine sequences for you.', cta: 'Set up my Engine', to: '/engine' };
    }
    if (hasEngine) {
      return { title: 'Your Engine training', body: 'Jump into your Engine dashboard and log a session.', cta: 'Open Engine', to: '/engine' };
    }
    // Free / no program journey: when setup is incomplete, the "Make your AI
    // Coach personal" card below is the hero — don't stack a generic Coach card
    // on top of it. Once fully set up, show the plain Coach invite.
    if (!hasProfile || !hasCompetitionLink) return null;
    // One next action per screen: the evaluation card is it.
    if (showEvaluationCard) return null;
    return { title: 'Ask the AI Coach', body: 'Get coaching answers from the full knowledge base — 3 free questions to start.', cta: 'Try the Coach', to: '/chat' };
  })();

  // ── Tiles. locked=true → dimmed + lock badge → routes to checkout for `plan`. ──
  // Every tile answers "what is this and why would I tap it" — including
  // the locked ones, which pitch the feature instead of just the padlock
  // (2026-10-08 onboarding pass: hand-holding at the resting-copy level).
  const tiles: Array<{ key: string; label: string; sub: string; to: string; icon: React.ReactNode; locked: boolean; plan: string; badge?: boolean; lockLabel?: string; lockTo?: string }> = [
    { key: 'coach', label: 'AI Coach', sub: 'Training, nutrition, recovery. Available anytime.', to: '/chat', icon: <MessageSquare size={20} />, locked: false, plan: '' },
    { key: 'training', label: 'AI Programming', sub: 'Personalized programming, built around you.', to: '/programs', icon: <Dumbbell size={20} />, locked: !hasProgramming, plan: hasEngine ? 'all_access' : 'programming' },
    { key: 'engine', label: 'Year of the Engine', sub: 'Exceptional conditioning.', to: '/engine', icon: <Flame size={20} />, locked: !hasEngine, plan: hasProgramming ? 'all_access' : 'engine' },
    // Nutrition is NOT sold standalone — it rides along with Engine or AI
    // Programming (founder, 2026-10-08). Locked state says so and sends the
    // user to the plans page instead of a nutrition checkout.
    { key: 'nutrition', label: 'Nutrition', sub: 'Track meals and macros.', to: '/nutrition', icon: <Apple size={20} />, locked: !hasNutrition, plan: '', lockLabel: 'Included with Year of the Engine or AI Programming →', lockTo: '/pricing' },
    // The library is free to read for every account (3 questions to taste),
    // so the tile is never locked — the paywall lives on the asking, not
    // the reading. First in-app door to /knowledge (2026-10-21).
    { key: 'research', label: 'Research Library', sub: 'The science of training, in plain language.', to: '/knowledge', icon: <BookOpen size={20} />, locked: false, plan: '' },
    // The free calculators (/calculators): open to every account, like the
    // library. The in-app door to them (2026-11-19).
    { key: 'calculators', label: 'Test Yourself', sub: 'Compare your lifts, engine, and gymnastics with athletes.', to: '/calculators', icon: <Gauge size={20} />, locked: false, plan: '' },
    { key: 'athletedata', label: 'Athlete Data', sub: 'Done the Open? Link it — free percentile breakdown.', to: '/athletedata', icon: <Trophy size={20} />, locked: false, plan: '' },
    // Pre-eval, the tile tells the truth about itself: a dot + "not
    // finished" (2026-10-08). The welcome card above says it loudly; the
    // dot covers the explorer who scrolled straight to the grid.
    {
      key: 'profile', label: 'Profile',
      // Engine-only accounts (founder, 2026-11-12): resting copy, no dot —
      // the Engine never reads the lifts profile, so there is nothing
      // "unfinished" to nag about.
      sub: hasEvaluation || engineOnly
        ? 'Your lifts, benchmarks, and goals.'
        : profileReviewed
          ? 'Ready — run your evaluation.'
          : 'Not finished — pick up where you left off.',
      to: '/profile', icon: <User size={20} />, locked: false, plan: '', badge: !hasEvaluation && !engineOnly,
    },
    { key: 'settings', label: 'Settings', sub: 'Billing, account & sign out.', to: '/settings', icon: <Settings size={20} />, locked: false, plan: '' },
    // Admin-only: the sidebar menu is awkward on mobile, so admins get a tile.
    ...(isAdmin ? [{ key: 'admin', label: 'Admin', sub: 'Users, reports & ops', to: '/admin', icon: <Shield size={20} />, locked: false, plan: '' }] : []),
  ];

  const onTile = (t: { locked: boolean; plan: string; to: string; lockTo?: string }) =>
    t.locked ? navigate(t.lockTo ?? `/checkout?plan=${t.plan}&interval=monthly`) : navigate(t.to);

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1>Home</h1>
        </header>

        <div className="page-body">
          <div style={{ maxWidth: 720, margin: '0 auto', padding: '24px 0', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {loading || entLoading ? (
              <div className="page-loading"><div className="loading-pulse" /></div>
            ) : (
              <>
                {primary && (
                  <button type="button" className="settings-card" style={{ textAlign: 'left', cursor: 'pointer', borderColor: 'var(--accent)' }} onClick={() => navigate(primary.to)}>
                    {primary.kicker && (
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 6 }}>
                        {primary.kicker}
                      </div>
                    )}
                    <h2 className="settings-card-title" style={{ marginBottom: 4, color: 'var(--text)' }}>{primary.title}</h2>
                    <div style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 14 }}>{primary.body}</div>
                    <span className="auth-btn" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', fontSize: 13 }}>
                      {primary.cta} <ChevronRight size={16} />
                    </span>
                  </button>
                )}
                {primary?.also && (
                  <button type="button" onClick={() => navigate(primary.also!.to)} style={{ background: 'none', border: 'none', padding: '2px 4px', margin: '-6px 0 4px', fontSize: 13, color: 'var(--text-dim)', textDecoration: 'underline', cursor: 'pointer', textAlign: 'left' }}>
                    {primary.also.label}
                  </button>
                )}

                {showEvaluationCard && evaluationCard && (
                  <div className="settings-card" style={{ textAlign: 'left', borderColor: 'var(--accent)' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: '#2ec486', marginBottom: 6 }}>
                      Your evaluation{evaluationCard.when ? ` · ${evaluationCard.when}` : ''}
                    </div>
                    <h2 className="settings-card-title" style={{ marginBottom: 8, color: 'var(--text)', lineHeight: 1.4 }}>
                      {evaluationCard.headline || 'Your evaluation is ready'}
                    </h2>
                    {evaluationCard.priority && (
                      <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5, marginBottom: 14 }}>
                        <strong style={{ color: 'var(--text)' }}>Top priority:</strong> {evaluationCard.priority}
                      </div>
                    )}
                    <button type="button" className="auth-btn" style={{ width: '100%', padding: '11px 0', fontSize: 14 }} onClick={() => navigate('/profile?offer=1')}>
                      Turn it into my program →
                    </button>
                    <button type="button" className="auth-btn" style={{ width: '100%', padding: '11px 0', fontSize: 14, marginTop: 8, background: 'var(--surface2)', border: '1px solid var(--border)', color: 'var(--text)' }} onClick={() => navigate('/profile?evaluation=1')}>
                      Read my evaluation
                    </button>
                  </div>
                )}

                {/* Resident welcome card — the "explain it all" banner,
                    permanently installed until the evaluation exists. Same
                    three-beat story as /welcome, so by the second sighting
                    it's the user's mental model. */}
                {showWelcomeCard && (
                  <div className="settings-card" style={{ textAlign: 'left', borderColor: 'var(--accent)' }}>
                    <h2 className="settings-card-title" style={{ marginBottom: 12, color: 'var(--text)' }}>
                      {hasProgramming ? "Your program is paid for — let's build it" : 'Welcome — here\'s how The Gains Lab works'}
                    </h2>
                    {([
                      ['Your profile', 'about 5 minutes. Your lifts, skills, and times — estimates are OK, and whatever you skip stays out of the analysis.', profileReviewed],
                      ['Your free AI evaluation', 'a candid read of your fitness: strengths, gaps, and an optimal training strategy. Yours to keep.', hasEvaluation],
                      [hasProgramming ? 'Train' : 'AI Coach',
                        hasProgramming
                          ? 'AI programming built around your numbers, goals, and schedule.'
                          : 'three questions free, no profile needed. Complete your profile and the answers are about you.',
                        false],
                    ] as Array<[string, string, boolean]>).map(([t, b, done], i) => (
                      <div key={i} style={{ display: 'flex', gap: 10, marginBottom: 8 }}>
                        <span aria-hidden style={{ flex: 'none', width: 20, height: 20, borderRadius: '50%', marginTop: 1, background: 'var(--surface2, #1d1d21)', border: '1px solid var(--border)', color: done ? '#2ec486' : 'var(--accent)', fontWeight: 800, fontSize: 11, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          {done ? '✓' : i + 1}
                        </span>
                        <span style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>{t}</strong> — {b}
                        </span>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="auth-btn"
                      style={{ width: '100%', marginTop: 10, padding: '11px 0', fontSize: 14 }}
                      onClick={() => navigate('/profile')}
                    >
                      {!basicsDone ? 'Start my profile →' : !profileReviewed ? 'Continue — Your Numbers →' : 'Run my evaluation →'}
                    </button>
                    <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-muted)', marginTop: 9 }}>
                      Done the Open?{' '}
                      <button type="button" onClick={(e) => { e.stopPropagation(); navigate('/athletedata'); }} style={{ background: 'none', border: 'none', color: 'var(--text-dim)', textDecoration: 'underline', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, padding: 0 }}>
                        Link your history
                      </button>{' '}
                      and step 2 gets sharper.
                    </div>
                  </div>
                )}

                {/* Post-eval link-history nudge (the welcome card covers this
                    pitch before the eval exists). */}
                {!showWelcomeCard && hasProfile && !hasCompetitionLink && (
                  <div className="settings-card" style={{ textAlign: 'left' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                      <MessageSquare size={18} style={{ color: 'var(--accent)' }} />
                      <strong style={{ color: 'var(--text)', fontSize: 14 }}>Done the Open? Link your history</strong>
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 12 }}>
                      Your work capacity, your power, every season in one grid — analysis you
                      won&apos;t find anywhere else. On AI Programming, your coach reads it too.
                    </div>
                    <button type="button" className="auth-btn" style={{ padding: '6px 14px', fontSize: 12, background: 'var(--surface2)', border: '1px solid var(--border)', color: 'var(--text)' }} onClick={() => navigate('/athletedata')}>Link my history →</button>
                    {/* The second door: never-competed users get their own
                        labeled entrance, landing directly in the workout
                        explorer (?browse=1), not at a link card that isn't
                        for them. */}
                    <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 10 }}>
                      Never competed?{' '}
                      <button
                        type="button"
                        onClick={() => navigate('/athletedata?browse=1')}
                        style={{ background: 'none', border: 'none', color: 'var(--accent)', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                      >
                        Browse the workouts and start your record →
                      </button>
                    </div>
                  </div>
                )}

                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--text-muted)', marginTop: 4 }}>Explore</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12 }}>
                  {[...tiles].sort((a, b) => Number(a.locked) - Number(b.locked)).map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      className="settings-card"
                      style={{ textAlign: 'left', cursor: 'pointer', padding: 16, position: 'relative', opacity: t.locked ? 0.6 : 1 }}
                      onClick={() => onTile(t)}
                    >
                      {t.locked && <Lock size={14} style={{ position: 'absolute', top: 12, right: 12, color: 'var(--text-muted)' }} />}
                      {t.badge && !t.locked && <span aria-hidden style={{ position: 'absolute', top: 12, right: 12, width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)' }} />}
                      <div style={{ color: t.locked ? 'var(--text-muted)' : 'var(--accent)', marginBottom: 8 }}>{t.icon}</div>
                      <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)' }}>{t.label}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{t.sub}</div>
                      {t.locked && <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600, marginTop: 4 }}>{t.lockLabel ?? 'Unlock →'}</div>}
                    </button>
                  ))}
                </div>

                {showAllAccess && (
                  <button
                    type="button"
                    className="settings-card"
                    style={{ textAlign: 'center', cursor: 'pointer', borderColor: 'var(--accent)' }}
                    onClick={() => navigate('/checkout?plan=all_access&interval=monthly')}
                  >
                    <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)', marginBottom: 4 }}>Get All Access</div>
                    <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>AI Coach, Programming, Engine and Nutrition — everything in one plan.</div>
                  </button>
                )}
              </>
            )}
            {/* The install offer lives here, as a card in the page, and
                nowhere else: it used to float over the bottom of every
                screen until dismissed (2026-12-11). */}
            {!loading && <InstallPrompt />}
          </div>
        </div>
      </div>
    </div>
  );
}

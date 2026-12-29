import { useState, useEffect, useRef } from 'react';
import { planOf, usePlanList } from '../hooks/useAccountStatus';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { useEntitlements } from '../hooks/useEntitlements';
import Nav from '../components/Nav';
import { CheckCircle } from 'lucide-react';

type PlanKey = 'coach' | 'nutrition' | 'coach_nutrition' | 'programming' | 'engine' | 'all_access' | 'ai_research';
type Interval = 'monthly' | 'quarterly';
type Stage = 'browse' | 'loading' | 'confirm' | 'success';

/** Features granted by each plan */
const PLAN_FEATURES: Record<PlanKey, string[]> = {
  coach: ['ai_chat'],
  nutrition: ['nutrition'],
  coach_nutrition: ['ai_chat', 'nutrition'],
  programming: ['programming', 'ai_chat', 'nutrition'],
  engine: ['engine', 'ai_chat', 'nutrition'],
  all_access: ['ai_chat', 'programming', 'engine', 'nutrition', 'research_chat'],
  ai_research: ['research_chat', 'ai_chat'],
};

const PLAN_NAMES: Record<PlanKey, string> = {
  coach: 'AI Coach',
  nutrition: 'AI Nutrition',
  coach_nutrition: 'AI Coach + AI Nutrition',
  programming: 'AI Programming',
  engine: 'Year of the Engine',
  all_access: 'All Access',
  ai_research: 'AI Research',
};

/** Where to send users after upgrading, based on the new features they gained */
const FEATURE_NEXT_STEPS: { feature: string; label: string; path: string; description: string }[] = [
  { feature: 'programming', label: 'Set Up AI Programming', path: '/programs', description: 'Build your athlete profile and generate your first personalized program' },
  { feature: 'engine', label: 'Set Up Your Engine', path: '/engine', description: 'Pick your days and tell the Engine your goal — month one is your assessment, then it sequences for you' },
  { feature: 'nutrition', label: 'Start Nutrition Tracking', path: '/nutrition', description: 'Log your first meal with food search, barcode scanning, or photo recognition' },
  { feature: 'ai_chat', label: 'Talk to Your AI Coach', path: '/chat', description: 'Ask your first coaching question — training, recovery, programming, anything' },
  { feature: 'research_chat', label: 'Talk to the Research', path: '/knowledge', description: 'Open the research library and ask your first question — answers cite their papers' },
];

// July '26 repositioning: the ladder is the three TRAINING plans (each with
// Coach + Nutrition included) and AI Research.
// The standalone Coach, standalone Nutrition and Coach+Nutrition are not
// market-facing products (owner, 2026-12-28): they stay in the system —
// existing subscribers keep them, PLAN_FEATURES still knows every key and a
// direct /checkout?plan= link still works — but the browse list does not
// offer them. The Coach's row below is kept only so its own subscriber sees
// their "Your plan" card (NOT_OFFERED hides it from everyone's list).
//
// Aug '26 reorder: Programming leads. The free evaluation is the funnel's
// front door, so checkout arrivals are programming-shaped leads — Programming
// anchors at $29.99, then All Access prices relationally against it (+$20
// adds Engine; separately the pair is $59.98 — save $120/year). Engine
// stays available below.
// PRICES ARE NOT HERE: each plan's price comes from the server's plan list.
const PLAN_COPY: { key: PlanKey; name: string; features: string[]; badge?: string; featured?: boolean; compact?: boolean }[] = [
  {
    key: 'programming',
    name: 'AI Programming',
    badge: 'Includes AI Coach & Nutrition',
    features: ['Personalized program generation', 'AI profile evaluation', 'Program analysis & modifications', 'Session-by-session coaching cues'],
  },
  {
    key: 'all_access',
    name: 'All Access',
    badge: 'Best value',
    featured: true,
    features: ['Everything in AI Programming', 'Plus Year of the Engine — save $120/year vs buying both', 'Plus AI Research — the research library, included', 'AI Coach & full Nutrition tracking', 'All future features included'],
  },
  {
    key: 'engine',
    name: 'Year of the Engine',
    badge: 'Includes AI Coach & Nutrition',
    features: ['20 distinct training frameworks', 'Machine-learning calibrated targets', 'Real-time pacing coach', 'An AI coach that knows your training data'],
  },
  {
    key: 'ai_research',
    name: 'AI Research',
    badge: 'For coaches',
    features: ['Talk to the Research — AI answers from the research library, with citations', 'AI Coach chat grounded in the training methodology', 'Every paper, translated into plain coaching language', 'Included with All Access'],
  },
  {
    key: 'coach',
    name: 'AI Coach',
    compact: true,
    features: ['The coach on its own, grounded in the methodology and your training history.'],
  },
];

/** Plans kept in the system that the browse list never offers. */
const NOT_OFFERED: PlanKey[] = ['coach', 'nutrition', 'coach_nutrition'];

interface PreviewData {
  current_plan: string;
  new_plan: string;
  interval: string;
  credit: string;
  new_charge: string;
  discount: string;
  total_due: string;
}

interface CheckoutPageProps { session: Session; }

export default function CheckoutPage({ session }: CheckoutPageProps) {
  // Prices are the server's plan list. Until it answers, no price is shown.
  const plans = usePlanList();
  const PLANS = PLAN_COPY.map((p) => {
    const listed = planOf(plans, p.key as 'programming' | 'engine' | 'all_access' | 'ai_research' | 'coach');
    return { ...p, monthly: listed?.monthly ?? '', quarterly: listed?.quarterly ?? '' };
  });
  const [loading, setLoading] = useState<PlanKey | null>(null);
  const [error, setError] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const [interval, setInterval] = useState<Interval>('monthly');
  const hasPlanParam = new URLSearchParams(window.location.search).has('plan');
  const [stage, setStage] = useState<Stage>(hasPlanParam ? 'loading' as Stage : 'browse');
  const [selectedPlan, setSelectedPlan] = useState<PlanKey | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [upgradedPlan, setUpgradedPlan] = useState<PlanKey | null>(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { hasFeature, isAdmin, loading: entLoading } = useEntitlements(session.user.id);
  const autoTriggered = useRef(false);

  const userFeatures = ['ai_chat', 'programming', 'engine', 'nutrition', 'research_chat'].filter(f => hasFeature(f));
  const hasSubscription = !entLoading && !isAdmin && userFeatures.length > 0;

  /** Check if a plan is a valid upgrade: keeps all current features AND adds at least one new one */
  const isUpgrade = (planKey: PlanKey): boolean => {
    const planFeats = PLAN_FEATURES[planKey];
    const keepsAll = userFeatures.every(f => planFeats.includes(f));
    const addsNew = planFeats.some(f => !hasFeature(f));
    return keepsAll && addsNew;
  };

  const alreadyHas = (planKey: PlanKey): boolean => {
    return PLAN_FEATURES[planKey].every(f => hasFeature(f));
  };

  /** New features the user would gain from this plan */
  const newFeatures = (planKey: PlanKey): string[] => {
    return PLAN_FEATURES[planKey].filter(f => !hasFeature(f));
  };

  const featureLabels: Record<string, string> = { ai_chat: 'AI Coach', nutrition: 'Nutrition', programming: 'AI Programming', engine: 'Engine', research_chat: 'AI Research' };

  // Auto-trigger plan selection from URL params (e.g. /checkout?plan=engine&interval=monthly)
  useEffect(() => {
    if (entLoading || autoTriggered.current) return;
    const planParam = searchParams.get('plan') as PlanKey | null;
    const intervalParam = searchParams.get('interval') as Interval | null;
    if (planParam && PLAN_NAMES[planParam]) {
      autoTriggered.current = true;
      // The interval goes to selectPlan DIRECTLY: setInterval only takes
      // effect on the next render, so the call below would still read
      // 'monthly' and open monthly checkout for a quarterly link.
      const linked: Interval = intervalParam === 'quarterly' ? 'quarterly' : 'monthly';
      if (linked === 'quarterly') setInterval('quarterly');
      selectPlan(planParam, linked);
    }
  }, [entLoading, searchParams]);

  // Stage 1: User clicks a plan → fetch preview for existing subscribers
  // `chosen` is the interval to bill at. A click reads the toggle; the
  // auto-trigger above passes the link's interval, which the toggle's state
  // does not hold yet.
  const selectPlan = async (p: PlanKey, chosen: Interval = interval) => {
    setError('');
    if (!hasSubscription) {
      // New subscriber: go straight to Stripe checkout
      setLoading(p);
      try {
        const { data, error } = await supabase.functions.invoke('create-checkout', {
          body: { plan: p, interval: chosen },
        });
        if (error) throw new Error(error.message || 'Failed to create checkout');
        if (data?.error) throw new Error(data.error || 'Failed to create checkout');
        if (data?.url) {
          // Strip ?plan from this history entry BEFORE leaving for Stripe, so the
          // browser BACK button from Stripe returns to a clean /checkout (the
          // plan browser, with an escape) instead of re-firing the auto-redirect
          // and bouncing the user straight back to Stripe (the old trap).
          window.history.replaceState(null, '', '/checkout');
          window.location.href = data.url;
          return;
        }
        throw new Error('No checkout URL returned');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Something went wrong');
        setStage('browse');
      } finally {
        setLoading(null);
      }
      return;
    }

    // Existing subscriber. A subscription holds ONE plan, so picking a plan
    // that lacks something they have would REPLACE it, not add to it. Any
    // route in (a link, a locked tile) is turned into the plan that keeps
    // everything: All Access. The server refuses the swap as well.
    const wouldLose = userFeatures.some(f => !PLAN_FEATURES[p].includes(f));
    if (wouldLose) {
      if (p !== 'all_access' && isUpgrade('all_access')) { await selectPlan('all_access', chosen); return; }
      setError(`${PLAN_NAMES[p]} would replace your current plan and remove part of what you have. All Access keeps everything.`);
      setStage('browse');
      return;
    }

    // Fetch proration preview
    setSelectedPlan(p);
    setPreviewLoading(true);
    setPreview(null);
    try {
      const { data, error } = await supabase.functions.invoke('preview-upgrade', {
        body: { plan: p, interval: chosen },
      });
      if (error) throw new Error(error.message || 'Failed to preview upgrade');
      if (data?.error) throw new Error(data.error || 'Failed to preview upgrade');
      setPreview(data);
      setStage('confirm');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
      setStage('browse');
    } finally {
      setPreviewLoading(false);
    }
  };

  // Stage 2: User confirms → execute the upgrade
  const confirmUpgrade = async () => {
    if (!selectedPlan) return;
    setError('');
    setUpgrading(true);
    try {
      const { data, error } = await supabase.functions.invoke('update-subscription', {
        body: { plan: selectedPlan, interval },
      });
      if (error) throw new Error(error.message || 'Failed to update subscription');
      if (data?.error) throw new Error(data.error || 'Failed to update subscription');
      setUpgradedPlan(selectedPlan);
      setStage('success');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setUpgrading(false);
    }
  };

  const offered = PLANS.filter(p => !NOT_OFFERED.includes(p.key));
  const visiblePlans = hasSubscription
    ? offered.filter(p => isUpgrade(p.key))
    : offered;

  // The subscriber's CURRENT plan (exact feature-set match — an All Access
  // user "alreadyHas" every plan, so subset checks can't identify theirs).
  // Used for the monthly→quarterly interval switch: same preview/confirm/
  // update-subscription flow as an upgrade, just to the same plan's quarterly
  // price. The server rejects a same-price no-op, so a user already on
  // quarterly gets a clear message instead of a zero-change proration.
  const currentPlanKey: PlanKey | null = hasSubscription
    ? ((Object.keys(PLAN_FEATURES) as PlanKey[]).find(k =>
      PLAN_FEATURES[k].length === userFeatures.length &&
      PLAN_FEATURES[k].every(f => userFeatures.includes(f))
    ) ?? null)
    : null;
  const currentPlan = currentPlanKey ? PLANS.find(p => p.key === currentPlanKey) ?? null : null;

  // Determine next steps based on newly gained features
  const nextSteps = upgradedPlan
    ? FEATURE_NEXT_STEPS.filter(s => newFeatures(upgradedPlan).includes(s.feature))
    : [];

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1>{stage === 'success' ? 'Upgrade Complete' : hasSubscription ? 'Upgrade Your Plan' : 'Upgrade'}</h1>
        </header>
        <div className="page-body">
          <div style={{ maxWidth: 520, margin: '0 auto', padding: '24px 0' }}>

            {/* ── LOADING (URL param auto-trigger) ── */}
            {stage === 'loading' && (
              <div style={{ textAlign: 'center', padding: '60px 0' }}>
                <div className="loading-pulse" />
                <p style={{ color: 'var(--text-dim)', fontSize: 13, margin: '20px 0 0' }}>Taking you to secure checkout…</p>
                <button
                  className="auth-btn"
                  onClick={() => navigate('/')}
                  style={{ marginTop: 20, background: 'var(--surface2)', color: 'var(--text)' }}
                >
                  Cancel
                </button>
              </div>
            )}

            {/* ── STAGE 3: SUCCESS ── */}
            {stage === 'success' && upgradedPlan && (
              <div style={{ textAlign: 'center' }}>
                <div style={{
                  width: 64, height: 64, borderRadius: '50%',
                  background: 'rgba(46, 196, 134, 0.15)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  margin: '0 auto 20px',
                }}>
                  <CheckCircle size={36} style={{ color: '#2ec486' }} />
                </div>
                <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 8 }}>
                  You're now on {PLAN_NAMES[upgradedPlan]}!
                </h2>
                <p style={{ color: 'var(--text-dim)', fontSize: 14, marginBottom: 32 }}>
                  Your upgrade is active and your billing has been updated.
                </p>

                {nextSteps.length > 0 && (
                  <>
                    <h3 style={{ fontSize: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 16 }}>
                      Get Started
                    </h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 24 }}>
                      {nextSteps.map(step => (
                        <button
                          key={step.feature}
                          className="auth-btn"
                          onClick={() => navigate(step.path)}
                          style={{ width: '100%', textAlign: 'left', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 4 }}
                        >
                          <span style={{ fontWeight: 700 }}>{step.label}</span>
                          <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.8 }}>{step.description}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}

                <button
                  className="auth-btn"
                  onClick={() => navigate('/')}
                  style={{ width: '100%', background: 'var(--surface2)', color: 'var(--text)' }}
                >
                  Back to Home
                </button>
              </div>
            )}

            {/* ── STAGE 2: CONFIRM UPGRADE ── */}
            {stage === 'confirm' && preview && selectedPlan && (
              <div style={{ textAlign: 'center' }}>
                <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 20 }}>Confirm Your Upgrade</h2>

                <div style={{
                  background: 'var(--surface)', border: '1px solid var(--border)',
                  borderRadius: 12, padding: 24, marginBottom: 24, textAlign: 'left',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                    <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>Current plan</span>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{preview.current_plan}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                    <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>New plan</span>
                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent)' }}>{preview.new_plan}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                    <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>Billing</span>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{preview.interval === 'quarterly' ? 'Quarterly' : 'Monthly'}</span>
                  </div>

                  <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '16px 0' }} />

                  {parseFloat(preview.credit) > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>Credit for unused time</span>
                      <span style={{ fontSize: 14, fontWeight: 600, color: '#2ec486' }}>-${preview.credit}</span>
                    </div>
                  )}
                  {parseFloat(preview.new_charge) > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>{preview.new_plan} ({preview.interval})</span>
                      <span style={{ fontSize: 14, fontWeight: 600 }}>${preview.new_charge}</span>
                    </div>
                  )}
                  {parseFloat(preview.discount) > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>Discount</span>
                      <span style={{ fontSize: 14, fontWeight: 600, color: '#2ec486' }}>-${preview.discount}</span>
                    </div>
                  )}

                  <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '16px 0' }} />

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 16, fontWeight: 700 }}>Due today</span>
                    <span style={{ fontSize: 20, fontWeight: 800, color: 'var(--accent)' }}>${preview.total_due}</span>
                  </div>
                </div>

                <button
                  className="auth-btn"
                  onClick={confirmUpgrade}
                  disabled={upgrading}
                  style={{ width: '100%', marginBottom: 12 }}
                >
                  {upgrading ? 'Upgrading...' : `Confirm Upgrade — $${preview.total_due}`}
                </button>

                <button
                  className="auth-btn"
                  onClick={() => navigate(-1)}
                  style={{ width: '100%', background: 'var(--surface2)', color: 'var(--text)' }}
                >
                  Go Back
                </button>

                {error && <div className="auth-error" style={{ display: 'block', marginTop: 16 }}>{error}</div>}
              </div>
            )}

            {/* ── STAGE 1: BROWSE PLANS ── */}
            {stage === 'browse' && (
              <div className="checkout-plans">
                {hasSubscription ? (
                  <>
                    <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Upgrade your subscription</h2>
                    <p style={{ color: 'var(--text-dim)', fontSize: 14, marginBottom: 4 }}>
                      You currently have: <strong style={{ color: 'var(--text)' }}>{userFeatures.map(f => featureLabels[f] || f).join(', ')}</strong>
                    </p>
                    <p style={{ color: 'var(--text-dim)', fontSize: 14, marginBottom: 20 }}>
                      Select a plan below. You'll see a detailed cost breakdown before confirming.
                    </p>
                  </>
                ) : (
                  <>
                    <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Choose your plan</h2>
                    <p style={{ color: 'var(--text-dim)', fontSize: 14, marginBottom: 20 }}>You'll complete payment on Stripe's secure page.</p>
                  </>
                )}

                {/* Monthly / Quarterly toggle */}
                <div style={{ display: 'flex', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', marginBottom: 24 }}>
                  <button
                    style={{ flex: 1, padding: '10px 0', border: 'none', fontFamily: "'Outfit', sans-serif", fontSize: 14, fontWeight: 600, cursor: 'pointer', background: interval === 'monthly' ? 'var(--accent)' : 'transparent', color: interval === 'monthly' ? 'white' : 'var(--text-dim)', transition: 'all .15s' }}
                    onClick={() => setInterval('monthly')}
                  >
                    Monthly
                  </button>
                  <button
                    style={{ flex: 1, padding: '10px 0', border: 'none', fontFamily: "'Outfit', sans-serif", fontSize: 14, fontWeight: 600, cursor: 'pointer', background: interval === 'quarterly' ? 'var(--accent)' : 'transparent', color: interval === 'quarterly' ? 'white' : 'var(--text-dim)', transition: 'all .15s' }}
                    onClick={() => setInterval('quarterly')}
                  >
                    Quarterly
                  </button>
                </div>

                {/* Current plan — interval switch. Quarterly is cheaper, so the
                    only switch offered is monthly→quarterly: with the toggle on
                    Quarterly the card arms; on Monthly it's informational. */}
                {currentPlan && (
                  <div
                    style={{
                      display: 'flex', alignItems: 'center', gap: 12,
                      background: 'var(--surface)', border: interval === 'quarterly' ? '1px solid var(--accent)' : '1px solid var(--border)',
                      borderRadius: 12, padding: '14px 16px', marginBottom: 12,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ fontSize: 15, fontWeight: 700 }}>{currentPlan.name}</span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-dim)', marginLeft: 8 }}>Your plan</span>
                      <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-dim)' }}>
                        {interval === 'quarterly'
                          ? `Switch to quarterly billing — ${currentPlan.quarterly} every 3 months. You'll see the exact prorated amount before confirming.`
                          : 'Tip: flip the toggle to Quarterly to save on this plan.'}
                      </p>
                    </div>
                    {interval === 'quarterly' && (
                      <button
                        type="button"
                        className="auth-btn"
                        disabled={!!loading || previewLoading}
                        style={{ width: 'auto', padding: '8px 16px', flexShrink: 0, marginTop: 0 }}
                        onClick={() => { if (!loading && !previewLoading && currentPlanKey) selectPlan(currentPlanKey); }}
                      >
                        {previewLoading && selectedPlan === currentPlanKey ? 'Loading...' : 'Switch to Quarterly'}
                      </button>
                    )}
                  </div>
                )}

                {visiblePlans.map(plan => {
                  const owned = alreadyHas(plan.key);
                  const isPreviewing = previewLoading && selectedPlan === plan.key;
                  if (plan.compact) {
                    // Demoted standalone (AI Coach): available, not promoted.
                    return (
                      <div
                        key={plan.key}
                        onClick={() => !loading && !previewLoading && !owned && selectPlan(plan.key)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 12,
                          background: 'var(--surface)', border: '1px solid var(--border)',
                          borderRadius: 12, padding: '14px 16px', marginTop: 4,
                          cursor: owned ? 'default' : 'pointer', opacity: owned ? 0.5 : 1,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ fontSize: 15, fontWeight: 700 }}>{plan.name}</span>
                          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent)', marginLeft: 8 }}>
                            {interval === 'monthly' ? `${plan.monthly}/mo` : `${plan.quarterly}/qtr`}
                          </span>
                          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-dim)' }}>{plan.features[0]}</p>
                        </div>
                        <button
                          type="button"
                          className="auth-btn"
                          disabled={!!loading || previewLoading || owned}
                          style={{ width: 'auto', padding: '8px 16px', flexShrink: 0, marginTop: 0 }}
                          onClick={(e) => { e.stopPropagation(); if (!loading && !previewLoading && !owned) selectPlan(plan.key); }}
                        >
                          {owned ? 'Current' : loading === plan.key ? '…' : 'Subscribe'}
                        </button>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={plan.key}
                      className={'checkout-plan-card' + (plan.featured ? ' featured' : '')}
                      onClick={() => !loading && !previewLoading && !owned && selectPlan(plan.key)}
                      style={owned ? { opacity: 0.5, cursor: 'default' } : undefined}
                    >
                      {plan.badge && <div className="checkout-plan-badge">{plan.badge}</div>}
                      {hasSubscription && !owned && (
                        <div className="checkout-plan-badge" style={{ background: 'var(--accent)', color: 'white' }}>Upgrade</div>
                      )}
                      <div>
                        <h3 style={{ fontSize: 18, fontWeight: 700 }}>{plan.name}</h3>
                        <div style={{ fontSize: 24, fontWeight: 800, color: owned ? 'var(--text-dim)' : 'var(--accent)' }}>
                          {interval === 'monthly' ? plan.monthly : plan.quarterly}
                          <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-dim)' }}>
                            {interval === 'monthly' ? '/mo' : '/qtr'}
                          </span>
                        </div>
                        <ul style={{ marginTop: 12, paddingLeft: 18, color: 'var(--text-dim)', fontSize: 14, lineHeight: 1.8 }}>
                          {plan.features.map((f, i) => <li key={i}>{f}</li>)}
                        </ul>
                      </div>
                      <button
                        type="button"
                        className="auth-btn"
                        disabled={!!loading || previewLoading || owned}
                        style={{ marginTop: 16 }}
                        onClick={(e) => { e.stopPropagation(); if (!loading && !previewLoading && !owned) selectPlan(plan.key); }}
                      >
                        {owned ? 'Current Plan'
                          : isPreviewing ? 'Loading...'
                          : loading === plan.key ? 'Redirecting...'
                          : hasSubscription ? 'Upgrade'
                          : 'Subscribe'}
                      </button>
                    </div>
                  );
                })}

                {hasSubscription && visiblePlans.length === 0 && !currentPlan && (
                  <div className="settings-card" style={{ borderColor: 'var(--accent)', background: 'var(--accent-glow)', textAlign: 'center' }}>
                    <p style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>You have All Access!</p>
                    <p style={{ fontSize: 14, color: 'var(--text-dim)', marginBottom: 16 }}>You already have access to every feature.</p>
                    <button className="auth-btn" onClick={() => navigate('/settings')}>Go to Settings</button>
                  </div>
                )}

                {error && <div className="auth-error" style={{ display: 'block', marginTop: 16 }}>{error}</div>}

                {/* Always an explicit way out — a new user who doesn't want to
                    subscribe must never be stranded on the checkout. */}
                {!hasSubscription && (
                  <button
                    type="button"
                    className="auth-btn"
                    onClick={() => navigate('/')}
                    style={{ width: '100%', marginTop: 12, background: 'transparent', color: 'var(--text-dim)', border: '1px solid var(--border)' }}
                  >
                    Maybe later
                  </button>
                )}
              </div>
            )}

          </div>
        </div>
      </div>
    </div>
  );
}

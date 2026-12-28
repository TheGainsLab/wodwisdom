import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { markWelcomeSeen } from '../lib/welcome';
import GainsLogo from '../components/GainsLogo';
import { PLANS } from '../lib/pricingPlans';
import { planOf, usePlansAndLimits } from '../hooks/useAccountStatus';
import { track } from '../lib/appEvents';

/**
 * /welcome — the once-per-account intake for an account that has bought
 * nothing (founder spec, 2026-11-11, replacing the four-step "Got it"
 * orientation of 2026-10-08; reordered 2026-12-27; plan in
 * docs/welcome_intake_plan.md).
 *
 * Nearly every new account arrives from the landing page's "Get Your Free
 * Evaluation" button. Until 2026-12-27 the screen met them with three priced
 * plans first and the evaluation fourth; it now leads with what they came
 * for, and offers training as the second choice:
 *
 *   YOUR FREE AI EVALUATION   → /profile   (the one filled button)
 *   OR GO STRAIGHT TO TRAINING
 *                   Year of the Engine (needs no evaluation) · AI Programming
 *                   · All Access → the payment page for THAT plan
 *
 * The AI Coach is not a door here: it comes with every plan, and its free
 * questions are answered about the member once the profile is done, so it is
 * said as a benefit of each choice. The Research Library is for another
 * audience and keeps its tile on Home.
 *
 * Names, prices and blurbs come from PricingPlans.PLANS — one source with
 * the pricing page. Tapping ANY choice is the acknowledgment
 * (profiles.welcome_seen_at + the per-session flag), and the WelcomeGate in
 * App.tsx never routes here again. Which choice is recorded (welcome_choice).
 *
 * A PAID account never sees this screen — the gate routes it by entitlement
 * (Programming / All Access → /profile, Engine → the Engine setup, Coach- or
 * Research-only → stays where it landed).
 */

const ROW_BASE: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left',
  borderRadius: 10, padding: '12px 14px', marginBottom: 8, color: 'var(--text)',
  fontFamily: 'inherit', cursor: 'pointer',
};

/** The plans in the order this screen offers them: the Engine first, because
 *  it is the one that needs no evaluation. */
const TRAINING_ORDER = ['engine', 'programming', 'all_access'] as const;

export default function WelcomePage({ session }: { session: Session }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  // Prices and the number of free questions are the server's.
  const { plans, limits } = usePlansAndLimits();
  const uid = session.user.id;

  const go = async (key: 'evaluation' | 'engine' | 'programming' | 'all_access', to: string) => {
    if (busy) return;
    setBusy(key);
    track('welcome_choice', { choice: key });
    await markWelcomeSeen(uid);
    navigate(to, { replace: true });
  };

  const training = TRAINING_ORDER
    .map((plan) => PLANS.find((p) => p.plan === plan))
    .filter((p): p is (typeof PLANS)[number] => !!p);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #0b0b0d)', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: 'min(480px, 100%)', padding: 'calc(36px + env(safe-area-inset-top, 0px)) 18px 40px', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 26 }}>
          <GainsLogo />
        </div>

        <div style={{ background: 'var(--surface)', border: '1px solid var(--accent)', borderRadius: 14, padding: '16px 16px 14px' }}>
          <div style={{ background: 'var(--accent-glow)', border: '1px solid var(--accent)', borderRadius: 10, padding: 14 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Your free AI evaluation</h2>
            <p style={{ margin: '2px 0 8px', fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.45 }}>
              Lifts, skills, times. A candid read of your fitness, yours to keep. About 5 minutes.
            </p>
            {limits && limits.coach_free > 0 && (
              <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.45 }}>
                Finish your profile and your <strong style={{ color: 'var(--text)' }}>{limits.coach_free} free AI Coach questions</strong> are answered about you.
              </p>
            )}
            <button
              type="button"
              className="auth-btn"
              disabled={busy !== null}
              onClick={() => go('evaluation', '/profile')}
              style={{ width: '100%', padding: '11px 0', fontSize: 14 }}
            >
              Start my free evaluation →
            </button>
          </div>

          <h2 style={{ margin: '20px 0 10px', fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Or go straight to training</h2>
          {training.map((p) => {
            const badge = p.plan === 'engine' ? 'No evaluation needed' : p.badge;
            return (
              <button
                key={p.plan}
                type="button"
                disabled={busy !== null}
                onClick={() => go(p.plan as 'engine' | 'programming' | 'all_access', `/checkout?plan=${p.plan}&interval=monthly`)}
                style={{
                  ...ROW_BASE,
                  background: 'var(--surface2, #18181c)',
                  border: '1px solid var(--border)',
                  opacity: busy && busy !== p.plan ? 0.7 : 1,
                }}
              >
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14.5, fontWeight: 700 }}>
                    {p.name}
                    {badge && (
                      <span style={{ display: 'inline-block', fontSize: 10, fontWeight: 800, letterSpacing: '.5px', textTransform: 'uppercase', color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 999, padding: '1px 7px', marginLeft: 6, verticalAlign: 'middle' }}>
                        {badge}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.45, marginTop: 2 }}>{p.blurb}</div>
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {planOf(plans, p.plan)?.monthly ?? ''}
                  <small style={{ display: 'block', fontWeight: 400, fontSize: 11, color: 'var(--text-muted)' }}>/month</small>
                </div>
              </button>
            );
          })}
          <div style={{ fontSize: 12.5, color: 'var(--text-dim)', margin: '4px 2px 0', lineHeight: 1.5 }}>
            {limits ? `Every plan includes AI Coach, up to ${limits.coach_daily} questions a day.` : 'Every plan includes AI Coach.'}
          </div>
        </div>
      </div>
    </div>
  );
}

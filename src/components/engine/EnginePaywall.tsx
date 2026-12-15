import { useEffect } from 'react';
import { planOf, usePlanList } from '../../hooks/useAccountStatus';
import { useNavigate } from 'react-router-dom';
import { track } from '../../lib/appEvents';
import { Zap, TrendingUp, Timer, BarChart3, Dumbbell, Clock } from 'lucide-react';

interface Props {
  hasFeature?: (feature: string) => boolean;
}

/** Plans that include engine, with what they offer */
const ENGINE_UPGRADE_OPTIONS = [
  {
    key: 'engine',
    name: 'Year of the Engine',
    includes: ['AI Coach', 'Nutrition', 'Year of the Engine'],
  },
  {
    key: 'all_access',
    name: 'All Access',
    includes: ['AI Coach', 'Nutrition', 'Year of the Engine', 'AI Programming'],
    featured: true,
  },
];

const PLAN_FEATURES: Record<string, string[]> = {
  engine: ['engine', 'ai_chat', 'nutrition'],
  all_access: ['ai_chat', 'programming', 'engine', 'nutrition'],
};

const FEATURES = [
  { icon: TrendingUp, text: 'Workouts calibrated to your fitness level' },
  { icon: Timer, text: 'Workout history, breakdown, and pacing every session' },
  { icon: BarChart3, text: 'Detailed analytics to track every aspect of your Engine' },
  { icon: Dumbbell, text: '20+ workout frameworks to develop all aspects of your capacity' },
  { icon: Clock, text: 'Get access to 8 different programs' },
];

export default function EnginePaywall({ hasFeature }: Props) {
  // Prices are the server's plan list. Until it answers, no price is shown.
  const plans = usePlanList();
  // Stage D: which locked doors get knocked on.
  useEffect(() => { track('paywall_hit', { feature: 'engine' }); }, []);
  const navigate = useNavigate();

  const has = (f: string) => hasFeature ? hasFeature(f) : false;
  const hasAnySub = has('ai_chat') || has('programming') || has('nutrition');

  const currentFeatures = ['ai_chat', 'programming', 'engine', 'nutrition'].filter(f => has(f));
  const upgradeOptions = hasAnySub
    ? ENGINE_UPGRADE_OPTIONS.filter(opt => {
        const planFeats = PLAN_FEATURES[opt.key];
        return currentFeatures.every(f => planFeats.includes(f)) && planFeats.some(f => !has(f));
      })
    : ENGINE_UPGRADE_OPTIONS;

  const describeOption = (opt: typeof ENGINE_UPGRADE_OPTIONS[0], idx: number, all: typeof ENGINE_UPGRADE_OPTIONS) => {
    if (!hasAnySub) {
      if (idx === 0) return opt.includes.join(' + ');
      const prev = new Set(all[idx - 1].includes);
      const added = opt.includes.filter(l => !prev.has(l));
      if (added.length === 0) return opt.includes.join(' + ');
      return 'Everything above + ' + added.join(' + ');
    }
    const kept: string[] = [];
    const gained: string[] = [];
    const featureMap: Record<string, string> = {
      'AI Coach': 'ai_chat', 'Nutrition': 'nutrition',
      'Year of the Engine': 'engine', 'AI Programming': 'programming',
    };
    for (const label of opt.includes) {
      const feat = featureMap[label];
      if (feat && has(feat)) kept.push(label);
      else gained.push(label);
    }
    const parts: string[] = [];
    if (kept.length > 0) parts.push('Keep ' + kept.join(', '));
    if (gained.length > 0) parts.push('Add ' + gained.join(', '));
    return parts.join(' · ');
  };

  return (
    <div className="engine-page" style={{ padding: '24px 0' }}>
      <div className="engine-card" style={{ maxWidth: 480, width: '100%', textAlign: 'center', margin: '0 auto' }}>
        <div className="engine-section" style={{ alignItems: 'center' }}>
          {/* Hero */}
          <div style={{
            width: 56, height: 56, borderRadius: 14,
            background: 'var(--accent-glow)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: 'var(--accent)',
          }}>
            <Zap size={28} />
          </div>

          <h2 className="engine-header">Year of the Engine</h2>
          <p className="engine-subheader" style={{ maxWidth: 360 }}>
            The world's most comprehensive conditioning program. 8 programs, 20+ workout
            frameworks, personalized pacing, and built-in analytics.
          </p>

          {/* Upgrade options */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
            {upgradeOptions.map((opt, idx) => (
              <button
                key={opt.key}
                className="engine-btn engine-btn-primary"
                onClick={() => navigate(`/checkout?plan=${opt.key}&interval=monthly`)}
                style={{
                  width: '100%', flexDirection: 'column',
                  padding: '16px 20px', gap: 4,
                  border: opt.featured ? '2px solid var(--accent)' : undefined,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Zap size={16} /> {opt.name}{planOf(plans, opt.key as 'engine' | 'all_access') ? ` — ${planOf(plans, opt.key as 'engine' | 'all_access')!.monthly}/mo` : ''}
                </span>
                <span style={{ fontSize: 11, fontWeight: 400, opacity: 0.85 }}>
                  {describeOption(opt, idx, upgradeOptions)}
                </span>
              </button>
            ))}
          </div>

          <hr className="engine-divider" style={{ width: '100%' }} />

          {/* Features */}
          <div style={{ width: '100%', textAlign: 'left' }}>
            <h3 style={{ fontSize: 13, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 14, textAlign: 'center' }}>
              Every Engine Program Includes
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {FEATURES.map(({ icon: Icon, text }) => (
                <div key={text} style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 14, color: 'var(--text-dim)' }}>
                  <div style={{
                    width: 32, height: 32, borderRadius: 8, background: 'var(--surface2)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  }}>
                    <Icon size={16} style={{ color: 'var(--accent)' }} />
                  </div>
                  {text}
                </div>
              ))}
            </div>
          </div>

          <button
            onClick={() => navigate(-1 as any)}
            style={{ background: 'none', border: 'none', color: 'var(--text-dim)', fontSize: 14, cursor: 'pointer', marginTop: 8, fontFamily: 'inherit' }}
          >
            Go Back
          </button>
        </div>
      </div>
    </div>
  );
}

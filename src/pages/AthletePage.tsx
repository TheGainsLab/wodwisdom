import { accountSetting } from '../lib/accountSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { planOf, usePlanList } from '../hooks/useAccountStatus';
import { track } from '../lib/appEvents';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase, FunctionsHttpError } from '../lib/supabase';
import { fetchProfilePage, profilePageFrom, stepsFrom, type ProfilePage, type ProfileSteps, type StepStatus } from '../lib/profileSteps';
import { clampLift, maxLift, filterTimeChars, isValidTimeStr, tidyTimeStr, TIME_MESSAGE } from '../utils/profileValidation';
import { useEntitlements } from '../hooks/useEntitlements';
import Nav from '../components/Nav';
import { formatMarkdown } from '../lib/formatMarkdown';
import { ATHLETEDATA_PUBLIC_TIER } from '../lib/featureFlags';
import { loadReviewList, reviewSpan, type ReviewList } from '../lib/monthReview';
import {
  checkDaysPerWeek, draftFieldsToRestore, GOAL_BOX_MAX_CHARS,
  generateOutcomeMessage,
  fieldSitsUnderPill,
  afterLostContact, STATUS_CHECK_FAILURES_BEFORE_LOOKUP,
  type DraftFields, type StoredDraft,
} from '../lib/profileFormRules';
import { NO_SAVE_EFFECT, type SaveEffectNotes } from '../lib/profileSaveEffect';

/** The session length the slider starts on. It is a real value from the start, not a blank shown as 60
 *  (owner, 2026-12-19, D108): what the member sees is what is sent and saved. */
const DEFAULT_SESSION_LENGTH_MINUTES = 60;
/** How long after the last edit the numbers of an unfinished Step 2 are saved. */
const AUTOSAVE_DELAY_MS = 1200;
/** This device has shown this evaluation to the member. */
const evalSeenKey = (id: string) => `eval-seen:${id}`;
const evalWasSeen = (id: string): boolean => { try { return localStorage.getItem(evalSeenKey(id)) === '1'; } catch { return true; } };
const markEvalSeen = (id: string) => { try { localStorage.setItem(evalSeenKey(id), '1'); } catch { /* storage unavailable */ } };

/** A stored session length as the form holds it; none stored yet is the slider's start. */
const sessionLengthText = (stored: number | null | undefined): string => String(stored ?? DEFAULT_SESSION_LENGTH_MINUTES);

// ============================================================
// Defensive shape normalizers for LLM-emitted v2 output.
//
// TypeScript types are compile-time only. At runtime the LLM response
// (or a partial-transport blip) can hand us a non-array where the
// schema promised one. These helpers coerce to safe shapes so the
// render layer's `.map` / `.length` can't crash the page.
// ============================================================

type AnyRec = Record<string, unknown>;
const isRec = (v: unknown): v is AnyRec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const safeArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const safeStr = (v: unknown): string => (typeof v === 'string' ? v : '');
const safeStrArr = (v: unknown): string[] =>
  safeArr(v).filter((x): x is string => typeof x === 'string');

interface SafeEvaluation {
  headline_takeaway: string;
  strengths: string[];
  weaknesses_and_priorities: string[];
  detailed_analysis: string;
  recommendations: string[];
}

function normalizeEvaluation(raw: unknown): SafeEvaluation {
  const r = isRec(raw) ? raw : {};
  return {
    headline_takeaway: safeStr(r.headline_takeaway),
    strengths: safeStrArr(r.strengths),
    weaknesses_and_priorities: safeStrArr(r.weaknesses_and_priorities),
    detailed_analysis: safeStr(r.detailed_analysis),
    recommendations: safeStrArr(r.recommendations),
  };
}

const EVAL_SECTION_LABEL: React.CSSProperties = {
  fontWeight: 700,
  fontSize: 12,
  textTransform: 'uppercase',
  letterSpacing: '.5px',
  marginBottom: 6,
};

/** Accent kickers for the upgrade CTA's three beats (Program / Coach / Gains). */
const CTA_KICKER: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '1px',
  color: 'var(--accent)',
  marginBottom: 3,
};

/** Tier 3's three cards (Schedule / Equipment / Coach) share the eval CTA's
 *  treatment — white outline + accent kicker — so the profile speaks the same
 *  visual language as the CTA that sent the user here. */
const T3_CARD: React.CSSProperties = {
  padding: 16,
  border: '1px solid rgba(255,255,255,0.35)',
};

/** Char counter for the Tier 3 text boxes: invisible until the box has focus
 *  or content, so an untouched form shows zero bookkeeping. */
function t3CounterStyle(len: number, show: boolean, max = 500): React.CSSProperties {
  return {
    fontSize: 11,
    color: len >= max - 20 ? '#e5484d' : 'var(--text-muted)',
    textAlign: 'right',
    visibility: show ? 'visible' : 'hidden',
    fontVariantNumeric: 'tabular-nums',
  };
}

/** Shared structured-evaluation renderer (admin v2 panel + user eval history):
 *  green strengths (bulleted), red weaknesses (numbered), synthesizing prose,
 *  numbered recommendations. */
function StructuredEvalView({ e, onUpgrade, hasEngine = false }: { e: SafeEvaluation; onUpgrade?: (plan: 'programming' | 'all_access' | 'engine') => void; hasEngine?: boolean }) {
  // Stage D: does the eval have a shelf life (re-reads)?
  useEffect(() => { track('eval_viewed'); }, []);
  const offerRef = useRef<HTMLDivElement | null>(null);
  return (
    <div style={{ fontSize: 13, lineHeight: 1.5 }}>
      {e.headline_takeaway && (
        <div style={{ fontWeight: 700, marginBottom: 12 }}>{e.headline_takeaway}</div>
      )}
      {/* The offer sits after the last recommendation (2026-12-27): a member
          who does not read to the end never saw it. One line under the
          headline jumps to it; it does not go to checkout itself. */}
      {onUpgrade && (
        <button
          type="button"
          onClick={() => offerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          style={{
            display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 10,
            background: 'var(--surface2)', border: '1px solid rgba(255,255,255,0.35)', borderRadius: 10,
            padding: '12px 14px', marginBottom: 14, color: 'var(--text)', fontFamily: 'inherit',
            fontSize: 13.5, fontWeight: 700, textAlign: 'left', cursor: 'pointer', minHeight: 44,
          }}
        >
          <span>Turn this evaluation into your program</span>
          <span style={{ color: 'var(--accent)', whiteSpace: 'nowrap' }}>See how ↓</span>
        </button>
      )}
      {e.strengths.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ ...EVAL_SECTION_LABEL, color: '#2ec486' }}>Strengths</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {e.strengths.map((s, i) => <li key={i} style={{ marginBottom: 4 }}>{s}</li>)}
          </ul>
        </div>
      )}
      {e.weaknesses_and_priorities.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ ...EVAL_SECTION_LABEL, color: '#e5484d' }}>Weaknesses &amp; Priorities</div>
          <ol style={{ margin: 0, paddingLeft: 18 }}>
            {e.weaknesses_and_priorities.map((w, i) => <li key={i} style={{ marginBottom: 4 }}>{w}</li>)}
          </ol>
        </div>
      )}
      {e.detailed_analysis && (
        <div style={{ marginBottom: 12, whiteSpace: 'pre-wrap' }}>{e.detailed_analysis}</div>
      )}
      {e.recommendations.length > 0 && (
        <div>
          <div style={{ ...EVAL_SECTION_LABEL, color: 'var(--accent)' }}>Recommendations</div>
          <ol style={{ margin: 0, paddingLeft: 18 }}>
            {e.recommendations.map((r, i) => <li key={i} style={{ marginBottom: 4 }}>{r}</li>)}
          </ol>
        </div>
      )}
      <div ref={offerRef} data-eval-offer>
        <EvalUpgradeCta onUpgrade={onUpgrade} hasEngine={hasEngine} />
      </div>
    </div>
  );
}

/** The post-eval purchase card — the app talking, not the coach. Every
 *  claim is a shipped feature: goal-fused personalized cycles, the
 *  day-scoped coach, and the logging loop that sharpens the next cycle.
 *  Rendered only when onUpgrade is provided (non-admin, no programming
 *  entitlement); shared by the structured eval view and the legacy
 *  markdown render, so pre-structured evaluations end with the same
 *  ask instead of trailing off. */
function EvalUpgradeCta({ onUpgrade, hasEngine = false }: { onUpgrade?: (plan: 'programming' | 'all_access' | 'engine') => void; hasEngine?: boolean }) {
  // Prices are the server's plan list. Until it answers, no price is shown.
  const plans = usePlanList();
  // Does the offer come into view (2026-12-27)? Once per time it is shown.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const offered = !!onUpgrade;
  useEffect(() => {
    const el = cardRef.current;
    if (!offered || !el || typeof IntersectionObserver === 'undefined') return;
    let seen = false;
    const io = new IntersectionObserver((entries) => {
      if (seen || !entries.some((x) => x.isIntersecting)) return;
      seen = true;
      track('offer_seen', { from: 'evaluation' });
      io.disconnect();
    }, { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, [offered]);
  if (!onUpgrade) return null;
  return (
        <div ref={cardRef} style={{ marginTop: 16, padding: '20px 22px', background: 'var(--surface2)', border: '1px solid rgba(255,255,255,0.35)', borderRadius: 10 }}>
          <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)', marginBottom: 12 }}>
            Turn This Evaluation Into Your Program
          </div>
          {/* One sentence per promise (founder, 2026-10-08: "needs a little
              polish" — the eval above already did the persuading). */}
          <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.65, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <strong style={{ color: 'var(--text)', fontWeight: 700 }}>A program built for you, not a template.</strong>{' '}
              Every training session is aimed at what&rsquo;s holding you back.
            </div>
            <div>
              <strong style={{ color: 'var(--text)', fontWeight: 700 }}>A coach beside you, every session.</strong>{' '}
              Not a chatbot — trained on our methodology, with your evaluation, goals, and history in view.
            </div>
            <div>
              <strong style={{ color: 'var(--text)', fontWeight: 700 }}>Training that adapts as you improve.</strong>{' '}
              Log your results and the program updates.
            </div>
          </div>
          <button
            type="button"
            className="auth-btn"
            style={{ padding: '14px 20px', fontSize: 14, width: '100%', fontWeight: 700, marginTop: 16 }}
            onClick={() => onUpgrade('programming')}
          >
            Get AI Programming &rarr;
          </button>
          {/* Engine / All Access addendum — hidden for existing Engine
              subscribers, for whom "Want Engine too?" makes no sense. The
              sentence doesn't repeat the button's name — the button carries it. */}
          {!hasEngine && (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)', textAlign: 'center' }}>
              <div style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 10 }}>
                Want Engine too? <strong style={{ color: 'var(--text)' }}>Best value</strong> — save 15%{planOf(plans, 'all_access') ? `, ${planOf(plans, 'all_access')!.monthly}/month for both` : ''}.
              </div>
              <button
                type="button"
                onClick={() => onUpgrade('all_access')}
                style={{ background: 'none', border: '1px solid var(--accent)', color: 'var(--accent)', borderRadius: 8, padding: '10px 18px', fontFamily: 'inherit', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
              >
                Get All Access &rarr;
              </button>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 10 }}>
                Just conditioning?{' '}
                <button
                  type="button"
                  onClick={() => onUpgrade('engine')}
                  style={{ background: 'none', border: 'none', color: 'var(--accent)', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                >
                  Get Engine &rarr;
                </button>
              </div>
            </div>
          )}
        </div>
  );
}

const LIFT_GROUPS = [
  {
    title: 'Squats',
    lifts: [
      { key: 'back_squat', label: 'Back Squat' },
      { key: 'front_squat', label: 'Front Squat' },
      { key: 'overhead_squat', label: 'Overhead Squat' },
    ],
  },
  {
    title: 'Hip Hinge',
    lifts: [{ key: 'deadlift', label: 'Deadlift' }],
  },
  {
    title: 'Olympic',
    lifts: [
      { key: 'clean', label: 'Clean (only)' },
      { key: 'power_clean', label: 'Power Clean' },
      { key: 'clean_and_jerk', label: 'Clean & Jerk' },
      { key: 'jerk', label: 'Jerk (only)' },
      { key: 'snatch', label: 'Snatch' },
      { key: 'power_snatch', label: 'Power Snatch' },
      { key: 'push_jerk', label: 'Push Jerk' },
    ],
  },
  {
    title: 'Pressing',
    lifts: [
      { key: 'press', label: 'Strict Press' },
      { key: 'push_press', label: 'Push Press' },
      { key: 'bench_press', label: 'Bench Press' },
    ],
  },
];

const SKILL_GROUPS = [
  {
    title: 'Muscle-Ups',
    skills: [
      { key: 'muscle_ups', label: 'Muscle-Ups (rings)' },
      { key: 'bar_muscle_ups', label: 'Bar Muscle-Ups' },
      { key: 'strict_ring_muscle_ups', label: 'Strict Ring Muscle-Ups' },
    ],
  },
  {
    title: 'Bar Skills',
    skills: [
      { key: 'toes_to_bar', label: 'Toes-to-Bar' },
      { key: 'strict_pull_ups', label: 'Strict Pull-Ups' },
      { key: 'kipping_pull_ups', label: 'Kipping Pull-Ups' },
      { key: 'butterfly_pull_ups', label: 'Butterfly Pull-Ups' },
      { key: 'chest_to_bar_pull_ups', label: 'Chest to Bar Pull-Ups' },
    ],
  },
  {
    title: 'Rope Climbs',
    skills: [
      { key: 'rope_climbs', label: 'Rope Climbs' },
      { key: 'legless_rope_climbs', label: 'Legless Rope Climbs' },
    ],
  },
  {
    title: 'HSPU',
    skills: [
      { key: 'wall_facing_hspu', label: 'Wall-Facing HSPU' },
      { key: 'hspu', label: 'HSPU' },
      { key: 'strict_hspu', label: 'Strict HSPU' },
      { key: 'deficit_hspu', label: 'Deficit HSPU' },
    ],
  },
  {
    title: 'Rings',
    skills: [
      { key: 'ring_dips', label: 'Ring Dips' },
      { key: 'l_sit', label: 'L-Sit' },
    ],
  },
  {
    title: 'Other',
    skills: [
      { key: 'handstand_walk', label: 'Handstand Walk' },
      { key: 'double_unders', label: 'Double-Unders' },
      { key: 'pistols', label: 'Pistols' },
      { key: 'ghd_sit_ups', label: 'GHD Sit-Ups' },
    ],
  },
];

const EQUIPMENT_GROUPS = [
  {
    title: 'Cardio',
    items: [
      { key: 'rower', label: 'Rower' },
      { key: 'assault_bike', label: 'Air Bike (Echo / Assault / other)' },
      { key: 'ski_erg', label: 'Ski Erg' },
      { key: 'treadmill', label: 'Treadmill' },
      { key: 'jump_rope', label: 'Jump Rope' },
    ],
  },
  {
    title: 'Barbell & Weights',
    items: [
      { key: 'barbell', label: 'Barbell & Plates' },
      { key: 'dumbbells', label: 'Dumbbells' },
      { key: 'kettlebells', label: 'Kettlebells' },
      { key: 'bench', label: 'Bench' },
    ],
  },
  {
    title: 'Gymnastics',
    items: [
      { key: 'pull_up_bar', label: 'Pull-Up Bar' },
      { key: 'rings', label: 'Rings' },
      { key: 'rope', label: 'Climbing Rope' },
      { key: 'ghd', label: 'GHD' },
      { key: 'parallettes', label: 'Parallettes' },
      { key: 'pegboard', label: 'Pegboard' },
    ],
  },
  {
    title: 'Other',
    items: [
      { key: 'box', label: 'Plyo Box' },
      { key: 'wall_ball', label: 'Wall Ball' },
      { key: 'sled', label: 'Sled/Prowler' },
      { key: 'blocks', label: 'Lifting Blocks' },
      { key: 'bands', label: 'Resistance Bands' },
    ],
  },
];

/** The Tier 3 equipment review persists the FULL key map, never a partial one:
 *  downstream hydration treats missing keys in a non-empty record as false
 *  ("owns nothing but what's listed"), so a one-key record would be a lie.
 *  Unset keys default to checked, matching what the checklist renders. */
function materializeEquipment(current: Record<string, boolean>): Record<string, boolean> {
  const full: Record<string, boolean> = {};
  for (const group of EQUIPMENT_GROUPS) {
    for (const item of group.items) full[item.key] = current[item.key] ?? true;
  }
  return full;
}

// Rating legend (founder copy, 2026-08-23): capacity-in-workouts framing works
// for every skill, and "pick lower" resolves the I-don't-know-which paralysis
// with the training-correct rule.
const SKILL_LEVEL_LEGEND: Array<[string, string]> = [
  ['None', "can't do it yet."],
  ['Beginner', 'small sets only, not consistent.'],
  ['Intermediate', 'can do it comfortably in workouts.'],
  ['Advanced', 'big unbroken sets even under fatigue.'],
];

/** "age, height and bodyweight". */
function listWords(words: string[]): string {
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0] ?? '';
}

const CONDITIONING_GROUPS = [
  {
    title: 'Running',
    benchmarks: [
      { key: '1_mile_run', label: '1 Mile Run', placeholder: 'e.g. 6:45', isTime: true },
      { key: '5k_run', label: '5k Run', placeholder: 'e.g. 22:30', isTime: true },
    ],
  },
  {
    title: 'Rowing',
    benchmarks: [
      { key: '1k_row', label: '1k Row', placeholder: 'e.g. 3:45', isTime: true },
      { key: '2k_row', label: '2k Row', placeholder: 'e.g. 7:30', isTime: true },
      { key: '5k_row', label: '5k Row', placeholder: 'e.g. 20:00', isTime: true },
    ],
  },
  {
    title: 'Bike',
    benchmarks: [
      { key: '1min_bike_cals', label: '1 Min Cals', placeholder: '0', isTime: false },
      { key: '10min_bike_cals', label: '10 Min Cals', placeholder: '0', isTime: false },
    ],
  },
];

const SKILL_LEVELS = ['none', 'beginner', 'intermediate', 'advanced'] as const;
type SkillLevel = typeof SKILL_LEVELS[number];

// Open-ended signup prompts (free-text / voice). Stored as the member typed
// them, by the server, with the profile (2026-12-17; an AI used to rewrite
// them into notes). Kept
// distinct from Tier-3's structured goal/injuries fields to avoid duplication.
//
// Trimmed Aug '26 (founder ruling): the essay prompts (loved_disliked,
// strong_weak, history, past_programs) overwhelmed the intake and their answers
// competed with hard data in the writer prompt. Only the catch-all remains.
// Stored answers under the retired keys are KEPT — they load into intakeAnswers
// and ride along on every save — we just stop asking new users.
const INTAKE_QUESTIONS: { key: string; label: string; helper: string }[] = [
  { key: 'anything_else', label: 'Anything else we should know?', helper: "Movements you love or can't stand? Training background? What would you tell your coach at the gym? Tell us here." },
];

const LEVEL_LABELS: Record<SkillLevel, string> = {
  none: 'None',
  beginner: 'Beginner',
  intermediate: 'Inter',
  advanced: 'Advanced',
};

interface ProfileSnapshot {
  lifts?: Record<string, number>;
  skills?: Record<string, string>;
  conditioning?: Record<string, string | number>;
  bodyweight?: number | null;
  units?: string;
  age?: number | null;
  height?: number | null;
  gender?: string;
}

interface Evaluation {
  id: string;
  profile_snapshot: ProfileSnapshot;
  analysis: string | null;
  /** v2 evals carry the structured 5-section object; v1 rows are null. When
   *  present we render the structured UX instead of the flat markdown. */
  structured_evaluation?: Record<string, unknown> | null;
  created_at: string;
}

interface TrainingEvaluation {
  id: string;
  profile_snapshot: ProfileSnapshot;
  training_snapshot: string | null;
  analysis: string | null;
  created_at: string;
}

interface NutritionEvaluation {
  id: string;
  nutrition_snapshot: Record<string, unknown> | null;
  analysis: string | null;
  created_at: string;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Extract a human-readable message from a supabase-js v2 functions error.
 * v2 wraps non-2xx responses in a FunctionsHttpError whose `.message` is
 * just "Edge Function returned a non-2xx status code" — the actual body
 * (where our friendly `message` / `error` fields live) is on `.context`
 * as a Response that we have to read ourselves. Returns null if the body
 * yields no usable text; callers can then fall back to a generic.
 */
async function extractFunctionError(err: unknown): Promise<string | null> {
  if (!err) return null;
  const ctx = (err as { context?: Response }).context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const body = await ctx.json();
      if (body && typeof body === 'object') {
        const m = (body as { message?: unknown }).message;
        if (typeof m === 'string' && m.trim()) return m;
        const e = (body as { error?: unknown }).error;
        if (typeof e === 'string' && e.trim()) return e;
      }
    } catch {
      // body wasn't JSON, was empty, or was already consumed
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return null;
}

function CollapsibleSection({
  title,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onToggle,
  sectionRef,
  children,
}: {
  title: string;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onToggle?: (next: boolean) => void;
  sectionRef?: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}) {
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const isControlled = controlledExpanded !== undefined;
  const expanded = isControlled ? controlledExpanded : internalExpanded;
  const toggle = () => {
    const next = !expanded;
    if (!isControlled) setInternalExpanded(next);
    onToggle?.(next);
  };
  return (
    <div className="settings-card" ref={sectionRef}>
      <button
        type="button"
        onClick={toggle}
        style={{
          width: '100%',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: 0,
          margin: 0,
          background: 'none',
          border: 'none',
          color: 'inherit',
          cursor: 'pointer',
          fontFamily: 'inherit',
          textAlign: 'left',
        }}
      >
        <h2 className="settings-card-title" style={{ marginBottom: 0 }}>{title}</h2>
        <span style={{ fontSize: 14, color: 'var(--text-dim)' }}>{expanded ? '▲' : '▼'}</span>
      </button>
      {expanded && <div style={{ marginTop: 16 }}>{children}</div>}
    </div>
  );
}

function TierCard({
  tierNumber,
  title,
  unlocks,
  status,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onToggle,
  cardRef,
  locked = false,
  lockMessage,
  lockSummary,
  lockPitch,
  onUpgrade,
  highlight = false,
  held,
  children,
}: {
  tierNumber: 1 | 2 | 3;
  title: string;
  /** Contents preview under the title — WHAT the section asks for, not why
   *  it matters (the why is told twice upstream: /welcome + the orientation
   *  card). Previews answer "what will I be asked here?" — the question a
   *  user actually has at a section header. */
  unlocks: string;
  status: StepStatus;
  defaultExpanded?: boolean;
  /** Controlled expansion (same contract as CollapsibleSection): pass both
   *  expanded + onToggle to let a parent open the card programmatically. */
  expanded?: boolean;
  onToggle?: (next: boolean) => void;
  cardRef?: React.Ref<HTMLDivElement>;
  /** When true, the card is visually muted and the children are replaced with a locked message + upgrade CTA. */
  locked?: boolean;
  /** Replaces the "Unlocks: ..." line when locked. E.g., "Requires AI Programming subscription". */
  lockMessage?: string;
  /** What the collapsed card of a locked step says under its title: what the
   *  step gives, not what it asks for (2026-12-27). The lock message still
   *  shows once the card is opened. */
  lockSummary?: string;
  /** Optional sales pitch rendered above the lock message in the locked body —
   *  describes what the tier does, never invites actions locked users can't take. */
  lockPitch?: React.ReactNode;
  /** Click handler for the upgrade CTA shown when locked. */
  onUpgrade?: () => void;
  /** "You are here" — accent border on the current (incomplete, unlocked)
   *  step. Sections arrive collapsed; this marks where to dig in. */
  highlight?: boolean;
  /** Held = entitled but not yet in order (founder, 2026-11-13: step 3
   *  waits for the evaluation). Muted like `locked`, cannot be opened, and
   *  the message replaces the preview line — but no pitch and no upgrade
   *  button: the user already pays, they just have a step to run first. */
  held?: string;
  children: React.ReactNode;
}) {
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded && !locked && !held);
  const isControlled = controlledExpanded !== undefined;
  const expanded = (isControlled ? controlledExpanded : internalExpanded) && !held;
  const setExpanded = (updater: (prev: boolean) => boolean) => {
    if (held) return;
    const next = updater(expanded);
    if (!isControlled) setInternalExpanded(next);
    onToggle?.(next);
  };
  const accent = locked || held
    ? 'var(--text-muted)'
    : status.complete
      ? '#2ec486'
      : 'var(--accent)';
  return (
    <div
      className="settings-card"
      ref={cardRef}
      style={{
        borderColor: locked || held ? 'var(--border)' : status.complete ? '#2ec486' : highlight ? 'var(--accent)' : undefined,
        opacity: locked || held ? 0.75 : 1,
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded(e => !e)}
        style={{
          width: '100%',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: 0,
          margin: 0,
          background: 'none',
          border: 'none',
          color: 'inherit',
          cursor: held ? 'default' : 'pointer',
          fontFamily: 'inherit',
          textAlign: 'left',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <span style={{
              fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px',
              color: accent,
            }}>
              Step {tierNumber}
            </span>
            {locked ? (
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
              </span>
            ) : status.complete ? (
              <span style={{ fontSize: 12, color: '#2ec486', fontWeight: 700 }}>Complete ✓</span>
            ) : null}
          </div>
          <h2 className="settings-card-title" style={{ marginBottom: 2 }}>{title}</h2>
          <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
            {held ? held : locked && (lockSummary || lockMessage) ? (lockSummary || lockMessage) : unlocks}
          </div>
        </div>
        {!held && (
          <span style={{ fontSize: 14, color: 'var(--text-dim)', flexShrink: 0, marginLeft: 12 }}>{expanded ? '▲' : '▼'}</span>
        )}
      </button>
      {expanded && (
        <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {locked ? (
            <div style={{ padding: 12, background: 'var(--surface2)', borderRadius: 8, border: '1px solid var(--border)' }}>
              {lockPitch}
              <div style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 10 }}>
                {lockMessage || 'This tier requires a subscription.'}
              </div>
              {onUpgrade && (
                <button
                  type="button"
                  className="auth-btn"
                  onClick={onUpgrade}
                  style={{ padding: '8px 16px', fontSize: 13 }}
                >
                  Upgrade →
                </button>
              )}
            </div>
          ) : (
            children
          )}
        </div>
      )}
    </div>
  );
}

/** Shown to nothing: stands in while the server's answer is not in yet. */
const NO_STEPS_YET: ProfileSteps = {
  tier1: { complete: false, missing: [] }, tier2: { complete: false, missing: [] }, tier3: { complete: false, missing: [] },
  highestCompleteTier: 0, nextTier: null, canRunEval: false, canRunPrograms: false,
};

export default function AthletePage({ session }: { session: Session }) {
  const [navOpen, setNavOpen] = useState(false);
  const [age, setAge] = useState<string>('');
  const [height, setHeight] = useState<string>('');
  const [bodyweight, setBodyweight] = useState<string>('');
  const [units, setUnits] = useState<'lbs' | 'kg'>('lbs');
  const [gender, setGender] = useState<'male' | 'female' | ''>('');
  const [lifts, setLifts] = useState<Record<string, number>>({});

  // Starts EMPTY, not seeded with defaults: the record only becomes non-empty
  // once the athlete actually reviews equipment (checkbox touch or Save
  // Equipment). An empty record is the "review required" signal — it keeps T3
  // incomplete, so programs can't generate against equipment nobody confirmed.
  const [equipment, setEquipment] = useState<Record<string, boolean>>({});
  // True once a non-empty equipment record has been persisted (loaded from the
  // DB, or saved this session). Drives the amber "review required" → green
  // "reviewed" header on the equipment card.
  const [equipmentReviewed, setEquipmentReviewed] = useState(false);
  const [skills, setSkills] = useState<Record<string, SkillLevel>>({});
  const [conditioning, setConditioning] = useState<Record<string, string | number>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [isDirty, setIsDirty] = useState(true);
  // Which steps are done, as the server last said (at load, and after each save).
  const [steps, setSteps] = useState<ProfileSteps | null>(null);
  // Everything else about the member this page shows that is worked out:
  // credits, whether an evaluation can be run, which evaluations count, the
  // Step 3 hold, the Generate gate and their notes. The server's answer (at
  // load, after each save, and after an evaluation ends); the page works
  // none of it out. pageRef holds the newest answer for code that runs
  // straight after a save, before the page has redrawn.
  const [page, setPageState] = useState<ProfilePage | null>(null);
  const pageRef = useRef<ProfilePage | null>(null);
  const setPage = (p: ProfilePage) => { pageRef.current = p; setPageState(p); };
  const [isNewUser, setIsNewUser] = useState(false);
  // Eval result is no longer read (v3 generation reads the eval from the DB; it
  // used to feed v1's evaluation_id). Setter kept for the eval-complete flow.
  const [, setAnalysisResult] = useState<{ kind: 'profile'; text: string; evaluationId?: string | null } | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState<'profile' | null>(null);
  // Last call before the evaluation (2026-12-11, founder): the first Run press
  // opens a card that counts the blank lifts and conditioning times and offers
  // to go back and add them; "No — run it" runs on what is there. It replaces
  // the "Some numbers are still blank" dialog at Save My Numbers, so the
  // member is asked once, at the moment the free evaluation is spent.
  const [evalLastCallOpen, setEvalLastCallOpen] = useState(false);
  // Tier 2 card + conditioning section expansion is controlled so the
  // checkpoint's "Add benchmarks" button can open them and scroll there.
  const [t2Expanded, setT2Expanded] = useState(false);
  // T3 is controlled so the priorities card's "add it to your goals" link can
  // open the section and land the athlete in the goal box.
  const [t3Expanded, setT3Expanded] = useState(false);
  // One-time Tier-3 intro stamp. Seeded truthy so the intro can never flash
  // for users who already saw it — the real value hydrates with the profile.
  const [t3IntroSeenAt, setT3IntroSeenAt] = useState<string | null>('pending');
  const [condSectionOpen, setCondSectionOpen] = useState(false);
  const [liftSectionOpen, setLiftSectionOpen] = useState(false);
  const [generateLoading, setGenerateLoading] = useState(false);
  // What happened to the last first-build attempt, in member words, shown
  // beside the Generate button (never the raw server error).
  const [generateNotice, setGenerateNotice] = useState('');
  const [hasGeneratedProgram, setHasGeneratedProgram] = useState(false);
  // "This cycle's plan" — the coach-state priorities, rendered next to the
  // evaluation (founder, 2026-10-13: the program page is for examining the
  // program; the reflective reading lives here with the eval).
  // What the planner told the member the newest month is built around.
  const [monthSummary, setMonthSummary] = useState<{ month: number; text: string } | null>(null);
  const [cyclePlanOpen, setCyclePlanOpen] = useState(false);
  // Returner pause: set by the stripe webhook on a re-subscribe; the athlete
  // reviews their numbers and taps Build (which clears it server-side).
  // TDEE override is no longer edited here (the TDEE card was removed from the
  // profile — to be reintegrated under Nutrition later). Kept so the saved value
  // round-trips through load/save and isn't lost.
  const [tdeeOverride, setTdeeOverride] = useState<string>('');
  // Tier 3 — training context
  const [daysPerWeek, setDaysPerWeek] = useState<string>('');
  const daysCheck = checkDaysPerWeek(daysPerWeek);
  const [sessionLengthMinutes, setSessionLengthMinutes] = useState<string>(String(DEFAULT_SESSION_LENGTH_MINUTES));
  const [injuriesConstraints, setInjuriesConstraints] = useState<string>('');
  const [goal, setGoal] = useState<string>('');
  // Tier 3 card chrome: equipment collapse + which text box has focus (drives
  // the show-on-focus char counters).
  const [schedExpanded, setSchedExpanded] = useState(false);
  const [equipExpanded, setEquipExpanded] = useState(false);
  const [coachExpanded, setCoachExpanded] = useState(false);
  // Step 1 is controlled so a complete save can close it and open Step 2.
  const [t1Expanded, setT1Expanded] = useState(false);
  // A save that worked but left something the step still needs (2026-12-11):
  // the line under the button that was tapped. Partial saves are allowed on
  // purpose, so this informs and never refuses.
  const [saveNote, setSaveNote] = useState<{ at: 'basics' | 'sched' | 'goal'; text: string } | null>(null);
  const [t3FocusedBox, setT3FocusedBox] = useState<string | null>(null);
  // Qualitative coaching intake (free-text / voice) — its own save (LLM extract).
  const [intakeAnswers, setIntakeAnswers] = useState<Record<string, string>>({});
  // Step 3 saved-state mirrors: the collapsed card summaries flip green only
  // when the typed values match these — green means SAVED, not touched (the
  // premature-✓ fix, 2026-10-13).
  const [savedSched, setSavedSched] = useState<{ days: string; len: string }>({ days: '', len: '' });
  const [savedGoal, setSavedGoal] = useState('');
  // Persisted intake snapshot (JSON) — intake saves via saveIntake, not
  // saveProfile, so the draft logic needs its own clean/dirty reference.
  const loadedIntakeRef = useRef<string>('{}');
  // The stored profile values the form was loaded from (or last saved as).
  // Each draft records them, so a later load can tell "the member typed over
  // this value" from "this value changed underneath an old draft" (2026-11-23).
  const serverBaseRef = useRef<DraftFields>({ days: '', len: '', goal: '', injuries: '', equipment: {} });
  // After a save by a member whose program is running: what the save changes
  // and when, shown under the card it belongs to (src/lib/profileSaveEffect).
  const [saveEffect, setSaveEffect] = useState<SaveEffectNotes>(NO_SAVE_EFFECT);
  const [intakeSaving, setIntakeSaving] = useState(false);
  const [intakeError, setIntakeError] = useState('');
  // The save Step 2 makes by itself (see quietSave): lost its connection last
  // time, and a nudge to run again after an edit made while one was on its way.
  const [autosaveOffline, setAutosaveOffline] = useState(false);
  const [autosaveKick, setAutosaveKick] = useState<object>({});

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { hasFeature, isAdmin } = useEntitlements(session.user.id);

  // Evaluation history
  const [evaluations, setEvaluations] = useState<Evaluation[]>([]);
  // The evaluations that count now (for a returner, only those run since the
  // archive): the server says which.
  const countedIds = page?.evaluation.counted_ids ?? [];
  const currentEvaluations = evaluations.filter((e) => countedIds.includes(e.id));
  // Someone whose programs were archived at some point, as the server says.
  const isReturner = page?.is_returner === true;
  const [trainingEvaluations, setTrainingEvaluations] = useState<TrainingEvaluation[]>([]);
  const [nutritionEvaluations, setNutritionEvaluations] = useState<NutritionEvaluation[]>([]);
  const [expandedEvalId, setExpandedEvalId] = useState<string | null>(null);
  const [evalHistoryOpen, setEvalHistoryOpen] = useState(false);
  // The month in review (2026-12-08): the finished months that have one,
  // counted in code from the member's own logs. See lib/monthReview.ts.
  const [reviewList, setReviewList] = useState<ReviewList>({ program: [], engine: [] });
  useEffect(() => {
    let live = true;
    loadReviewList().then((list) => { if (live) setReviewList(list); }, () => {});
    return () => { live = false; };
  }, [session.user.id]);
  const evalHistoryRef = useRef<HTMLDivElement | null>(null);
  const evalCardRef = useRef<HTMLDivElement | null>(null);
  /** Open one evaluation in the history and bring the page to it, or to the
   *  offer under it. The evaluation used to stay closed near the bottom of
   *  the page when it finished, behind a "View Evaluation" button
   *  (2026-12-27). */
  const openEvaluation = (id: string, to: 'top' | 'offer' = 'top') => {
    markEvalSeen(id);
    setExpandedEvalId(id);
    setEvalHistoryOpen(true);
    const land = (triesLeft: number) => {
      const offer = to === 'offer' ? evalHistoryRef.current?.querySelector('[data-eval-offer]') : null;
      const target = offer ?? (to === 'offer' && triesLeft > 0 ? null : evalHistoryRef.current);
      if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (triesLeft > 0) requestAnimationFrame(() => land(triesLeft - 1));
    };
    requestAnimationFrame(() => land(10));
  };
  const tier2Ref = useRef<HTMLDivElement | null>(null);
  const goalBoxRef = useRef<HTMLDivElement | null>(null);

  // Tier 4 — competition-history linkage. The /profile card only needs to know
  // whether it's linked (and the athlete's name); the full experience lives at
  // /competition-history.
  const [competitionAthleteId, setCompetitionAthleteId] = useState<string | null>(null);
  const [competitionAthleteLabel, setCompetitionAthleteLabel] = useState<string | null>(null);
  // Last call before generation (founder, 2026-10-10: "a boarding call, not
  // a boarding pass review"). The first Generate press shows a one-time
  // prompt — anything else to tell us? — with two exits: Add (jumps to the
  // goal box) or I'm-ready (dismisses). Replaces the coach-state priorities
  // preview: showing the coach's read invited re-inspection after every
  // goal edit, a mirror we can't refresh without an AI call per save. The
  // athlete's input lives in their own words, never in approving ours.
  const [lastCallOpen, setLastCallOpen] = useState(false);
  const [lastCallDone, setLastCallDone] = useState(false);

  const fetchEvaluations = async () => {
    const [profileRes, trainingRes, nutritionRes] = await Promise.all([
      // Only surface complete evaluations. Pending/failed rows (created by
      // the async-job kickoff in profile-analysis) have analysis=null and
      // must not appear as "ready" in the status card.
      supabase
        .from('profile_evaluations')
        .select('id, profile_snapshot, analysis, structured_evaluation, created_at, month_number, visible')
        .eq('user_id', session.user.id)
        .eq('visible', true)
        .eq('status', 'complete')
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('training_evaluations')
        .select('id, profile_snapshot, training_snapshot, analysis, created_at, month_number')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('nutrition_evaluations')
        .select('id, nutrition_snapshot, analysis, created_at, month_number')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    if (profileRes.data) {
      setEvaluations(profileRes.data);
    }
    if (trainingRes.data) {
      setTrainingEvaluations(trainingRes.data);
    }
    if (nutritionRes.data) {
      setNutritionEvaluations(nutritionRes.data);
    }
  };

  // Polls a generation job to completion and lands the athlete on the program.
  // Shared by the click path and the load-time reattach below: owns the
  // error/loading lifecycle so both entry points behave identically.
  // The page lost contact with a build: look up what really happened and act
  // on it. The member is told something only when the build failed.
  const resolveLostBuild = async (jobId: string, rewatches: number): Promise<void> => {
    let hasProgram = false;
    let programId: string | null = null;
    let jobStatus: string | null = null;
    let jobIsFresh = false;
    try {
      const [progRes, jobRes] = await Promise.all([
        supabase.from('programs').select('id').eq('user_id', session.user.id)
          .eq('source', 'generated').is('archived_at', null)
          .order('created_at', { ascending: false }).limit(1),
        supabase.from('program_jobs').select('status, updated_at').eq('id', jobId).maybeSingle(),
      ]);
      programId = progRes.data?.[0]?.id ?? null;
      hasProgram = !!programId;
      jobStatus = (jobRes.data?.status as string | undefined) ?? null;
      const updated = jobRes.data?.updated_at ? Date.parse(jobRes.data.updated_at as string) : NaN;
      // Same 30-minute "still running" window the server uses.
      jobIsFresh = Number.isFinite(updated) && Date.now() - updated < 30 * 60 * 1000;
    } catch (err) {
      console.error('[AthletePage] could not look up the build:', err);
    }
    const action = afterLostContact({ hasProgram, jobStatus, jobIsFresh, rewatches });
    if (action === 'go_to_program' && programId) {
      setHasGeneratedProgram(true);
      navigate(`/programs/${programId}`);
      return;
    }
    if (action === 'keep_watching') {
      await pollGenerationJob(jobId, rewatches + 1);
      return;
    }
    if (action === 'show_failed') setGenerateNotice(generateOutcomeMessage({ kind: 'failed' }));
    setGenerateLoading(false);
  };

  // Polls a generation job to completion and lands the athlete on the program.
  // Shared by the click path and the load-time reattach below: owns the
  // error/loading lifecycle so both entry points behave identically.
  const pollGenerationJob = async (jobId: string, rewatches = 0): Promise<void> => {
    // Backoff: 3s, 4s, 5s, ... capped at 8s. Budget must exceed the real
    // end-to-end job time: a 4-day athlete runs ~13 min wall-clock, a heavy
    // 6-day athlete longer. 150 attempts × ~8s ≈ 20 min, comfortably clear.
    let delay = 3000;
    const maxDelay = 8000;
    const maxAttempts = 150; // ~20 min worth of polling
    let failedChecks = 0;
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay + 1000, maxDelay);
      let status: { status?: string; program_id?: string; error?: string } | null = null;
      let checkFailed = false;
      try {
        const res = await supabase.functions.invoke('program-job-status', { body: { job_id: jobId } });
        status = res.data;
        checkFailed = !!res.error || (!!status?.error && status?.status !== 'failed');
      } catch {
        checkFailed = true;
      }
      // One dropped request must not end the watch (2026-11-24): keep
      // checking, and only after several in a row look the build up directly.
      if (checkFailed) {
        failedChecks++;
        if (failedChecks >= STATUS_CHECK_FAILURES_BEFORE_LOOKUP) break;
        continue;
      }
      failedChecks = 0;

      if (status?.status === 'complete' && status.program_id) {
        navigate(`/programs/${status.program_id}`);
        return;
      }
      if (status?.status === 'complete') break; // no id returned: look it up
      if (status?.status === 'failed') {
        // The raw error is for the console; the server has emailed the team.
        console.error('[AthletePage] generation failed:', status.error);
        setGenerateNotice(generateOutcomeMessage({ kind: 'failed' }));
        setGenerateLoading(false);
        return;
      }
      // Still pending/processing.
    }
    await resolveLostBuild(jobId, rewatches);
  };

  // A field tapped in the bottom strip of the screen is where the floating
  // "Save work in progress" pill sits (it appears on the first keystroke, so
  // this cannot wait for the pill): bring the field up to mid-screen.
  const liftFieldClearOfPill = (e: React.FocusEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (!el.matches?.('input, textarea, select')) return;
    if (fieldSitsUnderPill(el.getBoundingClientRect().bottom, window.innerHeight)) {
      el.scrollIntoView({ block: 'center' });
    }
  };

  const loadProfile = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    Promise.all([
      supabase
        .from('athlete_profiles')
        .select('lifts, skills, conditioning, equipment, bodyweight, units, age, height, gender, tdee_override, days_per_week, session_length_minutes, injuries_constraints, goal, competition_athlete_id, competition_athlete_label, coaching_intake_raw, athletic_reviewed_at, t3_intro_seen_at')
        .eq('user_id', session.user.id)
        .maybeSingle(),
      supabase
        .from('profile_evaluations')
        .select('id, profile_snapshot, analysis, structured_evaluation, created_at, month_number, visible')
        .eq('user_id', session.user.id)
        .eq('visible', true)
        .eq('status', 'complete')
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('training_evaluations')
        .select('id, profile_snapshot, training_snapshot, analysis, created_at, month_number')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('programs')
        .select('id')
        .eq('user_id', session.user.id)
        .eq('source', 'generated')
        .is('archived_at', null) // an archived program is not "their program"
        .limit(1),
      // Generation already in flight? (30-min heartbeat window matches the
      // server-side concurrency guard — a crashed job goes quiet and stops
      // holding the button.)
      supabase
        .from('program_jobs')
        .select('id')
        .eq('user_id', session.user.id)
        .eq('status', 'processing')
        .gte('updated_at', new Date(Date.now() - 30 * 60 * 1000).toISOString())
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      // Which steps are done: the server's answer (stage 5b). The page does
      // not work it out, so without it the page is not shown (retry instead).
      fetchProfilePage(),
    ]).then(([profileRes, evalRes, trainingEvalRes, programsRes, jobRes, answer]) => {
      if (!answer) throw new Error('profile steps could not be read');
      setSteps(answer.steps);
      setPage(answer.page);
      setHasGeneratedProgram(!!(programsRes.data && programsRes.data.length > 0));
      // Reattach to an in-flight generation (mid-run refresh / return visit):
      // the button loads already in its Generating state and the page lands on
      // the program when the job completes — a second click can't happen.
      if (!(programsRes.data && programsRes.data.length > 0) && jobRes.data?.id) {
        setGenerateLoading(true);
        void pollGenerationJob(jobRes.data.id);
      }
      if (!profileRes.data) {
        setIsNewUser(true);
        setT3IntroSeenAt(null);
        // Equipment stays collapsed — its amber "review required" header badge
        // carries the signal; the user opens sections at their own pace.
      }
      if (profileRes.data) {
        const d = profileRes.data;
        setLifts(d.lifts || {});
        setT3IntroSeenAt((d as { t3_intro_seen_at?: string | null }).t3_intro_seen_at ?? null);
        if (d.equipment && Object.keys(d.equipment).length > 0) {
          // Non-empty record = the athlete (or a pre-review save) already
          // confirmed their equipment — grandfathered straight to green.
          setEquipment(d.equipment);
          setEquipmentReviewed(true);
        }
        // Review pending: stays collapsed too — the amber header badge is the
        // prompt. Nothing expands except by the user's tap.
        setSkills(d.skills || {});
        setConditioning(d.conditioning || {});
        setAge(d.age != null ? String(d.age) : '');
        setHeight(d.height != null ? String(d.height) : '');
        setBodyweight(d.bodyweight != null ? String(d.bodyweight) : '');
        // The unit as saved. With none saved the form keeps its starting
        // choice, which is saved when they save, like the session slider.
        if (answer.page.units) setUnits(answer.page.units);
        setGender((d.gender as 'male' | 'female') || '');
        setTdeeOverride(d.tdee_override != null ? String(d.tdee_override) : '');
        setDaysPerWeek(d.days_per_week != null ? String(d.days_per_week) : '');
        setSessionLengthMinutes(sessionLengthText(d.session_length_minutes));
        // "None" is the sentinel we save for "no constraints" (Tier-3 completion
        // + the generator both want a definite value). Show it as an EMPTY box so
        // the field reads "leave blank if none" consistently on reload.
        setInjuriesConstraints(d.injuries_constraints && d.injuries_constraints !== 'None' ? d.injuries_constraints : '');
        setGoal(d.goal || '');
        setSavedSched({
          days: d.days_per_week != null ? String(d.days_per_week) : '',
          len: sessionLengthText(d.session_length_minutes),
        });
        setSavedGoal(d.goal || '');
        {
          const raw = (d as { coaching_intake_raw?: Record<string, string> | null }).coaching_intake_raw;
          if (raw && typeof raw === 'object') setIntakeAnswers(raw);
          loadedIntakeRef.current = JSON.stringify(raw && typeof raw === 'object' ? raw : {});
        }
        // The stored values this page load is editing over. Written into
        // every draft as its `base` (see the draft effect and saveProfile).
        serverBaseRef.current = {
          days: d.days_per_week != null ? String(d.days_per_week) : '',
          len: sessionLengthText(d.session_length_minutes),
          goal: d.goal || '',
          injuries: d.injuries_constraints && d.injuries_constraints !== 'None' ? d.injuries_constraints : '',
          equipment: (d.equipment as Record<string, boolean> | null) ?? {},
        };
        // Draft restore: unsaved Step 3 edits survive in-app navigation (the
        // vanished-goal incident, 2026-10-13). Apply only fields that differ
        // from the server copy; marking dirty re-raises the floating pill so
        // the save that clears the draft gets prompted.
        // True when an unsaved draft was put back into the form. The page must
        // then STAY marked as changed: this load used to reset the mark a few
        // lines below, which hid the save prompt and let the draft be deleted
        // from storage, so the restored edits were lost on the next navigation.
        let draftRestored = false;
        try {
          const rawDraft = localStorage.getItem(`t3draft:${session.user.id}`);
          if (rawDraft) {
            const dr = JSON.parse(rawDraft) as StoredDraft & { intake?: Record<string, string> };
            // A stored value that changed after the draft was typed wins
            // (2026-11-23): a coach card applied in chat was being overwritten
            // by an older unsaved draft. draftFieldsToRestore drops any draft
            // field whose stored value is no longer the one it was typed over.
            const restore = draftFieldsToRestore(dr, serverBaseRef.current);
            let dirtied = false;
            if (restore.days !== undefined) { setDaysPerWeek(restore.days); dirtied = true; }
            if (restore.len !== undefined) { setSessionLengthMinutes(restore.len || String(DEFAULT_SESSION_LENGTH_MINUTES)); dirtied = true; }
            if (restore.goal !== undefined) { setGoal(restore.goal); dirtied = true; }
            if (restore.injuries !== undefined) { setInjuriesConstraints(restore.injuries); dirtied = true; }
            if (restore.equipment !== undefined) { setEquipment(restore.equipment); dirtied = true; }
            if (dr.intake && typeof dr.intake === 'object' && JSON.stringify(dr.intake) !== loadedIntakeRef.current) {
              setIntakeAnswers(dr.intake);
            }
            if (dirtied) { markDirty(true); draftRestored = true; }
          }
        } catch { /* storage unavailable or corrupt draft — drafts are best-effort */ }
        setCompetitionAthleteId((d as any).competition_athlete_id ?? null);
        setCompetitionAthleteLabel((d as any).competition_athlete_label ?? null);
        if (!draftRestored) setIsDirty(false);
      }
      if (evalRes.data) {
        setEvaluations(evalRes.data);
      }
      if (trainingEvalRes.data) {
        setTrainingEvaluations(trainingEvalRes.data);
      }
      setLoading(false);
    }).catch((e) => {
      // A failed load (e.g. a transient network "Failed to fetch") must NOT
      // silently blank the form — that reads as "my data got wiped." Surface a
      // retry instead; the data is safe server-side.
      console.error('[AthletePage] profile load failed:', e);
      setLoadError(true);
      setLoading(false);
    });
  }, [session.user.id]);

  useEffect(() => { loadProfile(); }, [loadProfile]);

  // Unsaved-changes guard (2026-10-08, the Wesley incident: toggled his
  // equipment, never tapped a save button, edits silently evaporated, then
  // emailed support believing he'd updated his profile). interactedRef
  // distinguishes "user actually touched the form this session" from the
  // always-dirty fresh-profile state, so the reminder never nags someone
  // who hasn't typed anything.
  const interactedRef = useRef(false);
  const startedRef = useRef(false);
  // Every edit, counted: a save that was sent before a later edit must not
  // mark the form as saved (see the quiet save in saveProfile).
  const lastEditRef = useRef<object>({});
  const [editTick, setEditTick] = useState<object>({});
  /** restored: an unsaved draft put back at load. The form is changed, so the
   *  save prompt shows, but nothing was typed on this visit: not a start. */
  const markDirty = (restored = false) => {
    // The first edit of a visit, not the page opening (the page view already
    // says that). step_done: how far the saved profile had got.
    if (!restored && !startedRef.current) {
      startedRef.current = true;
      track('profile_started', { step_done: steps?.highestCompleteTier ?? 0 });
    }
    interactedRef.current = true;
    // A new mark for each edit: a save knows whether anything was typed after it began.
    const mark = {};
    lastEditRef.current = mark;
    setEditTick(mark);
    setIsDirty(true);
  };


  // What the newest month of the current program is built around, in the
  // planner's own words to the member (month_plan.for_the_member). It
  // replaces the evaluation's ranked list that used to sit here: the program
  // is planned from the member's profile, not from that list (2026-12-01).
  // A month planned before the planner wrote this line shows nothing.
  useEffect(() => {
    if (!hasGeneratedProgram) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('program_month_skeletons')
        .select('month_number, skeleton, programs!inner(archived_at)')
        .is('programs.archived_at', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (cancelled) return;
      const row = data as { month_number?: number; skeleton?: { month_plan?: { for_the_member?: string | null } | null } | null } | null;
      const text = (row?.skeleton?.month_plan?.for_the_member ?? '').trim();
      setMonthSummary(text && row?.month_number ? { month: row.month_number, text } : null);
    })().catch(() => { /* the section is optional */ });
    return () => { cancelled = true; };
  }, [hasGeneratedProgram, session.user.id]);

  // Step 3 drafts: mirror unsaved edits to localStorage so in-app navigation
  // can't eat typed work. A draft lives only between an edit and the save
  // that clears it. Intake answers persist via saveIntake (not saveProfile),
  // so they carry their own dirty check against the loaded snapshot.
  useEffect(() => {
    if (loading) return;
    const key = `t3draft:${session.user.id}`;
    const intakeDirty = JSON.stringify(intakeAnswers) !== loadedIntakeRef.current;
    try {
      if (!isDirty && !intakeDirty) { localStorage.removeItem(key); return; }
      localStorage.setItem(key, JSON.stringify({
        days: daysPerWeek, len: sessionLengthMinutes, goal,
        injuries: injuriesConstraints, intake: intakeAnswers, equipment,
        base: serverBaseRef.current,
      }));
    } catch { /* storage unavailable — drafts are best-effort */ }
  }, [loading, isDirty, daysPerWeek, sessionLengthMinutes, goal, injuriesConstraints, intakeAnswers, equipment, session.user.id]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty && interactedRef.current && !saving) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty, saving]);

  // The save of Section 2: the goal, the injury note and the free-text signup
  // answers, all through the one profile save.
  const saveIntake = async () => {
    setIntakeSaving(true); setIntakeError(''); setSaveNote(null);
    try {
      // Their answers are saved with the profile, as typed, by the server
      // (2026-12-17). A separate AI used to rewrite them into notes that were
      // then given to the coach and the writer as facts; it is no longer
      // called. Clearing every answer clears what was stored.
      const savedOk = await saveProfile({ intake: intakeAnswers });
      if (!savedOk) throw new Error('Failed to save your profile');
      loadedIntakeRef.current = JSON.stringify(intakeAnswers);
      // Save collapses the card to its green summary; if the injury parse
      // comes back needing a sign-off, the show-back effect reopens it.
      // With the goal still blank it stays open and says so: it used to
      // close with no tick and no word.
      if (goal.trim() === '') setSaveNote({ at: 'goal', text: 'Saved. Add your goal before building a program.' });
      else setCoachExpanded(false);
    } catch (e) {
      setIntakeError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setIntakeSaving(false);
    }
  };

  /** Switching units CONVERTS the numbers on screen (2026-11-23). It used to
   *  only flip the label, so a 315 lb squat became a 315 kg squat and the next
   *  week was loaded from it. The server does the converting (profile-save,
   *  2026-12-17; it was done here, with this page's own factor and rounding):
   *  lifts and bodyweight between lb and kg, height between inches and cm.
   *  Nothing is saved until the member saves. */
  const switchUnits = async (to: 'lbs' | 'kg') => {
    if (to === units) return;
    setError('');
    const { data, error } = await supabase.functions.invoke('profile-save', {
      body: { action: 'convert', from: units, to, lifts, bodyweight, height },
    });
    const said = data as { ok?: boolean; lifts?: Record<string, number>; bodyweight?: number | string | null; height?: number | string | null } | null;
    if (error || !said?.ok) {
      setError('Your numbers could not be converted just now, so the units were not changed. Try again.');
      return;
    }
    setLifts(said.lifts ?? {});
    setBodyweight(said.bodyweight != null ? String(said.bodyweight) : '');
    setHeight(said.height != null ? String(said.height) : '');
    setUnits(to);
    markDirty();
  };

  const setLift = (key: string, value: string) => {
    const num = clampLift(value, units); // clamp to [0, sane cap] — no 3,000 lb squats
    if (isNaN(num)) return;
    setLifts(prev => ({ ...prev, [key]: num }));
    markDirty();
  };

  const setSkill = (key: string, level: SkillLevel) => {
    setSkills(prev => ({ ...prev, [key]: level }));
    markDirty();
  };

  const setConditioningVal = (key: string, value: string | number) => {
    if (value === '' || value === null || value === undefined) {
      setConditioning(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    } else {
      setConditioning(prev => ({ ...prev, [key]: value }));
    }
    markDirty();
  };

  // The server's answer again, after something it counts has changed (an
  // evaluation ended): credits and which evaluations count are read, never
  // adjusted here.
  const refreshPage = async () => {
    const answer = await fetchProfilePage();
    if (answer) { setSteps(answer.steps); setPage(answer.page); }
  };

  // Watches one evaluation to its end. Shared by the click path and the
  // load-time pick-up below.
  const watchEvaluation = async (evaluationId: string): Promise<void> => {
    // Each poll is a fast (<500ms) request — iOS Safari tolerates these
    // fine even across screen locks, which is why the work is not done
    // synchronously in the initial request.
    let delay = 3000;
    const maxDelay = 8000;
    const maxAttempts = 80; // ~400s worst case

    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, delay));
      const { data: status, error: statusErr } = await supabase.functions.invoke('profile-analysis-status', {
        body: { evaluation_id: evaluationId },
      });
      if (statusErr) {
        const m = await extractFunctionError(statusErr);
        throw new Error(m || 'Failed to check analysis status');
      }
      if (status?.error && status?.status !== 'failed') throw new Error(status.error);

      if (status?.status === 'complete') {
        setAnalysisResult({
          kind: 'profile',
          text: status.analysis,
          evaluationId,
        });
        // The run used a credit on the server: read the count that is saved now.
        await Promise.all([fetchEvaluations(), refreshPage()]);
        // Show it: the member is on this page waiting for it.
        openEvaluation(evaluationId);
        return;
      }
      if (status?.status === 'failed') {
        // Raw errors ("Claude HTTP 500: ...") are for the console, not the
        // athlete. Whether a credit is left is read from the server, and the
        // card shows it: the message makes no claim about it.
        console.error('[AthletePage] evaluation failed:', status.error);
        await refreshPage();
        throw new Error("That didn't work on our end. Please try again in a minute.");
      }
      delay = Math.min(delay + 1000, maxDelay);
    }
    throw new Error('Analysis timed out');
  };

  const fetchProfileAnalysis = async () => {
    setAnalysisLoading('profile');
    setAnalysisResult(null);
    setError('');
    try {
      // Kick off the async job — returns evaluation_id immediately.
      const { data: kickoff, error: kickoffErr } = await supabase.functions.invoke('profile-analysis', {
        body: {},
      });
      if (kickoffErr) {
        const m = await extractFunctionError(kickoffErr);
        throw new Error(m || 'Analysis failed');
      }
      if (kickoff?.error) throw new Error(kickoff.message || kickoff.error || 'Analysis failed');
      const evaluationId: string | null = kickoff?.evaluation_id ?? null;
      if (!evaluationId) throw new Error('No evaluation id returned');
      await watchEvaluation(evaluationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setAnalysisLoading(null);
    }
  };

  // The member tapped Run, left (phone locked, another app) and came back:
  // the evaluation is still being written, the credit is already spent, and
  // the page used to say "You've used your free evaluation" with nothing to
  // show (2026-12-11). Pick the run up and watch it like the page that
  // started it. Which run is still going is the server's answer (a run that
  // died without marking itself failed is not one). Once per visit.
  const pickedUpEvalRef = useRef(false);
  const runningEvaluationId = page?.evaluation.running_id ?? null;
  useEffect(() => {
    if (!runningEvaluationId || pickedUpEvalRef.current || analysisLoading) return;
    pickedUpEvalRef.current = true;
    setAnalysisLoading('profile');
    watchEvaluation(runningEvaluationId)
      .catch((err) => setError(err instanceof Error ? err.message : 'Analysis failed'))
      .finally(() => setAnalysisLoading(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningEvaluationId]);

  // The evaluation opens by itself on arrival in two cases (2026-12-27):
  //  - Home sent the member here to read it (?evaluation=1) or to the offer
  //    under it (?offer=1);
  //  - it finished while they were away and this device has not shown it yet.
  //    Only for a member with no program: once training has started, the
  //    evaluation is history and the page opens as it always has.
  // Once per visit, and never over an evaluation that is still running.
  const arrivalHandledRef = useRef(false);
  const newestEvaluationId = currentEvaluations[0]?.id ?? null;
  const wantsEvaluation = searchParams.get('evaluation') === '1';
  const wantsOffer = searchParams.get('offer') === '1';
  const noProgramYet = page ? (page.step3.locked || page.generate.offered) : false;
  useEffect(() => {
    if (arrivalHandledRef.current || loading || !page || analysisLoading || runningEvaluationId) return;
    if (!newestEvaluationId) return;
    arrivalHandledRef.current = true;
    if (wantsOffer) openEvaluation(newestEvaluationId, 'offer');
    else if (wantsEvaluation || (noProgramYet && !evalWasSeen(newestEvaluationId))) openEvaluation(newestEvaluationId);
  }, [loading, page, analysisLoading, runningEvaluationId, newestEvaluationId, wantsEvaluation, wantsOffer, noProgramYet]);

  const handleGenerateProgram = async () => {
    setGenerateLoading(true);
    setError('');
    setGenerateNotice('');
    // Unsaved edits ride along: the last-call flow sends athletes to the
    // goal box right before generating, and a goal typed but not saved
    // must never be silently missing from the program it was written for.
    if (isDirty) {
      const ok = await saveProfile();
      if (!ok) {
        setGenerateLoading(false);
        return;
      }
    }
    try {
      // Kick off background generation — returns immediately with job_id
      const { data, error } = await supabase.functions.invoke('generate-program-v3', {
        body: {},
      });
      let jobId = data?.job_id;
      if (error) {
        // Non-2xx responses hide their JSON body behind error.context. A 409
        // GENERATION_IN_PROGRESS means a run is already in flight (double-tap,
        // or a page refresh mid-run) — reattach to that job's polling instead
        // of erroring, so the user just sees their generation continue.
        let body: { error?: string; message?: string; job_id?: string } | null = null;
        try {
          body = await (error as unknown as { context?: Response }).context?.json() ?? null;
        } catch {
          body = null;
        }
        if (body?.error === 'GENERATION_IN_PROGRESS' && body.job_id) {
          jobId = body.job_id;
        } else {
          // The server refused to start. Its `message` is written for the
          // member ("Run your evaluation first…"); anything else stays in the console.
          console.error('[AthletePage] generation refused:', body?.error ?? error.message);
          setGenerateNotice(generateOutcomeMessage({ kind: 'refused', code: body?.error, message: body?.message }));
          setGenerateLoading(false);
          return;
        }
      } else if (data?.error) {
        console.error('[AthletePage] generation refused:', data.error);
        setGenerateNotice(generateOutcomeMessage({ kind: 'refused', code: data.error, message: data.message }));
        setGenerateLoading(false);
        return;
      }
      if (!jobId) {
        console.error('[AthletePage] generation started with no job id');
        setGenerateNotice(generateOutcomeMessage({ kind: 'refused' }));
        setGenerateLoading(false);
        return;
      }

      // Shared poller owns the rest of the lifecycle (progress → navigate,
      // error surfacing, clearing the loading state).
      await pollGenerationJob(jobId);
    } catch (err) {
      // The request threw. It may still have started a build on the server
      // (a timeout after the job was created), so look before saying anything.
      console.error('[AthletePage] generation request threw:', err);
      let inFlightId: string | null = null;
      try {
        const { data } = await supabase.from('program_jobs').select('id')
          .eq('user_id', session.user.id).eq('status', 'processing')
          .gte('updated_at', new Date(Date.now() - 30 * 60 * 1000).toISOString())
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        inFlightId = data?.id ?? null;
      } catch { /* no connection: fall through */ }
      if (inFlightId) {
        await pollGenerationJob(inFlightId);
      } else {
        setGenerateNotice(generateOutcomeMessage({ kind: 'refused' }));
        setGenerateLoading(false);
      }
    }
  };

  // `overrides.equipment` lets the Save Equipment button persist the freshly
  // materialized full map in the same call that sets state — React state
  // updates are async, so reading `equipment` here right after setEquipment
  // would still see the stale map.
  // `review: true` = this save ALSO claims "Step 2 is done" (stamps
  // athletic_reviewed_at, firing the one-time sparse confirm when blanks
  // remain). Only Step 2's own Save and the page-bottom Save Profile pass
  // it — Step 1's save (and equipment / intake / pre-eval saves) just
  // persist data, so saving Basics can never complete a section the user
  // hasn't seen (founder, 2026-10-08).
  // `intake` = the signup answers, sent only by that card's own save.
  //
  // THE SERVER CHECKS AND SAVES (profile-save, 2026-12-17). This page sends
  // the form as typed and shows what comes back. It used to write the whole
  // row itself, with its own working (lift levels, "None" for an empty injury
  // box, "none" for unrated skills, the goal copied into the Engine goal) and
  // no check behind it. A field outside its limits is refused with the reason.
  //
  // `quiet` = the save an unfinished Step 2 makes by itself as numbers are
  // typed (2026-12-27, in place of the floating pill for those members). It
  // stores the form and nothing else: no "Saving…" on any button, no error
  // box, no tidying of the boxes being typed in, and never `review`.
  const saveProfile = async (overrides?: { equipment?: Record<string, boolean>; review?: boolean; intake?: Record<string, string>; section?: 'schedule'; quiet?: boolean }): Promise<ProfileSteps | false> => {
    const quiet = overrides?.quiet === true;
    const editAtStart = lastEditRef.current;
    if (!quiet) {
      setSaving(true);
      setError('');
      setSaveEffect(NO_SAVE_EFFECT);
    }

    const form = {
      units, age, height, bodyweight, gender,
      lifts, skills, conditioning,
      // Untouched equipment is sent as {}: the review stays pending.
      equipment: overrides?.equipment ?? equipment,
      days_per_week: daysPerWeek,
      session_length_minutes: sessionLengthMinutes,
      injuries_constraints: injuriesConstraints,
      goal,
      tdee_override: tdeeOverride,
      // true = this save also says "that is all my numbers" (completes Step 2).
      review: !quiet && overrides?.review === true,
      ...(overrides?.intake ? { intake_answers: overrides.intake } : {}),
      // The Save button of the schedule card: days per week must be filled in.
      ...(overrides?.section ? { section: overrides.section } : {}),
    };

    type Said = {
      ok?: boolean; error?: string;
      problems?: { field: string; message: string }[];
      profile?: Record<string, unknown>;
      effect?: SaveEffectNotes;
      steps?: unknown;
      page?: unknown;
    };
    // iOS Safari occasionally drops the first fetch after an idle period with
    // a transport-level "Load failed": retry once on that, never on a refusal.
    const attempt = async (): Promise<{ said: Said | null; network: boolean }> => {
      try {
        const { data, error } = await supabase.functions.invoke('profile-save', { body: { action: 'save', form } });
        if (!error) return { said: data as Said, network: false };
        if (error instanceof FunctionsHttpError && error.context) {
          const body = await (error.context as Response).json().catch(() => null);
          return { said: (body as Said | null) ?? { ok: false, error: 'Your profile could not be saved. Try again.' }, network: false };
        }
        return { said: { ok: false, error: error.message }, network: /load failed|failed to fetch|networkerror|failed to send/i.test(error.message) };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { said: { ok: false, error: msg }, network: /load failed|failed to fetch|networkerror/i.test(msg) };
      }
    };

    let said: Said | null = null;
    let network = false;
    try {
      let r = await attempt();
      if (r.network) {
        await new Promise((res) => setTimeout(res, 500));
        r = await attempt();
      }
      said = r.said;
      network = r.network;
    } finally {
      if (!quiet) setSaving(false);
    }

    if (quiet) {
      const stepsQuiet = said?.ok && said.profile ? stepsFrom(said.steps) : null;
      const pageQuiet = said?.ok && said.profile ? profilePageFrom(said.page) : null;
      if (!stepsQuiet || !pageQuiet) {
        // Refused (a half-typed time) or lost on the way: the form stays
        // unsaved and the next edit tries again. Only a lost connection is
        // said, in the line under the Step 2 button.
        setAutosaveOffline(network);
        return false;
      }
      setAutosaveOffline(false);
      setSteps(stepsQuiet);
      setPage(pageQuiet);
      if (lastEditRef.current === editAtStart) {
        // Nothing typed since it was sent: what is on screen is what is stored.
        setIsDirty(false);
        setSavedSched({ days: daysPerWeek, len: sessionLengthMinutes });
        setSavedGoal(goal);
        const kept = said!.profile as { days_per_week?: number | null; session_length_minutes?: number | null; injuries_constraints?: string | null; goal?: string | null; equipment?: Record<string, boolean> | null };
        serverBaseRef.current = {
          days: kept.days_per_week != null ? String(kept.days_per_week) : '',
          len: sessionLengthText(kept.session_length_minutes),
          goal: kept.goal ?? '',
          injuries: kept.injuries_constraints && kept.injuries_constraints !== 'None' ? kept.injuries_constraints : '',
          equipment: kept.equipment ?? {},
        };
      } else {
        // Edited while it was on its way: save again.
        setAutosaveKick({});
      }
      return stepsQuiet;
    }

    if (!said?.ok || !said.profile) {
      // A save that did not go through: refused (with the field the server
      // named, never what was typed) or lost on the way.
      const refusedField = said?.problems?.[0]?.field;
      track('profile_save', { ok: false, why: network ? 'network' : 'refused', ...(refusedField ? { field: String(refusedField).slice(0, 40) } : {}) });
      setError(said?.error || 'Your profile could not be saved. Try again.');
      // Open the section that holds the field the server refused.
      const fields = new Set((said?.problems ?? []).map((x) => x.field));
      if (fields.has('conditioning')) setCondSectionOpen(true);
      if (fields.has('days_per_week') || fields.has('session_length_minutes')) setSchedExpanded(true);
      return false;
    }
    // Which steps are done now is the server's answer, sent with the save.
    const stepsNow = stepsFrom(said.steps);
    const pageNow = profilePageFrom(said.page);
    if (!stepsNow || !pageNow) {
      setError('Your profile was saved, but this page could not be updated. Reload the page.');
      return false;
    }
    setSteps(stepsNow);
    setPage(pageNow);
    track('profile_save', { ok: true, step_done: stepsNow.highestCompleteTier, review: form.review });
    const stored = said.profile as {
      lifts?: Record<string, number> | null; skills?: Record<string, SkillLevel> | null;
      conditioning?: Record<string, string | number> | null; equipment?: Record<string, boolean> | null;
      days_per_week?: number | null; session_length_minutes?: number | null;
      injuries_constraints?: string | null; goal?: string | null; athletic_reviewed_at?: string | null;
    };
    // Clear isNewUser and isDirty but STAY on /profile. The evaluation
    // flow (Save & Run Free Evaluation → Running… → Your evaluation is
    // ready) only works if the user stays on this page to see the
    // status card and button flip through their states.
    if (isNewUser) setIsNewUser(false);
    // The form now shows what the server stored (every skill rated, times as
    // m:ss, the whole equipment checklist once any of it is answered).
    setLifts(stored.lifts ?? {});
    setSkills(stored.skills ?? {});
    setConditioning(stored.conditioning ?? {});
    if (stored.equipment && Object.keys(stored.equipment).length > 0) {
      setEquipment(stored.equipment);
      // A non-empty equipment record completes the review: the same signal
      // the Step 3 gate reads, so the header and the gate cannot drift.
      setEquipmentReviewed(true);
    }
    setIsDirty(false);
    // Saved-state mirrors: what was just stored is what the collapsed Step 3
    // summaries may now show green.
    setSavedSched({ days: daysPerWeek, len: sessionLengthMinutes });
    setSavedGoal(goal);
    // What is stored now — the base of any draft typed after this save.
    serverBaseRef.current = {
      days: stored.days_per_week != null ? String(stored.days_per_week) : '',
      len: sessionLengthText(stored.session_length_minutes),
      goal: stored.goal ?? '',
      injuries: stored.injuries_constraints && stored.injuries_constraints !== 'None' ? stored.injuries_constraints : '',
      equipment: stored.equipment ?? {},
    };
    // A member whose program is running is told what this save changes and
    // when (2026-11-24). The server works it out and sends it with the save.
    if (hasGeneratedProgram && said.effect) setSaveEffect(said.effect);

    // The injury note is saved as written and read as written: it is not
    // turned into a list of movements to confirm (2026-12-01).

    return stepsNow;
  };

  // Which steps are done is the server's answer: read at load, and sent back
  // by every save (stage 5b). Nothing here is worked out from the form, so a
  // badge cannot turn green before the save that earns it (founder,
  // 2026-10-08: "it should not turn green until the save is clicked").
  // `steps` is null only while the page is loading or has failed to load,
  // when none of the cards that read it are shown.
  const savedStatus: ProfileSteps = steps ?? NO_STEPS_YET;

  // Step 2 saves as it is typed until it is finished (2026-12-27). There were
  // two saves: the floating pill stored what was typed, and only the button
  // at the bottom finished the step. A member who tapped the pill saw it
  // succeed and was never offered the evaluation. For a member still filling
  // Step 2 in, the pill is gone and nothing typed is lost; finishing the step
  // stays the one button. A member whose Step 2 is already complete keeps the
  // pill: their numbers load their training, so a change waits for their tap.
  const autosaveOn = !loading && !loadError && steps != null && !steps.tier2.complete;
  const autosaveBusyRef = useRef(false);
  const quietSave = async () => {
    if (!autosaveOn || !isDirty || !interactedRef.current || saving || autosaveBusyRef.current) return;
    autosaveBusyRef.current = true;
    try { await saveProfile({ quiet: true }); } finally { autosaveBusyRef.current = false; }
  };
  const quietSaveRef = useRef(quietSave);
  useEffect(() => { quietSaveRef.current = quietSave; });
  useEffect(() => {
    if (!autosaveOn || !isDirty || !interactedRef.current) return;
    const t = setTimeout(() => { void quietSaveRef.current(); }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [editTick, autosaveKick, autosaveOn, isDirty]);
  // The phone is locked, the tab is hidden, the connection comes back or the
  // member leaves the page inside the wait: save now.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void quietSaveRef.current(); };
    // Back on the network after a save was lost: send it now.
    const onOnline = () => { void quietSaveRef.current(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('online', onOnline);
      void quietSaveRef.current();
    };
  }, []);

  // Step 3 is the programming paywall for a member without it: opening the
  // locked card shows the pitch. Counted like the Engine and Nutrition ones.
  const step3Locked = page?.step3.locked === true;
  useEffect(() => {
    if (t3Expanded && step3Locked) track('paywall_hit', { feature: 'programming', at: 'step3' });
  }, [t3Expanded, step3Locked]);
  const upgradeFromEvaluation = (plan: 'programming' | 'all_access' | 'engine') => {
    track('upgrade_tapped', { plan, from: 'evaluation' });
    navigate(`/checkout?plan=${plan}`);
  };

  // Sections always arrive COLLAPSED (founder, 2026-10-08): the user gets
  // the page's shape first, then digs in. The accent `highlight` border on
  // the current step does the pointing; no auto-opens.

  /** THE Step 2 save (Save My Numbers): completes Step 2 with whatever is
   *  entered. The blank-numbers question is asked once, at Run Evaluation.
   *  The floating pill is a PARTIAL save by design (founder, 2026-11-25): it
   *  stores what is typed and never completes a step. */
  const saveNumbers = async () => {
    const stepsNow = await saveProfile({ review: true });
    // The evaluation is offered at the top of the page, and the member is at
    // the bottom of a long form looking at "Saved" (2026-12-27): close the
    // step and bring the card to them.
    if (stepsNow && stepsNow.canRunEval && currentEvaluations.length === 0) {
      setT2Expanded(false);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        evalCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }));
    }
  };
  // Blank lifts and conditioning times are counted by the server from what is
  // SAVED (page.evaluation.blank): the last call names the first few and
  // jumps to the first. Skills are not counted: "none" is an answer.
  const proceedWithEval = async () => {
    if (evalLastCallOpen) track('eval_blank_answer', { answer: 'run' });
    setEvalLastCallOpen(false);
    if (isDirty) {
      const ok = await saveProfile();
      if (!ok) return;
    }
    fetchProfileAnalysis();
  };
  // Got-it on the Tier-3 intro: optimistic reveal + targeted stamp write.
  // A failed write just means they see the intro once more next load.
  const markT3IntroSeen = async () => {
    const nowIso = new Date().toISOString();
    setT3IntroSeenAt(nowIso);
    await accountSetting({ action: 'tier3_intro_seen' }).catch(() => {});
  };

  // The priorities card's correction path: open Step 3 + the coaching box,
  // then land the athlete on the goal field itself.
  const jumpToGoals = () => {
    setT3Expanded(true);
    setCoachExpanded(true);
    requestAnimationFrame(() => {
      goalBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };
  // "Add them first": open Step 2 and the section holding the first blank
  // number, and put the member on that field.
  const jumpToFirstGap = () => {
    const first = page?.evaluation.blank.first ?? null;
    track('eval_blank_answer', { answer: 'add' });
    setEvalLastCallOpen(false);
    setT2Expanded(true);
    if (first?.kind === 'lift') setLiftSectionOpen(true); else setCondSectionOpen(true);
    const land = (triesLeft: number) => {
      const field = first ? document.querySelector<HTMLInputElement>(`[data-number-field="${first.key}"]`) : null;
      if (field) { field.scrollIntoView({ behavior: 'smooth', block: 'center' }); field.focus({ preventScroll: true }); return; }
      if (triesLeft > 0) requestAnimationFrame(() => land(triesLeft - 1));
      else tier2Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    requestAnimationFrame(() => land(10));
  };

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <h1>Athlete Profile</h1>
        </header>
        {/* Floating unsaved-changes reminder: visible from the moment the
            user edits anything until a save lands, wherever they've
            scrolled. Tapping it saves — no hunting for the right button.
            Not while Step 2 is unfinished (2026-12-27): those edits save by
            themselves, and the one button there finishes the step. */}
        {isDirty && interactedRef.current && !saving && !loading && !autosaveOn && (
          <button
            type="button"
            className="unsaved-pill"
            onClick={() => { void saveProfile(); }}
          >
            Save work in progress
          </button>
        )}
        <div className="page-body" onFocusCapture={liftFieldClearOfPill}>
          {/* Room below the last card so anything can be scrolled clear of
              the floating "Save work in progress" pill, which is always
              available while there are unsaved edits (2026-11-25). */}
          <div style={{ maxWidth: 600, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 96 }}>
            {/* ONE orientation card while setting up (replaces the old new-user
                intro AND the locked-state eval progress line). 2026-10-08:
                slimmed from the three-step orientation card to a one-line
                CONTRACT banner — /welcome tells the story, the section
                headers preview their contents, the auto-opened form points
                at itself; what this spot uniquely owes the user is "what
                exactly gets me the evaluation." State-aware (counts down),
                shown to EVERYONE without an eval — paying included, the
                eval is step one of every journey. Hides once the eval
                unlocks and the Run Evaluation card takes over as the hero.
                "Step", never "Tier", in user-facing copy. */}
            {!loading && !loadError && page?.evaluation.banner && (() => {
              // How many steps are left, and whether the evaluation is the
              // free one: the server's answer.
              const hasProgramming = !page.evaluation.banner.free;
              const oneLeft = page.evaluation.banner.steps_left === 1;
              const evalName = (
                <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                  {hasProgramming ? 'AI Evaluation' : 'free AI Evaluation'}
                </span>
              );
              const tail = hasProgramming ? '.' : ' — about 5 minutes.';
              return (
                <div className="settings-card" style={{ borderColor: 'var(--accent)', background: 'var(--accent-glow)', fontSize: 14, color: 'var(--text-dim)', lineHeight: 1.55 }}>
                  {oneLeft
                    ? <>One step left — complete <strong style={{ color: 'var(--text)' }}>Step 2</strong> to generate your {evalName}{tail}</>
                    : <>Complete <strong style={{ color: 'var(--text)' }}>Steps 1 and 2</strong> to generate your {evalName}{tail}</>}
                </div>
              );
            })()}
            {error && <div className="auth-error" style={{ display: 'block' }}>{error}</div>}

            {loading ? (
              <div className="page-loading"><div className="loading-pulse" /></div>
            ) : loadError ? (
              <div className="workout-review-section" style={{ textAlign: 'center', padding: 40 }}>
                <p style={{ color: 'var(--text-dim)', marginBottom: 20 }}>Couldn’t load your profile — check your connection and try again. Your data is safe.</p>
                <button className="auth-btn" style={{ maxWidth: 200 }} onClick={() => loadProfile()}>Retry</button>
              </div>
            ) : (
              <>
                {/* Evaluation Status Card — first-class entry point for the free Tier 2 evaluation.
                    Four states based on tier completeness + evaluation existence + current analysis run. */}
                {(() => {
                  const evalCard = (() => {
                  const hasEvaluation = currentEvaluations.length > 0;
                  // Whether a credit is left and whether an evaluation can be
                  // run are the server's answer.
                  const hasEvalCredit = page?.evaluation.has_credit === true;
                  const canRun = page?.evaluation.can_run === true;
                  const running = analysisLoading === 'profile';
                  const latestEval = currentEvaluations[0];
                  if (running) {
                    return (
                      <div className="settings-card" style={{ borderColor: 'var(--accent)', background: 'var(--accent-glow)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div className="loading-pulse" style={{ width: 20, height: 20, flexShrink: 0 }} />
                          <div>
                            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 2 }}>Running your evaluation…</div>
                            <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>This takes 20–30 seconds.</div>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  if (hasEvaluation) {
                    const when = latestEval.created_at
                      ? new Date(latestEval.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                      : '';
                    return (
                      <div className="settings-card" style={{ borderColor: '#2ec486' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                          <div>
                            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: '#2ec486', marginBottom: 4 }}>
                              AI Evaluation · Ready
                            </div>
                            <div style={{ fontSize: 15, fontWeight: 600 }}>Your evaluation is ready</div>
                            {when && <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>Last run: {when}</div>}
                            {(() => {
                              // A fresh evaluation came with their Programming plan: say so,
                              // and ask for a profile review first (2026-11-24).
                              const note = page?.evaluation.fresh_note ?? null;
                              return note ? (
                                <div style={{ fontSize: 13, color: 'var(--accent)', marginTop: 6, lineHeight: 1.5, maxWidth: 460 }}>
                                  {note}
                                </div>
                              ) : null;
                            })()}
                            {page?.evaluation.no_credit_note && (
                              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
                                {page.evaluation.no_credit_note}
                              </div>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {hasEvalCredit && (
                              <button
                                className="auth-btn"
                                style={{ padding: '8px 16px', fontSize: 13 }}
                                onClick={async () => {
                                  if (isDirty) {
                                    const ok = await saveProfile();
                                    if (!ok) return;
                                  }
                                  fetchProfileAnalysis();
                                }}
                                disabled={saving || !!analysisLoading}
                              >
                                Run New
                              </button>
                            )}
                            <button
                              className="auth-btn"
                              style={{ padding: '8px 16px', fontSize: 13 }}
                              onClick={() => openEvaluation(latestEval.id)}
                            >
                              View Evaluation →
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  // Tier complete but credit used (rare — eval row deleted/failed
                  // and never replaced). Tell the user explicitly so they're not
                  // stuck staring at a profile that "looks ready" but has no run
                  // button and no ready-card.
                  const used = page?.evaluation.used ?? null;
                  if (used) {
                    return (
                      <div className="settings-card">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div>
                            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--text-muted)', marginBottom: 4 }}>
                              {used.label}
                            </div>
                            <div style={{ fontSize: 15, fontWeight: 600 }}>{used.title}</div>
                            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                              {used.note}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  // The run card also shows when ONLY the conditioning requirement
                  // (2k row + one run) is still open — clicking Run then flags the
                  // gap instead of the form marking fields required. Any other gap
                  // (basics, key lifts) keeps the card hidden as before.
                  const onlyCondBlocking =
                    !savedStatus.canRunEval &&
                    savedStatus.tier1.complete &&
                    savedStatus.tier2.missing.every((m) => m === 'conditioning');
                  // The evaluation is offered only once Step 2 is complete
                  // (2026-11-25). It used to appear as soon as numbers were
                  // saved, even by the work-in-progress pill; the server
                  // refuses an evaluation until Step 2 is complete, so the
                  // member tapped Run and was told to finish numbers they
                  // had already entered.
                  void onlyCondBlocking;
                  if (canRun) {
                    return (
                      <>
                        {/* Said once (2026-12-27): the card used to say "ready, run
                            your evaluation" in its label, its heading and its
                            button. "Free" is on the button, and only for a
                            member whose evaluation is the free one. */}
                        <div className="settings-card" style={{ borderColor: 'var(--accent)', background: 'var(--accent-glow)' }}>
                          <div style={{ fontSize: 16, fontWeight: 700 }}>
                            {isReturner ? 'Welcome back — run a new evaluation to start your new program' : 'Your profile is ready'}
                          </div>
                          {isReturner && (
                            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                              Update anything that changed while you were away first. Your earlier evaluations are still in your history below.
                            </div>
                          )}
                          <div style={{ fontSize: 13, color: 'var(--text-dim)', margin: '4px 0 14px', lineHeight: 1.5 }}>
                            A personalized breakdown of your strengths, weaknesses, and priorities.
                          </div>
                          <button
                            className="auth-btn"
                            style={{ width: '100%', padding: '11px 0', fontSize: 14, background: 'var(--accent)', color: 'white' }}
                            onClick={async () => {
                              // The first press is the last call when lifts or
                              // conditioning times are blank; with none blank,
                              // or once the card is open, it runs.
                              // Blanks are counted by the server from what
                              // is saved, so unsaved edits are saved first.
                              if (!evalLastCallOpen) {
                                if (isDirty) {
                                  const ok = await saveProfile();
                                  if (!ok) return;
                                }
                                const blank = pageRef.current?.evaluation.blank.count ?? 0;
                                track('eval_run_tapped', { blank });
                                if (blank > 0) {
                                  setEvalLastCallOpen(true);
                                  return;
                                }
                              }
                              await proceedWithEval();
                            }}
                            disabled={saving || !!analysisLoading}
                          >
                            {page?.step3.locked ? 'Run my free evaluation →' : 'Run my evaluation →'}
                          </button>
                        </div>
                        {evalLastCallOpen && page?.evaluation.blank.sentence && (
                          <div className="settings-card" style={{ textAlign: 'left', borderColor: 'var(--accent)', background: 'var(--accent-glow)' }}>
                            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                              Anything else you want to tell us?
                            </div>
                            <p style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.55, margin: '0 0 14px' }}>
                              {page.evaluation.blank.sentence} Blank numbers stay out of your
                              evaluation. A rough estimate is fine.
                            </p>
                            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="auth-btn"
                                style={{ padding: '10px 18px', fontSize: 13, background: 'var(--surface2)', color: 'var(--text)', border: '1px solid var(--border)' }}
                                onClick={jumpToFirstGap}
                              >
                                Add them first →
                              </button>
                              <button
                                type="button"
                                className="auth-btn"
                                style={{ padding: '10px 18px', fontSize: 13 }}
                                onClick={proceedWithEval}
                                disabled={saving || !!analysisLoading}
                              >
                                No — run it
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  }
                  // Locked — render nothing here: the orientation card at the
                  // top ("Your profile powers everything", live checkmarks +
                  // next-up line) narrates the journey until the eval unlocks.
                  return null;
                  })();
                  // One box for whatever the card is, so the page can be
                  // brought to it when Step 2 is finished.
                  return evalCard ? <div ref={evalCardRef} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>{evalCard}</div> : null;
                })()}

                {/* Tier 1 — Basics. Arrives COLLAPSED like every section
                    (founder, 2026-10-08): the user gets the whole page's
                    shape first, then digs in. The welcome screen + contract
                    banner already did the orienting; an accent border marks
                    the current step without stealing the screen. */}
                <TierCard
                  tierNumber={1}
                  title="Basics"
                  unlocks="Age, height, weight, gender & units"
                  status={savedStatus.tier1}
                  expanded={t1Expanded}
                  onToggle={setT1Expanded}
                  highlight={!savedStatus.tier1.complete}
                >
                  <div className="lift-grid" style={{ marginBottom: 16 }}>
                    <div className="lift-item">
                      <span className="lift-label">Units</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className={'skill-level-btn' + (units === 'lbs' ? ' active' : '')}
                          onClick={() => { void switchUnits('lbs'); }}
                        >
                          Imperial (lbs / in)
                        </button>
                        <button
                          type="button"
                          className={'skill-level-btn' + (units === 'kg' ? ' active' : '')}
                          onClick={() => { void switchUnits('kg'); }}
                        >
                          Metric (kg / cm)
                        </button>
                      </div>
                    </div>
                    <div className="lift-item">
                      <span className="lift-label">Age</span>
                      <input
                        className="lift-input"
                        type="number"
                        min="1"
                        max="120"
                        placeholder="—"
                        value={age}
                        onChange={e => { setAge(e.target.value); markDirty(); }}
                      />
                    </div>
                    <div className="lift-item">
                      <span className="lift-label">Height ({units === 'kg' ? 'cm' : 'in'})</span>
                      <input
                        className="lift-input"
                        type="number"
                        min="0"
                        step={units === 'lbs' ? 1 : 0.1}
                        placeholder="—"
                        value={height}
                        onChange={e => { setHeight(e.target.value); markDirty(); }}
                      />
                    </div>
                    <div className="lift-item">
                      <span className="lift-label">Weight ({units === 'kg' ? 'kg' : 'lbs'})</span>
                      <input
                        className="lift-input"
                        type="number"
                        min="0"
                        step={units === 'lbs' ? 5 : 2}
                        placeholder="0"
                        value={bodyweight}
                        onChange={e => { setBodyweight(e.target.value); markDirty(); }}
                      />
                    </div>
                    <div className="lift-item">
                      <span className="lift-label">Gender</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className={'skill-level-btn' + (gender === 'male' ? ' active' : '')}
                          onClick={() => { setGender('male'); markDirty(); }}
                        >
                          Male
                        </button>
                        <button
                          type="button"
                          className={'skill-level-btn' + (gender === 'female' ? ' active' : '')}
                          onClick={() => { setGender('female'); markDirty(); }}
                        >
                          Female
                        </button>
                      </div>
                    </div>
                  </div>
                  {/* Per-section save (2026-10-08): saves everything entered,
                      stamps nothing — Step 1 turns green on its own data and
                      the banner counts down. Step 2 stays untouched. The
                      button confirms its own save: green Saved ✓ while the
                      form is clean and the saved section is complete. */}
                  {(() => {
                    const basicsSaved = !isDirty && savedStatus.tier1.complete;
                    return (
                      <>
                      <button
                        type="button"
                        className="auth-btn"
                        style={{ marginTop: 16, ...(basicsSaved && !saving ? { background: '#2ec486', color: 'white' } : null) }}
                        disabled={saving}
                        onClick={async () => {
                          setSaveNote(null);
                          // Gender is asked, never assumed (founder, 2026-12-15):
                          // this section does not save until one is tapped.
                          if (gender === '') {
                            setSaveNote({ at: 'basics', text: 'Tap Male or Female to save this section. Nothing was saved.' });
                            return;
                          }
                          const after = await saveProfile();
                          if (!after) return;
                          const missing = after.tier1.missing.filter((m) => m !== 'units');
                          if (missing.length > 0) {
                            setSaveNote({ at: 'basics', text: `Saved. Add your ${listWords(missing)} to run your free evaluation.` });
                          } else {
                            // Complete: close this step and open the next one.
                            setT1Expanded(false);
                            if (!after.tier2.complete) setT2Expanded(true);
                          }
                        }}
                      >
                        {saving ? 'Saving...' : basicsSaved ? 'Saved ✓' : 'Save Basics'}
                      </button>
                      {saveNote?.at === 'basics' && <div role="status" className="save-note" style={{ marginTop: 10, fontSize: 13, color: 'var(--text-dim)' }}>{saveNote.text}</div>}
                      </>
                    );
                  })()}
                </TierCard>

                {/* Tier 2 — Your Numbers (renamed from "Athletic Data",
                    2026-10-08: sections and the journey copy share one
                    vocabulary) */}
                <TierCard
                  tierNumber={2}
                  title="Your Numbers"
                  unlocks="Lifts, skills & conditioning times — estimates are OK"
                  status={savedStatus.tier2}
                  highlight={savedStatus.tier1.complete && !savedStatus.tier2.complete}
                  expanded={t2Expanded}
                  onToggle={setT2Expanded}
                  cardRef={tier2Ref}
                >
                <p className="athlete-card-subtitle" style={{ marginBottom: 16 }}>
                  We use this information to build your evaluation. Enter as much as you can — scientific
                  precision not required, a general idea is fine.
                </p>
                <CollapsibleSection title={`1RM Lifts (${units})`} expanded={liftSectionOpen} onToggle={setLiftSectionOpen}>
                  <p className="athlete-card-subtitle">
                    Enter your one-rep max weights in {units}. Estimates are fine — a recent heavy
                    single or an honest guess. Leave blank anything you don’t train or can’t test.
                  </p>
                  {LIFT_GROUPS.map(group => (
                    <div key={group.title} style={{ marginBottom: 20 }}>
                      <h3 style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 10 }}>{group.title}</h3>
                      <div className="lift-grid">
                        {group.lifts.map(lift => (
                          <div className="lift-item" key={lift.key}>
                            <span className="lift-label">{lift.label}</span>
                            <input
                              className="lift-input"
                              data-number-field={lift.key}
                              type="number"
                              min="0"
                              max={maxLift(units)}
                              step={units === 'kg' ? 2.5 : 5}
                              placeholder="0"
                              value={lifts[lift.key] || ''}
                              onChange={e => setLift(lift.key, e.target.value)}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </CollapsibleSection>

                {/* Skills Assessment */}
                <CollapsibleSection title="Skills Assessment">
                  <p className="athlete-card-subtitle">Every skill defaults to <strong>None</strong> — tap to upgrade any you can do.</p>
                  <div style={{ fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.6, marginBottom: 16 }}>
                    {SKILL_LEVEL_LEGEND.map(([level, desc]) => (
                      <div key={level}><strong style={{ color: 'var(--text)' }}>{level}</strong> — {desc}</div>
                    ))}
                    <div style={{ marginTop: 4, fontStyle: 'italic' }}>Not sure? Pick lower. Your program adjusts fast from your results.</div>
                  </div>
                  {SKILL_GROUPS.map(group => (
                    <div key={group.title} style={{ marginBottom: 24 }}>
                      <h3 style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 12 }}>{group.title}</h3>
                      <div className="skill-list">
                        {group.skills.map(skill => (
                          <div className="skill-row" key={skill.key}>
                            <span className="skill-name">{skill.label}</span>
                            <div className="skill-levels">
                              {SKILL_LEVELS.map(level => (
                                <button
                                  key={level}
                                  className={'skill-level-btn' + ((skills[skill.key] || 'none') === level ? ' active' : '')}
                                  onClick={() => setSkill(skill.key, level)}
                                  type="button"
                                >
                                  {LEVEL_LABELS[level]}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </CollapsibleSection>

                {/* Conditioning Benchmarks */}
                <CollapsibleSection title="Conditioning Benchmarks" expanded={condSectionOpen} onToggle={setCondSectionOpen}>
                  <p className="athlete-card-subtitle">Running and rowing times (MM:SS), bike in calories.</p>
                  {CONDITIONING_GROUPS.map(group => (
                    <div key={group.title} style={{ marginBottom: 20 }}>
                      <h3 style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 10 }}>{group.title}</h3>
                      <div className="lift-grid">
                        {group.benchmarks.map(bm => {
                          const rawVal = conditioning[bm.key] ?? '';
                          const timeInvalid = !!bm.isTime && typeof rawVal === 'string' && rawVal.trim() !== '' && !isValidTimeStr(rawVal);
                          return (
                          <div className="lift-item" key={bm.key} style={timeInvalid ? { flexWrap: 'wrap' } : undefined}>
                            <span className="lift-label">{bm.label}</span>
                            <input
                              className="lift-input"
                              data-number-field={bm.key}
                              type={bm.isTime ? 'text' : 'number'}
                              // Digits are enough: "710" becomes 7:10 on leaving the
                              // field. The plain text type opened the letter keyboard.
                              inputMode={bm.isTime ? 'numeric' : undefined}
                              min={bm.isTime ? undefined : 0}
                              title={timeInvalid ? 'Use mm:ss (e.g. 6:45)' : undefined}
                              placeholder={bm.placeholder}
                              value={rawVal}
                              onChange={e => setConditioningVal(bm.key, bm.isTime ? filterTimeChars(e.target.value) : (e.target.value === '' ? '' : parseInt(e.target.value, 10) || 0))}
                              onBlur={bm.isTime ? (e => { const t = tidyTimeStr(e.target.value); if (t !== e.target.value) setConditioningVal(bm.key, t); }) : undefined}
                              aria-invalid={timeInvalid ? true : undefined}
                              style={timeInvalid ? { borderColor: 'var(--danger, #e5484d)' } : undefined}
                            />
                            {timeInvalid && (
                              <div role="alert" style={{ flexBasis: '100%', textAlign: 'right', color: 'var(--danger, #e5484d)', fontSize: 12 }}>{TIME_MESSAGE}</div>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </CollapsibleSection>
                {/* THE Step-2 completion act (2026-10-08): this save stamps
                    athletic_reviewed_at, turns the section green, and unlocks
                    the evaluation. Plain saves elsewhere never do. First-time
                    sparse saves route through the two-choice modal instead of
                    stamping blind. */}
                {(() => {
                  const numbersSaved = !isDirty && savedStatus.tier2.complete;
                  return (
                    <>
                      <button
                        type="button"
                        className="auth-btn"
                        style={{ marginTop: 16, ...(numbersSaved && !saving ? { background: '#2ec486', color: 'white' } : null) }}
                        disabled={saving}
                        onClick={() => { void saveNumbers(); }}
                      >
                        {saving ? 'Saving...' : numbersSaved ? 'Saved ✓' : autosaveOn ? 'Finish Step 2 — unlock my evaluation' : 'Section complete — save my numbers'}
                      </button>
                      {/* One save (2026-12-27): the numbers save as they are
                          typed, and this button is the one that finishes the
                          step. The line under it says so, in the server's
                          words; a save that could not reach the server is said
                          in its place. */}
                      {autosaveOn && autosaveOffline ? (
                        <div role="status" style={{ fontSize: 12, color: 'var(--danger, #e5484d)', marginTop: 8, lineHeight: 1.5 }}>
                          Not saved yet. Check your connection.
                        </div>
                      ) : page?.evaluation.save_buttons_help && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8, lineHeight: 1.5 }}>
                          {page.evaluation.save_buttons_help}
                        </div>
                      )}
                    </>
                  );
                })()}
                </TierCard>

                {/* Tier 3 — Goals & Schedule (renamed from "Training
                    Context"; locked for non-subscribers) */}
                <TierCard
                  tierNumber={3}
                  title="AI Programming"
                  unlocks="Goals, schedule, equipment & anything the AI should know"
                  status={savedStatus.tier3}
                  expanded={t3Expanded}
                  onToggle={setT3Expanded}
                  locked={page?.step3.locked === true}
                  // Entitled, no evaluation yet, step 3 never filled: hold it.
                  // The program is built from the evaluation, so the order is
                  // eval → step 3 → Generate; before this the card stayed open
                  // and the Generate line sent people to step 3 first.
                  held={
                    page?.step3.held
                      ? (analysisLoading === 'profile' ? page.step3.held.running : page.step3.held.waiting)
                      : undefined
                  }
                  lockMessage="Requires AI Programming or All Access subscription"
                  lockSummary="Your training program, built from your evaluation."
                  lockPitch={
                    <div style={{ marginBottom: 12 }}>
                      <p style={{ fontWeight: 700, fontSize: 15, margin: 0, marginBottom: 6, color: 'var(--text)' }}>
                        {page?.step3.pitch?.title}
                      </p>
                      <p style={{ color: 'var(--text-dim)', fontSize: 13.5, lineHeight: 1.5, margin: 0 }}>
                        {page?.step3.pitch?.body}
                      </p>
                    </div>
                  }
                  onUpgrade={() => { track('upgrade_tapped', { plan: 'programming', from: 'step3' }); navigate('/checkout?plan=programming'); }}
                >
                  {/* One-time Tier-3 intro (founder, 2026-10-10): the how-to for
                      the section, mirroring the account-confirmation welcome.
                      Gates the contents until Got-it — the stamp lives on
                      athlete_profiles.t3_intro_seen_at (no backfill: existing
                      subscribers are exactly the under-filling population this
                      targets, so they see it once too). */}
                  {!t3IntroSeenAt ? (
                    <div style={{ padding: '2px 2px 0' }}>
                      <p style={{ fontWeight: 700, fontSize: 16, margin: '0 0 8px' }}>
                        You&apos;ve unlocked AI Programming.
                      </p>
                      <p style={{ color: 'var(--text-dim)', fontSize: 13.5, lineHeight: 1.55, margin: '0 0 14px' }}>
                        Make the program yours. The AI reads your numbers, not your mind —
                        so everything you enter here goes straight into your training.
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
                        <div style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>1 — Schedule.</strong>{' '}
                          Days per week, session length. The program is built to fit.
                        </div>
                        <div style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>2 — Equipment.</strong>{' '}
                          Uncheck what you don&apos;t have. We&apos;ll never program it.
                        </div>
                        <div style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>3 — Goals &amp; preferences.</strong>{' '}
                          This is the big one. Treat this like talking to your coach — tell us as much as you can.
                        </div>
                      </div>
                      <ul style={{ margin: '0 0 14px', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <li style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>Upcoming events?</strong>{' '}
                          The Open, Masters semis, a Hyrox, a weightlifting competition? Tell us what and when.
                        </li>
                        <li style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>Targets?</strong>{' '}
                          Higher Oly total? Fewer breaks on long metcons? Muscle-ups under fatigue? A 2k row PR?
                        </li>
                        <li style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                          <strong style={{ color: 'var(--text)' }}>Preferences?</strong>{' '}
                          Love snatching, hate running? Say so — the best program is the one you&apos;re excited to do.
                        </li>
                      </ul>
                      <p style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--text-dim)', margin: '0 0 16px' }}>
                        More specific goals = more personalized training.
                      </p>
                      <button
                        type="button"
                        className="auth-btn"
                        onClick={() => { void markT3IntroSeen(); }}
                      >
                        Got it — let&apos;s set it up
                      </button>
                    </div>
                  ) : (
                  <>
                  {/* The fun-part pitch is gone (2026-10-11): the one-time
                      Tier-3 intro above now does the orientation once, at the
                      right moment — repeating it on every visit was noise.
                      The locked-state lockPitch (non-subscribers) stays. */}
                  {/* Card 1 — YOUR SCHEDULE. Collapsible like its siblings
                      (founder, 2026-10-12: all three cards arrive collapsed —
                      a checklist of three quiet rows, grey prompt → green ✓).
                      The done line echoes the saved answer so a returning
                      athlete reads it without opening. */}
                  <div className="settings-card" style={T3_CARD}>
                    <button
                      type="button"
                      onClick={() => setSchedExpanded(v => !v)}
                      aria-expanded={schedExpanded}
                      style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 0, margin: 0, background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
                    >
                      <div>
                        <div style={{ ...CTA_KICKER, marginBottom: 4 }}>Your Schedule</div>
                        {/* Status line is the CLOSED state's summary — an open
                            card shows its content, not a duplicate headline
                            (founder, 2026-10-12: "says it twice"). */}
                        {/* Green only when the typed values are the SAVED values —
                            a touched-but-unsaved card says so (2026-10-13). */}
                        {!schedExpanded && (() => {
                          const inSync = savedSched.days !== '' && savedSched.days === daysPerWeek && savedSched.len === sessionLengthMinutes;
                          return daysPerWeek ? (
                            <div style={{ fontSize: 14, color: inSync ? '#2ec486' : 'var(--text-dim)', fontWeight: 600 }}>
                              {inSync ? '✓ ' : ''}{daysPerWeek} days · {sessionLengthMinutes} min{inSync ? '' : ' — unsaved'}
                            </div>
                          ) : (
                            <div style={{ fontSize: 14, color: 'var(--text-dim)', fontWeight: 600 }}>
                              Days per week and session length
                            </div>
                          );
                        })()}
                      </div>
                      <span style={{ fontSize: 14, color: 'var(--text-dim)', flex: 'none' }}>{schedExpanded ? '▲' : '▼'}</span>
                    </button>
                    {schedExpanded && (<div style={{ marginTop: 16 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>How many days a week can you train?</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                      <input
                        className="lift-input"
                        type="number"
                        min="2"
                        max="6"
                        placeholder="—"
                        aria-label="Days per week"
                        step="1"
                        value={daysPerWeek}
                        onChange={e => { setDaysPerWeek(e.target.value); markDirty(); }}
                        aria-invalid={daysCheck.error ? true : undefined}
                        style={{
                          width: 92, textAlign: 'center', fontSize: 18, fontWeight: 600, fontVariantNumeric: 'tabular-nums',
                          ...(daysCheck.error ? { borderColor: '#e5484d' } : {}),
                        }}
                      />
                      <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>2–6 days. Your program is built to fit.</span>
                    </div>
                    {/* Only a whole number 2 to 6 (or blank) can be saved
                        (2026-11-23): the min/max attributes never stopped a
                        typed 1, 7 or 12, which saved as typed while the
                        program was built for 2 to 6. */}
                    {daysCheck.error && (
                      <div role="alert" style={{ fontSize: 12.5, color: '#e5484d', marginTop: 6 }}>{daysCheck.error}</div>
                    )}

                    {/* Session time budget (reinstated 2026-08-31, reversing the
                        Aug duration ruling): optional slider, 30–120 in 15-min
                        steps. An untouched slider SAVES the 60 it shows (founder,
                        2026-11-23): what the screen says is what is stored.
                        Applies from the next written week. */}
                    <div style={{ fontSize: 14, fontWeight: 700, margin: '18px 0 10px' }}>About how long can you train per session?</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                      <input
                        type="range"
                        min={30}
                        max={120}
                        step={15}
                        aria-label="Session length in minutes"
                        value={parseInt(sessionLengthMinutes, 10)}
                        onChange={e => { setSessionLengthMinutes(e.target.value); markDirty(); }}
                        style={{ flex: 1, maxWidth: 260, accentColor: 'var(--accent)' }}
                      />
                      <span style={{ fontSize: 15, fontWeight: 600, fontVariantNumeric: 'tabular-nums', minWidth: 110 }}>
                        {`${sessionLengthMinutes} min`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="auth-btn"
                      disabled={saving}
                      onClick={async () => {
                        setSaveNote(null);
                        // The schedule is not saved without days per week: the server
                        // refuses it and says so (owner, 2026-12-19, D108).
                        if (!(await saveProfile({ section: 'schedule' }))) return;
                        setSchedExpanded(false);
                      }}
                      style={{ marginTop: 16, padding: '8px 16px', fontSize: 13 }}
                    >
                      {saving ? 'Saving…' : 'Save'}
                    </button>
                    {saveNote?.at === 'sched' && <div role="status" className="save-note" style={{ marginTop: 10, fontSize: 13, color: 'var(--text-dim)' }}>{saveNote.text}</div>}
                    </div>)}
                  </div>

                  {/* Card 2 — YOUR EQUIPMENT: a required one-time review. The
                      record persists empty until the athlete saves it, which
                      keeps T3 incomplete — no programs against equipment
                      nobody confirmed. Header: grey prompt → green done (the
                      amber demand went 2026-10-12 — required-ness is already
                      enforced by the step badge and the Generate gate, and
                      three matching rows read as the checklist they are). */}
                  {saveEffect.schedule.length > 0 && (
                    <div role="status" style={{ margin: '8px 2px 0', padding: '10px 14px', border: '1px solid var(--border)', borderRadius: 10, fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                      <strong style={{ color: 'var(--text)' }}>Saved.</strong>{' '}
                      {saveEffect.schedule.join(' ')}
                    </div>
                  )}
                  <div className="settings-card" style={{ ...T3_CARD, marginTop: 16 }}>
                    <button
                      type="button"
                      onClick={() => setEquipExpanded(v => !v)}
                      aria-expanded={equipExpanded}
                      style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 0, margin: 0, background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
                    >
                      <div>
                        <div style={{ ...CTA_KICKER, marginBottom: 4 }}>Your Equipment</div>
                        {!equipExpanded && (equipmentReviewed ? (
                          <div style={{ fontSize: 14, color: '#2ec486', fontWeight: 600 }}>✓ Equipment reviewed</div>
                        ) : (
                          <div style={{ fontSize: 14, color: 'var(--text-dim)', fontWeight: 600 }}>
                            Uncheck anything you don&apos;t have
                          </div>
                        ))}
                      </div>
                      <span style={{ fontSize: 14, color: 'var(--text-dim)', flex: 'none' }}>{equipExpanded ? '▲' : '▼'}</span>
                    </button>
                    {equipExpanded && (
                      <div style={{ marginTop: 16 }}>
                        <p className="athlete-card-subtitle">Uncheck anything you don't have. We'll never program it.</p>
                        {EQUIPMENT_GROUPS.map(group => (
                          <div key={group.title} style={{ marginBottom: 20 }}>
                            <h3 style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.8px', color: 'var(--accent)', marginBottom: 10 }}>{group.title}</h3>
                            <div className="skill-list">
                              {group.items.map(item => (
                                <label
                                  key={item.key}
                                  className="skill-row"
                                  style={{ cursor: 'pointer', userSelect: 'none' }}
                                >
                                  <span className="skill-name">{item.label}</span>
                                  <input
                                    type="checkbox"
                                    checked={equipment[item.key] ?? true}
                                    onChange={e => {
                                      // Materialize the FULL map on any touch so a
                                      // save never persists a partial (= lying) record.
                                      setEquipment(prev => ({ ...materializeEquipment(prev), [item.key]: e.target.checked }));
                                      markDirty();
                                    }}
                                    style={{ width: 18, height: 18, accentColor: 'var(--accent)', cursor: 'pointer' }}
                                  />
                                </label>
                              ))}
                            </div>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="auth-btn"
                          disabled={saving}
                          onClick={async () => {
                            const full = materializeEquipment(equipment);
                            setEquipment(full);
                            const ok = await saveProfile({ equipment: full });
                            if (ok) setEquipExpanded(false);
                          }}
                          style={{ padding: '8px 16px', fontSize: 13 }}
                        >
                          {saving ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Card 3 — YOUR COACH: ALL the free-text / voice. One
                      "Save & analyze" persists goals/injuries (via the full
                      profile save) AND runs the intake extraction. */}
                  {saveEffect.equipment.length > 0 && (
                    <div role="status" style={{ margin: '8px 2px 0', padding: '10px 14px', border: '1px solid var(--border)', borderRadius: 10, fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                      <strong style={{ color: 'var(--text)' }}>Saved.</strong>{' '}
                      {saveEffect.equipment.join(' ')}
                    </div>
                  )}
                  <div className="settings-card" style={{ ...T3_CARD, marginTop: 16 }}>
                    <button
                      type="button"
                      onClick={() => setCoachExpanded(v => !v)}
                      aria-expanded={coachExpanded}
                      style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 0, margin: 0, background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
                    >
                      <div>
                        <div style={{ ...CTA_KICKER, marginBottom: 4 }}>Your Goals</div>
                        {!coachExpanded && (() => {
                          const inSync = savedGoal.trim() !== '' && savedGoal === goal;
                          return goal.trim() ? (
                            <div style={{ fontSize: 14, color: inSync ? '#2ec486' : 'var(--text-dim)', fontWeight: 600 }}>
                              {inSync ? '✓ Goal set' : 'Goal entered — unsaved'}
                            </div>
                          ) : (
                            <div style={{ fontSize: 14, color: 'var(--text-dim)', fontWeight: 600 }}>
                              Tell us what you&apos;re working toward
                            </div>
                          );
                        })()}
                      </div>
                      <span style={{ fontSize: 14, color: 'var(--text-dim)', flex: 'none' }}>{coachExpanded ? '▲' : '▼'}</span>
                    </button>
                    {coachExpanded && (<div style={{ marginTop: 16 }}>
                    <p className="athlete-card-subtitle" style={{ marginBottom: 16 }}>You can tap the microphone and just talk.</p>

                    <div style={{ marginBottom: 18 }} ref={goalBoxRef}>
                      <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 3 }}>
                        What are you working toward? <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>(required)</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
                        Be specific.
                        {!hasGeneratedProgram && (
                          <> A competition or event coming up — name it, with the date. What does
                          success look like in 3 months?</>
                        )}
                        {/* Goals only here — preferences (loves/hates, background)
                            live in the Anything-else box (founder, 2026-10-12:
                            the required box is for targets; "the AI needs the
                            goals more than anything else"). */}
                        <span style={{ display: 'block', marginTop: 4, color: 'var(--text-dim)' }}>
                          e.g. &ldquo;Qualify for Masters semis — May 2027&rdquo; &middot; &ldquo;First bar
                          muscle-up by spring&rdquo; &middot; &ldquo;Sub-20 5k without losing my squat&rdquo; &middot;{' '}
                          &ldquo;Higher Olympic lifting total&rdquo; — if you&apos;re training for it, tell us!
                        </span>
                        {/* ONE GOAL across the app (founder, 2026-11-10/11): an
                            All Access athlete sets it here and the Engine reads
                            the same text — say so, so they don't expect to be
                            asked twice. */}
                        {hasFeature('engine') && (
                          <span style={{ display: 'block', marginTop: 6, color: 'var(--text-dim)' }}>
                            Your goal also sets up your Engine — one goal, both programs.
                          </span>
                        )}
                      </div>
                      <textarea
                        className="lift-input"
                        rows={3}
                        // Was 500 (2026-11-23): the coach's additions are appended
                        // with no total cap, and past 500 the box stopped
                        // accepting typing. Same limit the coach and Engine read to.
                        maxLength={GOAL_BOX_MAX_CHARS}
                        value={goal}
                        onChange={e => { setGoal(e.target.value); markDirty(); }}
                        onFocus={() => setT3FocusedBox('goal')}
                        onBlur={() => setT3FocusedBox(f => (f === 'goal' ? null : f))}
                        style={{
                          width: '100%', resize: 'vertical', fontFamily: 'inherit', textAlign: 'left',
                          // The page's one accent element: red border while the
                          // required box is empty, settles to neutral once filled.
                          ...(goal.trim() === '' ? { borderColor: 'var(--accent)' } : {}),
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 5 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#2ec486' }}>
                          {goal.trim() ? <><span style={{ width: 7, height: 7, borderRadius: '50%', background: '#2ec486', flex: 'none' }} />Got it — your program builds around this</> : null}
                        </span>
                        <span style={t3CounterStyle(goal.length, t3FocusedBox === 'goal' || goal.length > 0, GOAL_BOX_MAX_CHARS)}>{goal.length} / {GOAL_BOX_MAX_CHARS}</span>
                      </div>
                    </div>

                    <div style={{ marginBottom: 18 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 3 }}>
                        Any injuries or exercises we should avoid? <span style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: 12 }}>(optional)</span>
                      </div>
                      {/* Deliberately a PREFERENCE, not a health question (founder decision
                          2026-07-12, supersedes the 3.1 consent line): we never ask WHY, so the
                          field solicits no Art. 9 health data and needs no consent notice. If a
                          user volunteers a reason anyway, it stays in this raw field only — the
                          parser emits movement names, never reasons. */}
                      <textarea
                        className="lift-input"
                        rows={2}
                        maxLength={500}
                        value={injuriesConstraints}
                        onChange={e => { setInjuriesConstraints(e.target.value); markDirty(); }}
                        onFocus={() => setT3FocusedBox('injuries')}
                        onBlur={() => setT3FocusedBox(f => (f === 'injuries' ? null : f))}
                        style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', textAlign: 'left' }}
                      />
                      <div style={{ ...t3CounterStyle(injuriesConstraints.length, t3FocusedBox === 'injuries' || injuriesConstraints.length > 0), marginTop: 4 }}>
                        {injuriesConstraints.length} / 500
                      </div>
                    </div>

                    {INTAKE_QUESTIONS.map(q => (
                      <div key={q.key} style={{ marginBottom: 16 }}>
                        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 3 }}>
                          {q.label} <span style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: 12 }}>(optional)</span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>{q.helper}</div>
                        <textarea
                          className="lift-input"
                          rows={2}
                          maxLength={500}
                          value={intakeAnswers[q.key] ?? ''}
                          onChange={e => { setIntakeAnswers(prev => ({ ...prev, [q.key]: e.target.value })); }}
                          onFocus={() => setT3FocusedBox(q.key)}
                          onBlur={() => setT3FocusedBox(f => (f === q.key ? null : f))}
                          style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', textAlign: 'left' }}
                        />
                        <div style={{ ...t3CounterStyle((intakeAnswers[q.key] ?? '').length, t3FocusedBox === q.key || (intakeAnswers[q.key] ?? '').length > 0), marginTop: 4 }}>
                          {(intakeAnswers[q.key] ?? '').length} / 500
                        </div>
                      </div>
                    ))}
                    {/* The card's save (founder, 2026-10-13: one save per
                        stage, labeled plainly). Full profile save + intake
                        extraction; success collapses the card. */}
                    <button
                      type="button"
                      className="auth-btn"
                      onClick={saveIntake}
                      disabled={intakeSaving}
                      style={{ padding: '8px 16px', fontSize: 13 }}
                    >
                      {intakeSaving ? 'Saving…' : 'Save'}
                    </button>
                    {intakeError && <div className="auth-error" style={{ display: 'block', marginTop: 12 }}>{intakeError}</div>}
                    {saveNote?.at === 'goal' && <div role="status" className="save-note" style={{ marginTop: 10, fontSize: 13, color: 'var(--text-dim)' }}>{saveNote.text}</div>}
                    </div>)}
                  </div>
                  {saveEffect.coach.length > 0 && (
                    <div role="status" style={{ margin: '8px 2px 0', padding: '10px 14px', border: '1px solid var(--border)', borderRadius: 10, fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                      <strong style={{ color: 'var(--text)' }}>Saved.</strong>{' '}
                      {saveEffect.coach.join(' ')}
                    </div>
                  )}
                  </>
                  )}
                </TierCard>

                {/* Competition History — an OPTIONAL add-on, NOT a tier (it doesn't
                    gate the eval or programmer and has no prerequisite). Sits AFTER the
                    profile tiers (2026-08 reorder): optional enrichment must not
                    read as step two of the eval funnel. The feature itself is the
                    /athletedata route. Public to ALL athletes via ATHLETEDATA_PUBLIC_TIER
                    (currently on); only admin-only if that flag is turned off. */}
                {/* 2026-10-08: compacted to a quiet row with an OUTLINED
                    button — Save Profile is the only red button on this
                    page, and optional enrichment must not out-shout it. */}
                {(isAdmin || ATHLETEDATA_PUBLIC_TIER) && (
                  <div className="settings-card" style={{ borderColor: competitionAthleteId ? '#2ec486' : undefined, display: 'flex', alignItems: 'center', gap: 14 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>
                        {competitionAthleteId
                          ? <>Linked: {competitionAthleteLabel ?? 'your competition profile'} <span style={{ color: '#2ec486' }}>✓</span></>
                          : 'Done the Open?'}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                        {competitionAthleteId
                          ? 'Your Open / Quarterfinals / Games history, a completion map, and throwbacks.'
                          : 'Link your history for a free year-by-year analysis.'}
                      </div>
                      {/* Second door, same vocabulary as Home's card: the
                          never-competed path lands in the workout explorer. */}
                      {!competitionAthleteId && (
                        <button
                          type="button"
                          onClick={() => navigate('/athletedata?browse=1')}
                          style={{ background: 'none', border: 'none', color: 'var(--accent)', fontFamily: 'inherit', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0, marginTop: 4, textAlign: 'left' }}
                        >
                          Never competed? Start your record →
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      style={{ flex: 'none', background: 'none', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 999, padding: '8px 14px', fontSize: 12.5, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer' }}
                      onClick={() => navigate('/athletedata')}
                    >
                      {competitionAthleteId ? 'View history →' : 'Link my history →'}
                    </button>
                  </div>
                )}

                {/* No page-bottom Save Profile: each section owns its save
                    (2026-10-08 — the stray green "Saved ✓" down here read as
                    a second, mysterious save). Tier 3 keeps Save & analyze. */}


                {/* Generate Program — first-time generation only, entitled users
                    only. Hidden once a program exists. Non-entitled users see
                    nothing here: the locked Tier 3 card above carries the pitch
                    and the upgrade route (2026-09-14 ruling — goals are mentioned
                    outside Tier 3 but only ever actionable inside it). */}
                {!hasGeneratedProgram && page?.generate.offered && (() => {
                  // What holds Generate back, and the words for it, are the
                  // server's answer (the server refuses the build as well).
                  const tierBlocked = page.generate.blocked_by === 'step3';
                  // First generation requires an evaluation (founder, 2026-10-09:
                  // "why would we let them?"). The eval is free, is the funnel's
                  // own hook, and persists the coach state this card previews —
                  // skipping it buys the athlete nothing and costs them the
                  // chance to see and correct the coach's read before tokens
                  // are spent. Client-side only; admins bypass for test flows.
                  // After an archive only an evaluation run since then counts —
                  // for admins too: the server refuses the build otherwise.
                  const evalMissing = page.generate.blocked_by === 'evaluation';
                  const disabled = generateLoading || tierBlocked || evalMissing;
                  // Evaluation first, then step 3 — the same order the cards
                  // enforce (step 3 is held until an evaluation exists).
                  const genTitle = page.generate.title ?? undefined;
                  // Ready = entitled, tier-complete, evaluated, not generating.
                  // The old surface2 styling made an ARMED button look dormant —
                  // ready now reads as the primary action it is.
                  const ready = !tierBlocked && !evalMissing && !generateLoading;
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {/* Last call (boarding call, not boarding pass review):
                          the first Generate press opens this instead of
                          generating. "No — I'm ready" starts the build itself
                          (2026-12-11): it used to only close this card, and
                          nothing said to press Generate again. No coach state shown — nothing to
                          inspect or re-request, just the final input door. */}
                      {lastCallOpen && (
                        <div className="settings-card" style={{ textAlign: 'left', borderColor: 'var(--accent)', background: 'var(--accent-glow)' }}>
                          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                            Anything else you want to tell us?
                          </div>
                          <p style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.55, margin: '0 0 14px' }}>
                            An event coming up, a movement you love or hate, a target — the AI builds
                            from whatever&apos;s in your goals right now. Last call before it runs.
                          </p>
                          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="auth-btn"
                              style={{ padding: '10px 18px', fontSize: 13, background: 'var(--surface2)', color: 'var(--text)', border: '1px solid var(--border)' }}
                              onClick={() => { setLastCallOpen(false); setLastCallDone(true); jumpToGoals(); }}
                            >
                              Add to my goals →
                            </button>
                            <button
                              type="button"
                              className="auth-btn"
                              style={{ padding: '10px 18px', fontSize: 13 }}
                              onClick={() => { setLastCallOpen(false); setLastCallDone(true); void handleGenerateProgram(); }}
                            >
                              No — I&apos;m ready
                            </button>
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        className="auth-btn"
                        style={{
                          background: ready ? 'var(--accent-glow)' : 'var(--surface2)',
                          color: ready ? 'var(--accent)' : 'var(--text)',
                          border: ready ? '1px solid var(--accent)' : undefined,
                          fontWeight: ready ? 700 : undefined,
                          opacity: (tierBlocked || evalMissing) ? 0.55 : undefined,
                          cursor: (tierBlocked || evalMissing) ? 'not-allowed' : undefined,
                        }}
                        onClick={(tierBlocked || evalMissing) ? undefined : () => {
                          if (!lastCallDone) {
                            setLastCallOpen(true);
                            return;
                          }
                          void handleGenerateProgram();
                        }}
                        disabled={disabled}
                        title={genTitle}
                      >
                        {generateLoading ? 'Generating...' : ready ? 'Generate Program →' : 'Generate Program'}
                      </button>
                      {generateNotice && !generateLoading && (
                        <div role="alert" style={{ fontSize: 13, fontWeight: 600, color: '#e5484d', lineHeight: 1.5 }}>
                          {generateNotice}
                        </div>
                      )}
                      {(ready || generateLoading) && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: -6 }}>
                          Generation takes a few minutes — your full month, warm-ups to cool-downs.
                        </span>
                      )}
                      {(() => {
                        // Review the profile before the first build (2026-11-24).
                        const reminder = ready ? page.generate.reminder : null;
                        return reminder ? (
                          <span style={{ fontSize: 12, color: 'var(--text)', marginTop: -2, lineHeight: 1.5 }}>
                            {reminder}
                          </span>
                        ) : null;
                      })()}
                      {ready && !goal.trim() && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: -6 }}>
                          No goal set — add one in Step 3 above and the program builds toward it.
                        </span>
                      )}
                      {tierBlocked && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: -6 }}>
                          Complete Step 3 to Generate.
                        </span>
                      )}
                      {!tierBlocked && evalMissing && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: -6 }}>
                          {isReturner
                            ? 'Run a new evaluation first. Your earlier program is kept under Archived programs.'
                            : 'Run your free evaluation first.'}
                        </span>
                      )}
                    </div>
                  );
                })()}

                {/* Escape hatch (2026-10-08): on desktop the tab bar doesn't
                    render, so without this the page reads as a room with no
                    door. Below Generate (founder, 2026-10-11): the primary
                    action outranks the exit. */}
                <button
                  type="button"
                  className="settings-card"
                  style={{ textAlign: 'center', cursor: 'pointer', padding: '13px 0', fontSize: 14, fontWeight: 600, color: 'var(--text)' }}
                  onClick={() => navigate('/')}
                >
                  ← Back to Home
                </button>

                {/* Month in review: each finished month of the program and of
                    the Engine opens its own review. A month with nothing
                    logged has none, so it is not listed. */}
                {(reviewList.program.length > 0 || reviewList.engine.length > 0) && (
                  <CollapsibleSection title="Month in review">
                    <p className="athlete-card-subtitle" style={{ marginBottom: 12 }}>What you logged in each finished month.</p>
                    <div className="mr-list">
                      {reviewList.program.map((m) => (
                        <button key={`program-${m.month}`} type="button" className="mr-list-row" onClick={() => navigate(`/review/program/${m.month}`)}>
                          <b>Program · Month {m.month}</b>
                          <span>{reviewSpan(m.from, m.to)}</span>
                        </button>
                      ))}
                      {reviewList.engine.map((m) => (
                        <button key={`engine-${m.month}`} type="button" className="mr-list-row" onClick={() => navigate(`/review/engine/${m.month}`)}>
                          <b>Engine · Month {m.month}</b>
                          <span>{reviewSpan(m.from, m.to)}</span>
                        </button>
                      ))}
                    </div>
                  </CollapsibleSection>
                )}

                {/* AI Evaluation History — grouped by month */}
                {(evaluations.length > 0 || trainingEvaluations.length > 0 || nutritionEvaluations.length > 0) && (
                  <CollapsibleSection
                    title="AI Evaluation History"
                    expanded={evalHistoryOpen}
                    onToggle={setEvalHistoryOpen}
                    sectionRef={evalHistoryRef}
                  >
                  <p className="athlete-card-subtitle" style={{ marginBottom: 12 }}>Past AI evaluations grouped by month. Click a section to expand.</p>

                  {(() => {
                    // Group all evaluations by month_number
                    type EvalEntry = { id: string; analysis?: string; created_at: string; month_number?: number; profile_snapshot?: any };
                    // A returner's new program reuses month numbers the archived
                    // one already has, so months are grouped per program era:
                    // evaluations from before the archive never merge with (or
                    // hide behind) the new ones, and are labelled as earlier.
                    const byMonth = new Map<string, { m: number; earlier: boolean; date: string; profile?: EvalEntry; training?: EvalEntry; nutrition?: EvalEntry }>();

                    // Which evaluations are from before the archive: the server says.
                    const earlierIds = page?.evaluation.earlier_ids ?? [];
                    const ensureMonth = (m: number, created_at: string, id: string) => {
                      const earlier = earlierIds.includes(id);
                      const key = `${earlier ? 'earlier' : 'current'}:${m}`;
                      if (!byMonth.has(key)) byMonth.set(key, { m, earlier, date: created_at });
                      return byMonth.get(key)!;
                    };

                    // Queries return newest-first. Keep the first-seen row per
                    // month so the newest eval wins when multiple exist for the
                    // same month_number (admin re-runs, retries, etc.).
                    for (const ev of evaluations) {
                      const m = (ev as any).month_number || 1;
                      const month = ensureMonth(m, ev.created_at, ev.id);
                      if (!month.profile) month.profile = ev as EvalEntry;
                    }
                    for (const ev of trainingEvaluations) {
                      const m = (ev as any).month_number || 1;
                      const month = ensureMonth(m, ev.created_at, ev.id);
                      if (!month.training) month.training = ev as EvalEntry;
                    }
                    for (const ev of nutritionEvaluations) {
                      const m = (ev as any).month_number || 1;
                      const month = ensureMonth(m, ev.created_at, ev.id);
                      if (!month.nutrition) month.nutrition = ev as EvalEntry;
                    }

                    // Current program first, then the earlier one; newest month first in each.
                    const months = Array.from(byMonth.keys()).sort((a, b) => {
                      const ga = byMonth.get(a)!, gb = byMonth.get(b)!;
                      if (ga.earlier !== gb.earlier) return ga.earlier ? 1 : -1;
                      return gb.m - ga.m;
                    });

                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                        {months.map(key => {
                          const group = byMonth.get(key)!;
                          return (
                            <div key={key}>
                              <h3 style={{ fontSize: 13, fontWeight: 700, color: group.earlier ? 'var(--text-dim)' : 'var(--accent)', marginBottom: 10 }}>
                                Month {group.m} — {formatDate(group.date)}{group.earlier ? ' · Earlier program' : ''}
                              </h3>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                {(['profile', 'training', 'nutrition'] as const).map(kind => {
                                  const ev = group[kind];
                                  if (!ev) return null;
                                  const label = kind === 'profile' ? 'Profile Evaluation' : kind === 'training' ? 'Training Review' : 'Nutrition Review';
                                  const isExpanded = expandedEvalId === ev.id;
                                  const structured = kind === 'profile' ? (ev as Evaluation).structured_evaluation : null;
                                  return (
                                    <div key={ev.id} style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                                      <button
                                        type="button"
                                        onClick={() => { if (!isExpanded && kind === 'profile') markEvalSeen(ev.id); setExpandedEvalId(isExpanded ? null : ev.id); }}
                                        style={{
                                          width: '100%',
                                          display: 'flex',
                                          justifyContent: 'space-between',
                                          alignItems: 'center',
                                          padding: '12px 16px',
                                          background: 'var(--bg)',
                                          border: 'none',
                                          color: 'var(--text)',
                                          cursor: 'pointer',
                                          fontFamily: 'inherit',
                                          fontSize: 14,
                                        }}
                                      >
                                        <span style={{ fontWeight: 600 }}>{label}</span>
                                        <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{isExpanded ? '▲' : '▼'}</span>
                                      </button>
                                      {isExpanded && (structured || ev.analysis) && (
                                        <div style={{ padding: '16px', borderTop: '1px solid var(--border)' }}>
                                          {structured ? (
                                            <StructuredEvalView
                                              e={normalizeEvaluation(structured)}
                                              onUpgrade={!isAdmin && !hasFeature('programming') ? upgradeFromEvaluation : undefined}
                                              hasEngine={hasFeature('engine')}
                                            />
                                          ) : (
                                            <div className="workout-review-section" style={{ marginTop: 0 }}>
                                              <div className="workout-review-content" dangerouslySetInnerHTML={{ __html: formatMarkdown(ev.analysis!) }} />
                                              <EvalUpgradeCta
                                                onUpgrade={!isAdmin && !hasFeature('programming') ? upgradeFromEvaluation : undefined}
                                                hasEngine={hasFeature('engine')}
                                              />
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                                {/* What this month is built around: the planner's own
                                    words to the member. Shown under the month it was
                                    written for. */}
                                {!group.earlier && monthSummary && group.m === monthSummary.month && (
                                  <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                                    <button
                                      type="button"
                                      onClick={() => setCyclePlanOpen(o => !o)}
                                      style={{
                                        width: '100%',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        padding: '12px 16px',
                                        background: 'var(--bg)',
                                        border: 'none',
                                        color: 'var(--text)',
                                        cursor: 'pointer',
                                        fontFamily: 'inherit',
                                        fontSize: 14,
                                      }}
                                    >
                                      <span style={{ fontWeight: 600 }}>What this month is built around</span>
                                      <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{cyclePlanOpen ? '▲' : '▼'}</span>
                                    </button>
                                    {cyclePlanOpen && (
                                      <div style={{ padding: '16px', borderTop: '1px solid var(--border)' }}>
                                        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: 'var(--text-dim)', whiteSpace: 'pre-line' }}>
                                          {monthSummary.text}
                                        </p>
                                        <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 12, lineHeight: 1.6 }}>
                                          Want to adjust a day? Open it and ask the AI Coach there — it can
                                          rewrite a block with you. Bigger changes go through your human coach.
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                  </CollapsibleSection>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

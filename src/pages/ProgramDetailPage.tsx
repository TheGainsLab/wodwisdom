import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { type SavedBlock, TRAINED_LOG_STATUSES, trainedDayLogs } from '../../supabase/functions/_shared/day-trained-rule.ts';
import { useEntitlements } from '../hooks/useEntitlements';
import { useMovementVocab, matchMovements } from '../lib/movementVocab';
import { GainsName } from '../components/GainsLogo';
import Nav from '../components/Nav';
import CoachNotesBox from '../components/CoachNotesBox';
import { loadCoachNotes, type CoachNote } from '../lib/coachNotes';
import WorkoutBlocksDisplay, { BlockContent } from '../components/WorkoutBlocksDisplay';
import { BlockCoachingBody, coachingForBlockType, formatReviewMarkdown, CHEVRON_DOWN, type ReviewBlock } from '../components/reviewCoaching';
import { useWorkoutReview } from '../lib/useWorkoutReview';
import { coachNotesWeeks, weekArrivalText } from '../lib/weekSchedule';
import { loadStimulusNotes } from '../lib/stimulusNotes';
import { noteReadBy } from '../../supabase/functions/_shared/note-readers.ts';
import { UNCOUNTED_BLOCK_TYPES_FILTER } from '../../supabase/functions/_shared/day-block-count.ts';
import { loggedHead, loggedLines, benchmarkLine, loggedOneLine } from '../lib/loggedBlockSummary';
import BlockLog, { type DayLogController, type SavedBlockSnapshot, loggedMovementNames, blockFullyLogged, isLoggableBlock, isRowLoggerBlock } from '../components/blockLog';
import { formatArchiveDate } from '../lib/programArchive';
import { nextProgramDay } from '../lib/nextProgramDay';
import { formatMovementName } from '../lib/movementName';

interface ProgramBlock {
  id: string;
  program_workout_id: string;
  block_type: string;
  block_order: number;
  block_text: string;
}

interface ProgramWorkout {
  id: string;
  week_num: number;
  day_num: number;
  workout_text: string;
  sort_order: number;
  day_type?: string | null;
  month_number?: number | null;
  /** 'outline' = the skeleton's shape only, written when the previous week is
   *  trained (a log on every day) or 7 days per week have passed since the
   *  month was built (weekly Programming); 'written' = blocks exist. */
  status?: 'written' | 'outline' | null;
}

/** One skeleton day, for rendering an outline row (weekly Programming). */
interface SkeletonDayOutline {
  block_types?: string[];
  primary_lift?: string;
  metcon_focus?: string;
  skill_focus?: string;
  day_intent?: string;
}
interface MonthSkeletonRow {
  month_number: number;
  /** When the month was built: the weekly clock starts here. */
  created_at?: string | null;
  skeleton: { weeks?: Array<{ week_num: number; focus?: string; days?: Array<SkeletonDayOutline & { day_num: number }> }> };
}

// v3 structured data shapes — fetched from program_blocks_v2 +
// program_movements_v2 when programs.program_version === 'v3'.
export interface ProgramMovementV2 {
  id: string;
  block_id: string;
  movement: string;
  sets: number | null;
  reps: number | null;
  rep_scheme: number[] | null;
  calories: number | null;
  cal_scheme: number[] | null;
  max_effort: boolean | null;
  weight: number | null;
  weight_unit: string | null;
  rpe: number | null;
  time_seconds: number | null;
  distance: number | null;
  distance_scheme: number[] | null;
  distance_unit: string | null;
  scaling_note: string | null;
  target_pct_1rm: number | null;
  sort_order: number;
  /** Which profile lift or skill the movement counts toward. Set by the AI
   *  that wrote the movement; null until one has answered. */
  counts_toward?: string | null;
}

/**
 * What is saved when a member types a new name for a movement: the name as
 * typed, and the tag cleared. The tag was the AI's answer for the OLD name
 * (a squat renamed to a push-up must not go on counting as a squat). The
 * tagging function fills the empty tag for the new name (label-movements,
 * called each hour by weekly-programming-cron). The one place a rename is
 * saved from, for the day page and the program page alike.
 */
export function renamedTo(name: string): Pick<ProgramMovementV2, 'movement' | 'counts_toward'> {
  return { movement: name, counts_toward: null };
}

/** Typed workout format (program_blocks_v2.scheme_format) — only the
 *  fields the frontend consumes. Null on ingested/legacy blocks. */
export interface SchemeFormatV2 {
  format: string;
  minutes?: number | null;
  rounds?: number | null;
  stations?: number[][] | null;
}

export interface ProgramBlockV2 {
  id: string;
  program_workout_id: string;
  block_type: string;
  block_label: string | null;
  block_scheme: string | null;
  scheme_format?: SchemeFormatV2 | null;
  time_cap_seconds: number | null;
  block_notes: string | null;
  /** A composed metcon's purpose and pacing, written for the athlete. */
  stimulus_note?: string | null;
  sort_order: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expected_benchmark: any | null;
  movements: ProgramMovementV2[];
}

// AI Edit proposal shape (BlockPrescription, as the chat's block changes emit it).
export interface BlockProposalMovement {
  movement: string;
  sets?: number | null;
  reps?: number | null;
  rep_scheme?: number[] | null;
  weight?: number | null;
  weight_unit?: string | null;
  rpe?: number | null;
  time_seconds?: number | null;
  distance?: number | null;
  distance_unit?: string | null;
  scaling_note?: string | null;
  target_pct_1rm?: number | null;
  cardio_modality?: string | null;
  calories?: number | null;
  cal_scheme?: number[] | null;
  distance_scheme?: number[] | null;
  max_effort?: boolean | null;
}
export interface BlockProposal {
  block_type: string;
  block_label?: string | null;
  block_scheme?: string | null;
  time_cap_seconds?: number | null;
  block_notes?: string | null;
  cardio_modality?: string | null;
  movements: BlockProposalMovement[];
}

/** Mirror save-program-v3's reconcileReps: rep_scheme present → reps = sum.
 *  A one-element scheme next to sets>1 collapses to plain reps (the shape
 *  that under-logged Rx); a lone element without sets stays — metcon
 *  convention uses [10] for one AMRAP round. */
export function reconcileReps(
  reps: number | null | undefined,
  repScheme: number[] | null | undefined,
  sets?: number | null,
): { reps: number | null; rep_scheme: number[] | null } {
  if (!Array.isArray(repScheme) || repScheme.length === 0) {
    return { reps: reps ?? null, rep_scheme: null };
  }
  const cleaned = repScheme.filter((n) => Number.isFinite(n) && n > 0 && n <= 1000);
  if (cleaned.length === 0) return { reps: reps ?? null, rep_scheme: null };
  if (cleaned.length === 1 && typeof sets === 'number' && sets > 1) {
    return { reps: cleaned[0], rep_scheme: null };
  }
  return { reps: cleaned.reduce((a, b) => a + b, 0), rep_scheme: cleaned };
}

const DAY_TYPE_LABELS: Record<string, string> = {
  strength: 'Strength Day',
  metcon: 'Metcon Day',
  fitness: 'Fitness Day',
  skill: 'Skill Day',
  recovery: 'Recovery Day',
};

const SUMMARY_LABELS = ['skills', 'strength', 'metcon', 'accessory'] as const;

const DISPLAY_LABELS: Record<string, string> = {
  skills: 'Skill',
  strength: 'Strength',
  metcon: 'Conditioning',
  accessory: 'Accessory',
};

interface SummaryLine { label: string; text: string }

/** Extract structured summary lines from workout text. */
function workoutSummaryLines(text: string): SummaryLine[] {
  if (!text?.trim()) return [];
  const lower = text.toLowerCase();
  const allLabels = ['warm-up', 'skills', 'strength', 'metcon', 'cool down', 'accessory', 'mobility'];
  const lines: SummaryLine[] = [];

  for (const label of SUMMARY_LABELS) {
    const needle = label + ':';
    const start = lower.indexOf(needle);
    if (start < 0) continue;
    const contentStart = start + needle.length;
    let end = text.length;
    for (const other of allLabels) {
      const otherNeedle = other + ':';
      const idx = lower.indexOf(otherNeedle, contentStart);
      if (idx >= 0 && idx < end) end = idx;
    }
    const content = text.slice(contentStart, end).trim();
    const firstLine = content.split('\n')[0].trim();
    if (firstLine) {
      lines.push({
        label: DISPLAY_LABELS[label] || label,
        text: firstLine.length > 40 ? firstLine.slice(0, 38) + '…' : firstLine,
      });
    }
  }

  return lines;
}

/**
 * Run an `.in(...)` query across id batches concurrently and flatten the rows.
 *
 * Batches of 100 keep the PostgREST query string under URL length limits. They
 * used to be awaited one at a time, which serialized each stage of the program
 * load internally, on top of the stages already being serialized against each
 * other. Batching is a transport constraint, not an ordering requirement.
 */
async function fetchInBatches<T>(
  ids: string[],
  run: (batch: string[]) => PromiseLike<{ data: T[] | null }>,
): Promise<T[]> {
  if (!ids.length) return [];
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
  const results = await Promise.all(batches.map(run));
  return results.flatMap(r => r.data ?? []);
}

export default function ProgramDetailPage({ session }: { session: Session }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const monthFilter = searchParams.get('month') ? parseInt(searchParams.get('month')!, 10) : null;
  const { isAdmin, hasFeature, hasEngineAccess } = useEntitlements(session.user.id);
  // Who reads a "tell your coach" note, for THIS member (note-readers.ts):
  // the Engine reads notes only with AI Sequencing on.
  const [aiSequencing, setAiSequencing] = useState(false);
  useEffect(() => {
    supabase.from('athlete_profiles').select('engine_ai_sequencing').eq('user_id', session.user.id).maybeSingle()
      .then(({ data }) => setAiSequencing(data?.engine_ai_sequencing === true), () => {});
  }, [session.user.id]);
  const notesReadBy = noteReadBy({ hasProgramming: true, hasEngine: hasEngineAccess || hasFeature('engine'), aiSequencing });
  // "Tell your coach" notes (founder, 2026-11-12): written under a week's
  // days, surfaced in the collapsed row and a one-line summary up top.
  const [coachNotes, setCoachNotes] = useState<CoachNote[]>([]);
  const [monthSkeletons, setMonthSkeletons] = useState<MonthSkeletonRow[]>([]);
  const skeletonDay = (w: ProgramWorkout): (SkeletonDayOutline & { weekFocus?: string }) | null => {
    const m = monthSkeletons.find((r) => r.month_number === (w.month_number ?? 1));
    const wk = m?.skeleton?.weeks?.find((x) => x.week_num === w.week_num);
    const d = wk?.days?.find((x) => x.day_num === w.day_num);
    return d ? { ...d, weekFocus: wk?.focus } : null;
  };
  const OUTLINE_LABEL: Record<string, string> = { strength: 'Strength', skills: 'Skills', accessory: 'Accessory', metcon: 'Metcon', cardio: 'Cardio', warmup: 'Warm-up', cooldown: 'Cool-down', other: 'Other' };
  const [notesOpen, setNotesOpen] = useState(false);
  useEffect(() => {
    loadCoachNotes().then(setCoachNotes).catch(() => {});
  }, [session.user.id]);
  const [program, setProgram] = useState<{
    id: string;
    name: string;
    source?: string;
    generated_months?: number;
    program_version?: string;
    month_plan?: unknown;
    weekly_mode?: boolean | null;
    archived_at?: string | null;
  } | null>(null);
  // Archived program (2026-11-21): kept to look back on, view only. Nothing
  // on this page that logs, edits, schedules or builds is offered — the
  // server refuses those anyway; this is about not showing dead buttons.
  const archived = !!program?.archived_at;
  const [allWorkouts, setAllWorkouts] = useState<ProgramWorkout[]>([]);
  // DECLARED HERE, ABOVE arrivalFor (2026-11-25): arrivalFor reads it and is
  // called straight away for the banner. It was declared further down, so
  // every program with an unwritten week crashed the page with "Cannot
  // access before initialization" from the 2026-11-24 release until this fix.
  // The week a running week job is writing, so its row can say "Being
  // written now" instead of looking like it is still waiting (2026-11-24).
  const [writingWeek, setWritingWeek] = useState<{ month: number; week: number } | null>(null);
  // When an unwritten week arrives, in the one wording used by the banner,
  // the week headers and the day rows (src/lib/weekSchedule.ts).
  const arrivalFor = (month: number, weekInMonth: number): string => {
    const lowestOutline = Math.min(...allWorkouts
      .filter((w) => (w.month_number ?? 1) === month && w.status === 'outline')
      .map((w) => w.week_num));
    return weekArrivalText({
      monthStartedAt: monthSkeletons.find((r) => r.month_number === month)?.created_at ?? null,
      weekInMonth,
      previousWeekLabel: (month - 1) * 4 + weekInMonth - 1,
      isNext: weekInMonth === lowestOutline,
      beingWritten: writingWeek?.month === month && writingWeek.week === weekInMonth,
    });
  };
  // The next week to be written: the lowest unwritten week of the earliest month that has one.
  const nextArrival = (() => {
    const outline = allWorkouts.filter((w) => w.status === 'outline');
    if (outline.length === 0) return null;
    const month = Math.min(...outline.map((w) => w.month_number ?? 1));
    const week = Math.min(...outline.filter((w) => (w.month_number ?? 1) === month).map((w) => w.week_num));
    return arrivalFor(month, week);
  })();
  const [completedWorkoutIds, setCompletedWorkoutIds] = useState<Set<string>>(new Set());
  // Days trained, by the shared day-trained rule (logged work, finished or
  // not). Drives the Progress count only; the per-day Done badges still use
  // completedWorkoutIds.
  const [trainedWorkoutIds, setTrainedWorkoutIds] = useState<Set<string>>(new Set());
  const [inProgressWorkouts, setInProgressWorkouts] = useState<Map<string, { logId: string; savedCount: number; totalBlocks: number }>>(new Map());
  // The weeks that carry an open "tell your coach" box: the latest written
  // week, and the earliest written week that still has a day not done (see
  // coachNotesWeeks). "Done" is the page's own rule for a finished day.
  const notesWeeks = coachNotesWeeks(allWorkouts.map((w) => {
    const ip = inProgressWorkouts.get(w.id);
    return {
      month_number: w.month_number, week_num: w.week_num, status: w.status,
      done: completedWorkoutIds.has(w.id) || (!!ip && ip.totalBlocks > 0 && ip.savedCount >= ip.totalBlocks),
    };
  }));
  const [workoutBlocks, setWorkoutBlocks] = useState<Map<string, ProgramBlock[]>>(new Map());
  // v3-only: structured blocks + movements per program_workout_id.
  const [v3BlocksByWorkout, setV3BlocksByWorkout] = useState<Map<string, ProgramBlockV2[]>>(new Map());
  // workoutId → { id, scheduled_date } for days the user has put on the calendar.
  const [scheduleByWorkout, setScheduleByWorkout] = useState<Map<string, { id: string; scheduled_date: string }>>(new Map());
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [navOpen, setNavOpen] = useState(false);
  const [editingProgramName, setEditingProgramName] = useState(false);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  // Weeks render collapsed by default — opening a month shows Week 1..4
  // headers, not every day. Keyed by the global week number. Months collapse
  // the same way one level up (multi-month programs open as Month 1 | 2 | …).
  const [expandedWeeks, setExpandedWeeks] = useState<Set<number>>(new Set());
  const [expandedMonths, setExpandedMonths] = useState<Set<number>>(new Set());
  // The next day: the first written day with no training logged (the rule
  // Home uses too, lib/nextProgramDay). Its week opens by itself, once per
  // program, and the day is marked "Next".
  const nextDay = loading ? null : nextProgramDay(allWorkouts, new Set([
    ...completedWorkoutIds,
    ...[...inProgressWorkouts].filter(([, ip]) => ip.savedCount > 0).map(([wid]) => wid),
  ]));
  const openedFor = useRef<string | null>(null);
  const openWeekOf = (d: { month_number?: number | null; week_num: number }) => {
    const month = d.month_number ?? 1;
    setExpandedMonths((prev) => new Set(prev).add(month));
    setExpandedWeeks((prev) => new Set(prev).add((month - 1) * 4 + d.week_num));
  };
  useEffect(() => {
    if (!nextDay || !id || openedFor.current === id) return;
    openedFor.current = id;
    openWeekOf(nextDay);
  }, [nextDay?.id, id]);
  // Generation poll handle — one poller at a time, cleared on unmount.
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [generatingNextMonth, setGeneratingNextMonth] = useState(false);
  // Coach's notes (founder, 2026-10-09): the delivered program opens with the
  // same ranked priorities the generator was handed, so deliberate emphases —
  // and by implication what's parked this cycle — land as a decision explained
  // up front, not a cold absence the athlete has to interrogate the chat
  // coach about. Collapsed by default; text comes straight from the coach
  // state's athlete_facing_rationale fields (no extra AI call).
  // First-program intro (founder, 2026-10-10): one-time how-coaching-works
  // card on first open of a generated program — the three coach surfaces,
  // logging, and the human valve. Seeded truthy so it can never flash for
  // users who already dismissed it; hydrates below. No backfill by design.
  const [programIntroSeenAt, setProgramIntroSeenAt] = useState<string | null>('pending');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('athlete_profiles')
        .select('program_intro_seen_at')
        .eq('user_id', session.user.id)
        .maybeSingle();
      if (!cancelled) {
        setProgramIntroSeenAt((data as { program_intro_seen_at?: string | null } | null)?.program_intro_seen_at ?? null);
      }
    })().catch(() => { /* card is optional — never block the page */ });
    return () => { cancelled = true; };
  }, [session.user.id]);

  // Got-it: optimistic dismiss + targeted stamp. A failed write just means
  // they see the card once more next visit.
  const markProgramIntroSeen = async () => {
    const nowIso = new Date().toISOString();
    setProgramIntroSeenAt(nowIso);
    // The button says "show me Week 1": open it (or the week they are in).
    openWeekOf(nextDay ?? { month_number: 1, week_num: 1 });
    await supabase
      .from('athlete_profiles')
      .upsert({ user_id: session.user.id, program_intro_seen_at: nowIso }, { onConflict: 'user_id' });
  };



  // v3 movement edit. Optimistic local update + UPDATE; revert on error.
  const updateMovementField = useCallback(async (movementId: string, patch: Partial<ProgramMovementV2>) => {
    let previous: ProgramMovementV2 | undefined;
    setV3BlocksByWorkout(prev => {
      const next = new Map(prev);
      for (const [wid, blocks] of next) {
        const updatedBlocks = blocks.map(b => {
          const idx = b.movements.findIndex(m => m.id === movementId);
          if (idx < 0) return b;
          previous = b.movements[idx];
          return { ...b, movements: b.movements.map((m, i) => i === idx ? { ...m, ...patch } : m) };
        });
        next.set(wid, updatedBlocks);
      }
      return next;
    });
    const { error } = await supabase.from('program_movements_v2').update(patch).eq('id', movementId);
    if (error && previous) {
      const restore = previous;
      setV3BlocksByWorkout(prev => {
        const next = new Map(prev);
        for (const [wid, blocks] of next) {
          next.set(wid, blocks.map(b => ({
            ...b,
            movements: b.movements.map(m => m.id === movementId ? restore : m),
          })));
        }
        return next;
      });
      throw error;
    }
  }, []);

  // v3 edit a block-level field (e.g. block_scheme — the "Every 90s for 12 min"
  // line). Optimistic, with rollback on error. Same pattern as movement edits.
  const updateBlockField = useCallback(async (blockId: string, patch: Partial<ProgramBlockV2>) => {
    let previous: ProgramBlockV2 | undefined;
    setV3BlocksByWorkout(prev => {
      const next = new Map(prev);
      for (const [wid, blocks] of next) {
        next.set(wid, blocks.map(b => {
          if (b.id !== blockId) return b;
          previous = b;
          return { ...b, ...patch };
        }));
      }
      return next;
    });
    const { error } = await supabase.from('program_blocks_v2').update(patch).eq('id', blockId);
    if (error && previous) {
      const restore = previous;
      setV3BlocksByWorkout(prev => {
        const next = new Map(prev);
        for (const [wid, blocks] of next) {
          next.set(wid, blocks.map(b => b.id === blockId ? restore : b));
        }
        return next;
      });
      throw error;
    }
  }, []);

  // v3 add a task to a block. Block structure stays locked; only the movement
  // list grows. New row gets a placeholder name the user overwrites.
  const MOVEMENT_SELECT = 'id, block_id, movement, sets, reps, rep_scheme, calories, cal_scheme, max_effort, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, sort_order';
  const addMovementToBlock = useCallback(async (blockId: string) => {
    let maxSort = -1;
    for (const blocks of v3BlocksByWorkout.values()) {
      const b = blocks.find(bl => bl.id === blockId);
      if (b) { for (const m of b.movements) maxSort = Math.max(maxSort, m.sort_order); break; }
    }
    const { data, error } = await supabase
      .from('program_movements_v2')
      .insert({ block_id: blockId, movement: 'New movement', sort_order: maxSort + 1 })
      .select(MOVEMENT_SELECT)
      .single();
    if (error || !data) return;
    const newMovement = data as ProgramMovementV2;
    setV3BlocksByWorkout(prev => {
      const next = new Map(prev);
      for (const [wid, blocks] of next) {
        const idx = blocks.findIndex(b => b.id === blockId);
        if (idx >= 0) {
          next.set(wid, blocks.map((b, i) => i === idx ? { ...b, movements: [...b.movements, newMovement] } : b));
          break;
        }
      }
      return next;
    });
  }, [v3BlocksByWorkout]);

  // v3 remove a task from a block. Empty blocks are allowed (the user may re-add).
  const removeMovementFromBlock = useCallback(async (movementId: string) => {
    const { error } = await supabase.from('program_movements_v2').delete().eq('id', movementId);
    if (error) return;
    setV3BlocksByWorkout(prev => {
      const next = new Map(prev);
      for (const [wid, blocks] of next) {
        next.set(wid, blocks.map(b => ({ ...b, movements: b.movements.filter(m => m.id !== movementId) })));
      }
      return next;
    });
  }, []);

  // Calendar: assign / reschedule a program day to a date. One program day per
  // date per user (DB partial unique index) — a collision surfaces as 23505.
  const scheduleDay = useCallback(async (workoutId: string, dateStr: string) => {
    setScheduleError(null);
    const existing = scheduleByWorkout.get(workoutId);
    if (existing) {
      const { error } = await supabase
        .from('training_schedule')
        .update({ scheduled_date: dateStr })
        .eq('id', existing.id);
      if (error) {
        setScheduleError(error.code === '23505'
          ? 'That date already has a training day scheduled.'
          : (error.message || 'Could not reschedule.'));
        return;
      }
      setScheduleByWorkout(prev => new Map(prev).set(workoutId, { ...existing, scheduled_date: dateStr }));
    } else {
      const { data, error } = await supabase
        .from('training_schedule')
        .insert({ user_id: session.user.id, program_workout_id: workoutId, scheduled_date: dateStr })
        .select('id, scheduled_date')
        .single();
      if (error || !data) {
        setScheduleError(error?.code === '23505'
          ? 'That date already has a training day scheduled.'
          : (error?.message || 'Could not add to calendar.'));
        return;
      }
      const row = data as { id: string; scheduled_date: string };
      setScheduleByWorkout(prev => new Map(prev).set(workoutId, { id: row.id, scheduled_date: row.scheduled_date }));
    }
  }, [scheduleByWorkout, session.user.id]);

  const unscheduleDay = useCallback(async (workoutId: string) => {
    setScheduleError(null);
    const existing = scheduleByWorkout.get(workoutId);
    if (!existing) return;
    const { error } = await supabase.from('training_schedule').delete().eq('id', existing.id);
    if (error) { setScheduleError(error.message || 'Could not remove.'); return; }
    setScheduleByWorkout(prev => {
      const next = new Map(prev);
      next.delete(workoutId);
      return next;
    });
  }, [scheduleByWorkout]);

  // Dates already taken by a program day (within this program) — the quick-pick
  // greys these out so users don't hit the one-per-date collision.
  const takenProgramDates = useMemo(
    () => new Set(Array.from(scheduleByWorkout.values()).map(v => v.scheduled_date)),
    [scheduleByWorkout],
  );

  useEffect(() => {
    if (!id) return;
    loadProgram();
  }, [id, session.user.id]);

  // Reattach to an in-flight generation (mid-run refresh, or an invoke that
  // timed out after the server created the job): the button loads in its
  // true state and polling resumes. Clears the poller on unmount.
  useEffect(() => {
    if (!program?.id || program.archived_at) return; // nothing builds on an archived program
    let cancelled = false;
    (async () => {
      if (generatingNextMonth) return;
      const inFlight = await findInFlightJob();
      if (inFlight && !cancelled) {
        setGeneratingNextMonth(true);
        pollJob(inFlight);
      }
    })();
    return () => {
      cancelled = true;
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [program?.id]);

  // Deep-link from the calendar's "View in program": ?day=<workoutId> expands
  // that day and scrolls to it, so the user lands ON the day they tapped.
  const dayParam = searchParams.get('day');
  useEffect(() => {
    if (!dayParam || !allWorkouts.some(w => w.id === dayParam)) return;
    setExpandedDays(prev => new Set(prev).add(dayParam));
    // The day's month AND week must be open for the scroll target to exist.
    const target = allWorkouts.find(w => w.id === dayParam);
    if (target) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const targetMonth = ((target as any).month_number || 1) as number;
      const globalWeek = (targetMonth - 1) * 4 + (target.week_num || 1);
      setExpandedMonths(prev => new Set(prev).add(targetMonth));
      setExpandedWeeks(prev => new Set(prev).add(globalWeek));
    }
    const t = setTimeout(() => {
      document.getElementById(`day-${dayParam}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 250);
    return () => clearTimeout(t);
  }, [dayParam, allWorkouts]);

  const loadProgram = async () => {
    if (!id) return;
    setLoading(true);
    const { data: prog, error: progErr } = await supabase
      .from('programs')
      .select('id, name, source, generated_months, program_version, month_plan, weekly_mode, archived_at')
      .eq('id', id)
      .eq('user_id', session.user.id)
      .single();
    if (progErr || !prog) {
      setProgram(null);
      setAllWorkouts([]);
      setLoading(false);
      return;
    }
    setProgram(prog);
    const { data: wk } = await supabase
      .from('program_workouts')
      .select('id, week_num, day_num, workout_text, sort_order, month_number, day_type, status')
      .eq('program_id', id)
      .order('sort_order');
    setAllWorkouts(wk || []);
    // Weekly Programming: the month's skeleton renders the outline weeks.
    if ((wk ?? []).some((w) => w.status === 'outline')) {
      const { data: sk } = await supabase
        .from('program_month_skeletons')
        .select('month_number, skeleton, created_at')
        .eq('program_id', id);
      setMonthSkeletons((sk ?? []) as MonthSkeletonRow[]);
    }

    if (!wk?.length) {
      setCompletedWorkoutIds(new Set());
      setInProgressWorkouts(new Map());
      setLoading(false);
      return;
    }

    const isV3 = prog.program_version === 'v3';
    const workoutIds = wk.map((w) => w.id);
    // The one list of block types that do not count toward a day being done.
    const SKIP_BLOCK_TYPES = UNCOUNTED_BLOCK_TYPES_FILTER;

    // ── Wave A: everything keyed only by workout id. ───────────────────
    // These three have no dependency on one another and were previously
    // awaited in sequence, so each paid the full round-trip of the last.
    const [sched, v1Blocks, v3Blocks, logs] = await Promise.all([
      // Calendar overlay: which of this program's days the user has scheduled.
      fetchInBatches<{ id: string; program_workout_id: string; scheduled_date: string }>(
        workoutIds,
        (batch) => supabase
          .from('training_schedule')
          .select('id, program_workout_id, scheduled_date')
          .in('program_workout_id', batch),
      ),
      // Old-format programs (before v3) show each day's stored text: their
      // separate block rows are no longer read.
      Promise.resolve([] as ProgramBlock[]),
      // v3 path: structured blocks from program_blocks_v2.
      isV3 ? fetchInBatches<Omit<ProgramBlockV2, 'movements'> & { program_workout_id: string }>(
        workoutIds,
        (batch) => supabase
          .from('program_blocks_v2')
          .select('id, program_workout_id, block_type, block_label, block_scheme, scheme_format, time_cap_seconds, block_notes, sort_order, expected_benchmark')
          .in('program_workout_id', batch)
          .order('sort_order'),
      ) : Promise.resolve([]),
      fetchInBatches<{ id: string; source_id: string | null; status: string }>(
        workoutIds,
        (batch) => supabase
          .from('workout_logs')
          .select('id, source_id, status')
          .eq('user_id', session.user.id)
          .in('source_id', batch),
      ),
    ]);

    const schedMap = new Map<string, { id: string; scheduled_date: string }>();
    for (const s of sched) schedMap.set(s.program_workout_id, { id: s.id, scheduled_date: s.scheduled_date });
    setScheduleByWorkout(schedMap);

    if (!isV3) {
      const blockMap = new Map<string, ProgramBlock[]>();
      for (const b of v1Blocks) {
        const existing = blockMap.get(b.program_workout_id) || [];
        existing.push(b);
        blockMap.set(b.program_workout_id, existing);
      }
      setWorkoutBlocks(blockMap);
    }

    const allBlocks = v3Blocks.map((b) => ({ ...b, movements: [] as ProgramMovementV2[] }));
    const blockIds = allBlocks.map((b) => b.id);
    // The purpose note of each conditioning piece, read on its own (see
    // stimulusNotes.ts): metcon blocks only, and never blocks the page.
    const stimulusNotes = await loadStimulusNotes(allBlocks.filter((b) => b.block_type === 'metcon').map((b) => b.id));
    for (const b of allBlocks) (b as { stimulus_note?: string | null }).stimulus_note = stimulusNotes.get(b.id) ?? null;
    // Only in-progress logs need block tallies; completed ones just need the id.
    const inProgress = logs.filter((l) => l.status === 'in_progress' && l.source_id);

    // ── Wave B/C: everything keyed by block id (from A) or by log id ───
    // (from A). B and C depend on A but not on each other, so they overlap.
    const trainedStatuses = TRAINED_LOG_STATUSES as readonly string[];
    const [movements, savedRows, totalRows, workedRows] = await Promise.all([
      fetchInBatches<ProgramMovementV2>(
        blockIds,
        (batch) => supabase
          .from('program_movements_v2')
          .select('id, block_id, movement, sets, reps, rep_scheme, calories, cal_scheme, max_effort, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, sort_order')
          .in('block_id', batch)
          .order('sort_order'),
      ),
      // Saved-block and total-block tallies for the in-progress badges. These
      // were two `count` queries per in-progress workout, awaited inside the
      // loop — 2N sequential round-trips. Fetching the id columns for every
      // in-progress log at once and counting client-side makes it 2, flat.
      // Row volume is bounded by (in-progress days x blocks per day), which is
      // small enough that returning rows beats N round-trips comfortably.
      fetchInBatches<{ log_id: string }>(
        inProgress.map((l) => l.id),
        (batch) => supabase
          .from('workout_log_blocks')
          .select('log_id')
          .in('log_id', batch)
          .not('block_type', 'in', SKIP_BLOCK_TYPES),
      ),
      fetchInBatches<{ program_workout_id: string }>(
        isV3 ? inProgress.map((l) => l.source_id as string) : [],
        (batch) => supabase
          .from('program_blocks_v2')
          .select('program_workout_id')
          .in('program_workout_id', batch)
          .not('block_type', 'in', SKIP_BLOCK_TYPES),
      ),
      // Each saved block with its count of logged sets (a set marked not done
      // is left out), for the day-trained rule. Same read as the server's
      // pullTrainedRows.
      fetchInBatches<{ log_id: string; block_type: string | null; score: string | null; workout_log_entries?: Array<{ count: number }> | null }>(
        logs.filter((l) => l.source_id && trainedStatuses.includes(l.status ?? '')).map((l) => l.id),
        (batch) => supabase
          .from('workout_log_blocks')
          .select('log_id, block_type, score, workout_log_entries(count)')
          .or('completed.is.null,completed.eq.true', { referencedTable: 'workout_log_entries' })
          .in('log_id', batch),
      ),
    ]);

    if (isV3) {
      const movementsByBlock = new Map<string, ProgramMovementV2[]>();
      for (const m of movements) {
        const arr = movementsByBlock.get(m.block_id) ?? [];
        arr.push(m);
        movementsByBlock.set(m.block_id, arr);
      }
      // Group blocks-with-movements by program_workout_id. Batches partition by
      // workout id, so every block of a given workout comes back in one batch
      // and its sort_order ordering survives the concurrent fetch.
      const blocksByWorkout = new Map<string, ProgramBlockV2[]>();
      for (const b of allBlocks) {
        b.movements = movementsByBlock.get(b.id) ?? [];
        const arr = blocksByWorkout.get(b.program_workout_id) ?? [];
        arr.push(b);
        blocksByWorkout.set(b.program_workout_id, arr);
      }
      setV3BlocksByWorkout(blocksByWorkout);
    }

    const savedByLog = new Map<string, number>();
    for (const r of savedRows) savedByLog.set(r.log_id, (savedByLog.get(r.log_id) ?? 0) + 1);
    const totalBySource = new Map<string, number>();
    for (const r of totalRows) totalBySource.set(r.program_workout_id, (totalBySource.get(r.program_workout_id) ?? 0) + 1);

    const allCompleted = new Set<string>();
    for (const l of logs) {
      if (l.source_id && l.status === 'completed') allCompleted.add(l.source_id);
    }
    const ipMap = new Map<string, { logId: string; savedCount: number; totalBlocks: number }>();
    for (const l of inProgress) {
      const sourceId = l.source_id as string;
      ipMap.set(sourceId, {
        logId: l.id,
        savedCount: savedByLog.get(l.id) ?? 0,
        totalBlocks: totalBySource.get(sourceId) ?? 0,
      });
    }
    setCompletedWorkoutIds(allCompleted);
    setInProgressWorkouts(ipMap);
    const savedBlocks: SavedBlock[] = workedRows.map((b) => ({
      log_id: b.log_id, block_type: b.block_type, score: b.score, sets_logged: b.workout_log_entries?.[0]?.count ?? 0,
    }));
    const dayLogs = logs
      .filter((l) => !!l.source_id)
      .map((l) => ({ id: l.id, source_id: l.source_id as string, workout_date: null, status: l.status }));
    setTrainedWorkoutIds(new Set(trainedDayLogs(dayLogs, savedBlocks).keys()));

    setLoading(false);
  };

  const handleNameChange = async (newName: string) => {
    const trimmed = newName.trim() || 'Untitled Program';
    if (!id || !program || archived || trimmed === program.name) return;
    const { error } = await supabase.from('programs').update({ name: trimmed }).eq('id', id).eq('user_id', session.user.id);
    if (!error) setProgram(p => p ? { ...p, name: trimmed } : null);
  };

  const workouts = monthFilter
    ? allWorkouts.filter((w: any) => (w.month_number || 1) === monthFilter)
    : allWorkouts;
  // Days trained (founder, 2026-12-12): logged work counts, finished or not.
  const completedCount = workouts.filter(w => trainedWorkoutIds.has(w.id)).length;
  const isGenerated = program?.source === 'generated' || program?.name?.startsWith('Month ');

  /** Poll one generation job to completion, keeping the button truthful. */
  const pollJob = (jobId: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      const { data: jobData } = await supabase.functions.invoke('program-job-status', {
        body: { job_id: jobId },
      });
      if (jobData?.status === 'complete') {
        if (pollRef.current) clearInterval(pollRef.current);
        setGeneratingNextMonth(false);
        setWritingWeek(null);
        // Reload program to show new workouts
        loadProgram();
      } else if (jobData?.status === 'failed') {
        if (pollRef.current) clearInterval(pollRef.current);
        setGeneratingNextMonth(false);
        setWritingWeek(null);
        // A member did not start this build (weeks and months are written by
        // the system, which retries on its own), so a pop-up with the raw
        // server error told them nothing they could act on (2026-11-24).
        // Admins, who press the Generate Month button, still see it.
        console.error('[ProgramDetailPage] build failed:', jobData?.error);
        if (isAdmin) alert('Failed to generate next month: ' + (jobData?.error || 'Unknown error'));
      }
    }, 5000);
  };

  /** The server's view of "generating": a fresh pending/processing job.
   *  The 30-min heartbeat window matches the server-side concurrency guard —
   *  a crashed job goes quiet and stops holding the button. */
  const findInFlightJob = async (): Promise<string | null> => {
    const { data } = await supabase
      .from('program_jobs')
      .select('id, fill:resume_state->weeklyFill, month:resume_state->continuation->monthNumber')
      .eq('user_id', session.user.id)
      .in('status', ['pending', 'processing'])
      .gte('updated_at', new Date(Date.now() - 30 * 60 * 1000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    // A week job names the week it is writing: mark that row "Being written now".
    const weekNum = Number((data?.fill as { weekNum?: unknown } | null)?.weekNum);
    const monthNum = Number(data?.month);
    setWritingWeek(data?.id && Number.isInteger(weekNum) && weekNum > 0
      ? { month: Number.isInteger(monthNum) && monthNum > 0 ? monthNum : 1, week: weekNum }
      : null);
    return data?.id ?? null;
  };

  const handleGenerateNextMonth = async () => {
    if (!program || generatingNextMonth) return;
    setGeneratingNextMonth(true);
    try {
      const { data, error } = await supabase.functions.invoke('generate-next-month', {
        body: { program_id: program.id },
      });
      if (error) throw error;
      pollJob(data.job_id);
    } catch (err) {
      // The invoke can time out AFTER the server created the job (the
      // orchestrator runs review/eval before responding). Don't declare
      // failure until the server confirms nothing is running.
      console.error('Generate next month invoke failed:', err);
      const inFlight = await findInFlightJob();
      if (inFlight) {
        pollJob(inFlight);
      } else {
        setGeneratingNextMonth(false);
        alert('Failed to start generation');
      }
    }
  };

  // TEMP (admin/v3 testing): invoke generate-program-v3 continuation directly
  // (program_id only → the function derives month from generated_months) to
  // verify the month-append path before generate-next-month is repointed at v3.
  const handleGenerateNextMonthV3 = async () => {
    if (!program || generatingNextMonth) return;
    setGeneratingNextMonth(true);
    try {
      const { data, error } = await supabase.functions.invoke('generate-program-v3', {
        body: { program_id: program.id },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.message || data.error);
      pollJob(data.job_id);
    } catch (err: any) {
      // Same reattach logic as the production button: a timed-out invoke may
      // have created the job anyway.
      console.error('Generate next month (v3) failed:', err);
      const inFlight = await findInFlightJob();
      if (inFlight) {
        pollJob(inFlight);
      } else {
        setGeneratingNextMonth(false);
        alert('Failed to start v3 generation: ' + (err?.message || 'unknown'));
      }
    }
  };

  if (!id) return null;

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" onClick={() => setNavOpen(true)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          {program ? (
            archived ? (
              <h1 className="program-detail-name-input" style={{ margin: 0, background: 'none', border: 'none' }}>
                <GainsName name={program.name} />
              </h1>
            ) : editingProgramName ? (
              <input
                type="text"
                className="program-detail-name-input"
                autoFocus
                value={program.name}
                onChange={e => setProgram(p => p ? { ...p, name: e.target.value } : null)}
                onBlur={e => { handleNameChange(e.target.value); setEditingProgramName(false); }}
                onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur(); } }}
              />
            ) : (
              <h1
                className="program-detail-name-input"
                style={{ cursor: 'pointer', margin: 0, background: 'none', border: 'none' }}
                title="Click to rename"
                onClick={() => setEditingProgramName(true)}
              >
                <GainsName name={program.name} />
              </h1>
            )
          ) : (
            <h1>{monthFilter ? `Month ${monthFilter}` : 'Program'}</h1>
          )}
        </header>
        <div className="page-body">
          <div className="program-detail-wrap">
            {loading ? (
              <div className="page-loading"><div className="loading-pulse" /></div>
            ) : !program ? (
              <div className="empty-state">
                <p>Program not found.</p>
                <button className="auth-btn" onClick={() => navigate('/programs')}>Back to programs</button>
              </div>
            ) : (
              <>
                {archived && (
                  <div style={{ margin: '0 0 12px', padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface2)', fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                    <strong style={{ color: 'var(--text)' }}>Archived program. View only.</strong>{' '}
                    Archived {formatArchiveDate(program.archived_at)}. Everything you logged is still here and in your training log.
                  </div>
                )}
                {workouts.length > 0 && (
                  <div className="program-progress">
                    <div className="program-progress-header">
                      <span className="program-progress-label">Progress</span>
                      <span className="program-progress-count">{completedCount} / {workouts.length} days</span>
                    </div>
                    <div className="program-progress-bar">
                      <div
                        className="program-progress-fill"
                        style={{ width: `${(completedCount / workouts.length) * 100}%` }}
                      />
                    </div>
                  </div>
                )}
                {/* A first-program note: shown only while the FIRST month still has
                    an unwritten week (2026-11-24). It used to stay for the
                    program's whole life, still saying "Week 1 is written" in
                    month 3 with every week written. It names the weeks that
                    are written: it said "Week 1 is written" with week 2
                    written too (2026-12-12). */}
                {program?.weekly_mode && !archived && allWorkouts.some((w) => (w.month_number ?? 1) === 1 && w.status === 'outline') && (
                  <div style={{ margin: '10px 0 2px', padding: '10px 14px', border: '1px dashed var(--border)', borderRadius: 10, fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                    <strong style={{ color: 'var(--text)' }}>This is a starting point.</strong> {writtenWeeksLine(allWorkouts)}; the weeks after {allWorkouts.filter((w) => (w.month_number ?? 1) === 1 && w.status !== 'outline').some((w) => w.week_num > 1) ? 'them' : 'it'} are written one at a time from how you train and what you tell your coach. {nextArrival ? <>Your next week: {nextArrival.charAt(0).toLowerCase() + nextArrival.slice(1)} </> : null}Tell your coach what you&rsquo;d change and next week is written from it.
                  </div>
                )}
                {/* "Tell your coach" notes live under each week's days; this is
                    only the reminder that some exist, with the list behind it. */}
                {coachNotes.length > 0 && !archived && (
                  <div style={{ margin: '10px 0 4px' }}>
                    <button type="button" onClick={() => setNotesOpen((o) => !o)}
                      style={{ background: 'none', border: 'none', padding: 0, fontFamily: 'inherit', fontSize: 13, color: 'var(--text-dim)', cursor: 'pointer' }}>
                      {coachNotes.length} note{coachNotes.length === 1 ? '' : 's'} for your coach {notesOpen ? '▴' : '›'}
                    </button>
                    {notesOpen && (
                      <CoachNotesBox compact notes={coachNotes} programId={id ?? null} weekNum={null} onChange={setCoachNotes} />
                    )}
                  </div>
                )}
                {scheduleError && (
                  <div className="schedule-error-banner" onClick={() => setScheduleError(null)}>
                    {scheduleError} <span className="schedule-error-dismiss">✕</span>
                  </div>
                )}
                {/* First-program intro — the one-time how-coaching-works
                    card. Founder copy ("Built for you. Not by yourself.").
                    Sits above the coach's notes so the order on first open
                    is: how this works → why it looks like this → Week 1. */}
                {program.source === 'generated' && programIntroSeenAt === null && !archived && (
                  <div style={{ background: 'var(--surface)', border: '1px solid var(--accent)', borderRadius: 12, padding: '18px 16px', marginBottom: 14 }}>
                    <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>
                      Before you jump in — a few things worth knowing.
                    </div>
                    <p style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: '0 0 14px' }}>
                      <strong style={{ color: 'var(--text)' }}>You&apos;re working with a coach. Talk to it like one.</strong>{' '}
                      Detailed questions, follow-ups and refinements are no problem. It&apos;s built for that,
                      and trained on our methodology. You get coaching, not generic answers.
                    </p>
                    <p style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.55, margin: '0 0 10px' }}>
                      There are three ways to use it:
                    </p>
                    <ul style={{ margin: '0 0 14px', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <li style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                        <strong style={{ color: 'var(--text)' }}>On every block:</strong>{' '}
                        tap for pacing, cues, and common flaws.
                      </li>
                      <li style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                        <strong style={{ color: 'var(--text)' }}>Each training day:</strong>{' '}
                        ask for changes — the coach makes them, and you can undo any of them.
                      </li>
                      <li style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)' }}>
                        <strong style={{ color: 'var(--text)' }}>In the main chat:</strong>{' '}
                        ask anything about fitness, 24/7.
                      </li>
                    </ul>
                    <p style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: '0 0 14px' }}>
                      <strong style={{ color: 'var(--text)' }}>Personalization never stops.</strong>{' '}
                      The program adapts as you train. Need to adjust? The coach can do that. Equipment swap,
                      less volume, focus on a specific skill? Just say the word. There&apos;s also an Edit button
                      for small changes you make yourself.{' '}
                      <strong style={{ color: 'var(--text)' }}>You always have the last word.</strong>
                    </p>
                    <p style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: '0 0 14px' }}>
                      <strong style={{ color: 'var(--text)' }}>Log what you do.</strong>{' '}
                      More data sharpens the picture, and future programs are built from it. A few taps save
                      your results. Add notes when there&apos;s more the coach should know.
                    </p>
                    <p style={{ fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-dim)', margin: '0 0 16px' }}>
                      <strong style={{ color: 'var(--text)' }}>Built for you. Not by yourself.</strong>{' '}
                      Prefer a human? Tap <strong style={{ color: 'var(--text)' }}>Message a human coach</strong>{' '}
                      in the chat — a real coach replies by email, usually within a day.
                    </p>
                    <button
                      type="button"
                      className="auth-btn"
                      onClick={() => { void markProgramIntroSeen(); }}
                    >
                      Got it — show me Week 1
                    </button>
                  </div>
                )}
                {/* Coach's notes moved to the evaluation surface (AthletePage
                    month list) — founder, 2026-10-13: the program page is for
                    examining the program; the reflective reading lives with
                    the evaluation. */}
                <div className="program-days-accordion">
                  {(() => {
                    // Group workouts by month, then into weeks of 5 within each month
                    const monthGroups = new Map<number, ProgramWorkout[]>();
                    workouts.forEach((w) => {
                      const month = (w as any).month_number || 1;
                      if (!monthGroups.has(month)) monthGroups.set(month, []);
                      monthGroups.get(month)!.push(w);
                    });
                    const sortedMonths = Array.from(monthGroups.keys()).sort((a, b) => a - b);
                    const hasMultipleMonths = sortedMonths.length > 1 || (program?.generated_months || 1) > 1;

                    return sortedMonths.map(month => {
                      const monthWorkouts = monthGroups.get(month)!;
                      // Group by week_num written by the generator (handles variable
                      // days_per_week across the new archetype-based generation).
                      const weeks: { weekNum: number; days: ProgramWorkout[] }[] = [];
                      const weekMap = new Map<number, ProgramWorkout[]>();
                      monthWorkouts.forEach((w) => {
                        const wn = w.week_num || 1;
                        if (!weekMap.has(wn)) weekMap.set(wn, []);
                        weekMap.get(wn)!.push(w);
                      });
                      Array.from(weekMap.keys()).sort((a, b) => a - b).forEach((wn) => {
                        weeks.push({ weekNum: (month - 1) * 4 + wn, days: weekMap.get(wn)!.sort((a, b) => a.day_num - b.day_num) });
                      });

                      // Months collapse like weeks: a multi-month program opens
                      // as Month 1 | Month 2 | … headers; a single-month
                      // program has no month layer to collapse.
                      const monthOpen = !hasMultipleMonths || expandedMonths.has(month);
                      const monthDone = monthWorkouts.filter((d) => {
                        const dIp = inProgressWorkouts.get(d.id);
                        return completedWorkoutIds.has(d.id) || (!!dIp && dIp.totalBlocks > 0 && dIp.savedCount >= dIp.totalBlocks);
                      }).length;
                      return (
                        <div key={month}>
                          {hasMultipleMonths && (
                            <button
                              type="button"
                              aria-expanded={monthOpen}
                              onClick={() => setExpandedMonths(prev => {
                                const next = new Set(prev);
                                if (next.has(month)) next.delete(month); else next.add(month);
                                return next;
                              })}
                              style={{
                                width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
                                background: 'none', border: 'none', borderBottom: '1px solid var(--border)', cursor: 'pointer',
                                fontFamily: 'inherit', fontSize: 16, fontWeight: 700, color: 'var(--accent)',
                                margin: '24px 0 12px', padding: '0 0 8px', textAlign: 'left',
                              }}
                            >
                              <span>Month {month}</span>
                              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-dim)' }}>
                                {monthDone}/{monthWorkouts.length} logged {monthOpen ? '▲' : '▼'}
                              </span>
                            </button>
                          )}
                          {monthOpen && weeks.map((week, wi) => {
                            const weekOpen = expandedWeeks.has(week.weekNum);
                            const doneCount = week.days.filter((d) => {
                              const dIp = inProgressWorkouts.get(d.id);
                              return completedWorkoutIds.has(d.id) || (!!dIp && dIp.totalBlocks > 0 && dIp.savedCount >= dIp.totalBlocks);
                            }).length;
                            return (
                      <div key={wi} className="program-week-group">
                        <button
                          type="button"
                          className="program-week-label"
                          aria-expanded={weekOpen}
                          onClick={() => setExpandedWeeks(prev => {
                            const next = new Set(prev);
                            if (next.has(week.weekNum)) next.delete(week.weekNum); else next.add(week.weekNum);
                            return next;
                          })}
                          style={{
                            width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
                            cursor: 'pointer', font: 'inherit', textAlign: 'left', border: 'none',
                            ...(weekOpen ? { borderBottom: '1px solid var(--border)' } : {}),
                          }}
                        >
                          <span>Week {week.weekNum}</span>
                          <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 600 }}>
                            {(() => { const c = coachNotes.filter((n) => n.week_num === week.weekNum).length; return c > 0 ? `${c} note${c === 1 ? '' : 's'} · ` : ''; })()}
                            {week.days.every((d) => d.status === 'outline')
                              ? `${archived ? 'not written' : 'not written yet'} ${weekOpen ? '▲' : '▼'}`
                              : `${doneCount}/${week.days.length} logged ${weekOpen ? '▲' : '▼'}`}
                          </span>
                        </button>
                        {weekOpen && week.days.every((d) => d.status === 'outline') && (() => {
                          const first = skeletonDay(week.days[0]);
                          return (
                            <div style={{ padding: '10px 14px 2px', fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                              {archived ? 'Outline only — this week was never written.' : `Tentative. ${arrivalFor(month, week.days[0].week_num)}`}{first?.weekFocus ? <span style={{ color: 'var(--text-dim)' }}> {first.weekFocus}.</span> : null}
                            </div>
                          );
                        })()}
                        {weekOpen && week.days.map((w) => {
                          if (w.status === 'outline') {
                            const sk = skeletonDay(w);
                            const parts = (sk?.block_types ?? []).map((bt) => {
                              const label = OUTLINE_LABEL[bt] ?? bt;
                              if (bt === 'strength' && sk?.primary_lift) return `${label}: ${sk.primary_lift}`;
                              if (bt === 'metcon' && sk?.metcon_focus) return `${label}: ${sk.metcon_focus.split(/[.;—]/)[0].trim().toLowerCase()}`;
                              return label;
                            });
                            return (
                              <div key={w.id} className="program-day-row" style={{ opacity: 0.8 }}>
                                <div className="program-day-headrow">
                                  <div className="program-day-header" style={{ cursor: 'default' }}>
                                    <div className="program-day-left">
                                      <div className="program-day-top-row">
                                        <span className="program-day-dot" />
                                        <span className="program-day-label">Day {w.day_num}</span>
                                        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: 999, padding: '1px 7px' }}>outline</span>
                                      </div>
                                      <div className="program-day-summary-lines">
                                        <div className="program-day-summary-line">
                                          <span className="program-day-summary-text">{parts.length ? parts.join(' · ') : (sk?.day_intent ?? (archived ? 'Not written.' : arrivalFor(month, w.week_num)))}</span>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          }
                          const rawIp = inProgressWorkouts.get(w.id);
                          // Treat an in-progress log whose savedCount has reached
                          // totalBlocks as completed in the UI, even if the server
                          // hasn't flipped status yet (covers existing logs from
                          // before the save-workout-block auto-complete fix).
                          const allBlocksSaved = !!rawIp && rawIp.totalBlocks > 0 && rawIp.savedCount >= rawIp.totalBlocks;
                          const done = completedWorkoutIds.has(w.id) || allBlocksSaved;
                          const ip = done ? undefined : rawIp;
                          const isExpanded = expandedDays.has(w.id);
                          return (
                            <div key={w.id} id={`day-${w.id}`} className={`program-day-row${done ? ' program-day-completed' : ip ? ' program-day-in-progress' : ''}`}>
                              <div className="program-day-headrow">
                              <button
                                className="program-day-header"
                                onClick={() => {
                                  // v3 days open the dedicated day surface; v1 days have no
                                  // program_blocks_v2 rows (DayPage is v3-only) so they expand
                                  // inline to the prose + Coach + Start body below.
                                  if (program?.program_version === 'v3') {
                                    navigate(`/day/${w.id}`);
                                  } else {
                                    setExpandedDays(prev => {
                                      const next = new Set(prev);
                                      if (next.has(w.id)) next.delete(w.id); else next.add(w.id);
                                      return next;
                                    });
                                  }
                                }}
                                aria-label={`Open Day ${w.day_num}`}
                              >
                                <div className="program-day-left">
                                  <div className="program-day-top-row">
                                    {done ? (
                                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5" /></svg>
                                    ) : ip ? (
                                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--warning, #f39c12)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                                    ) : (
                                      <span className="program-day-dot" />
                                    )}
                                    <span className="program-day-label">Day {w.day_num}</span>
                                    {w.day_type && DAY_TYPE_LABELS[w.day_type] && (
                                      <span className="program-day-archetype" style={{
                                        fontSize: 11, color: 'var(--text-dim)', marginLeft: 6,
                                        textTransform: 'uppercase', letterSpacing: 0.5,
                                      }}>
                                        {DAY_TYPE_LABELS[w.day_type]}
                                      </span>
                                    )}
                                    {done && <span className="program-completed-badge">Done</span>}
                                    {ip && <span className="program-in-progress-badge">{ip.savedCount}/{ip.totalBlocks} blocks</span>}
                                    {nextDay?.id === w.id && <span className="program-next-badge" style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 999, padding: '1px 8px', marginLeft: 6 }}>Next</span>}
                                  </div>
                                  {!isExpanded && (
                                    <div className="program-day-summary-lines">
                                      {program?.program_version === 'v3' ? (
                                        // v3: read from program_blocks_v2 (in v3BlocksByWorkout).
                                        // Show strength, metcon, skills, accessory preview lines.
                                        (v3BlocksByWorkout.get(w.id) ?? [])
                                          .filter((b) => ['strength', 'metcon', 'cardio', 'skills', 'accessory', 'other'].includes(b.block_type))
                                          .map((b) => {
                                            const label = BLOCK_DISPLAY[b.block_type] ?? b.block_type.charAt(0).toUpperCase() + b.block_type.slice(1);
                                            // Lead with the movements (so athletes can see the weaknesses
                                            // being targeted), then the scheme. CSS ellipsis trims overflow.
                                            const moves = b.movements.map((m) => formatMovementName(m.movement)).filter(Boolean).slice(0, 3).join(' · ');
                                            const scheme = (b.block_scheme && b.block_scheme.trim()) || (b.block_label && b.block_label.trim()) || '';
                                            const text =
                                              [moves, scheme].filter(Boolean).join(' — ') ||
                                              (b.block_type === 'other' ? 'Rest day' : '');
                                            return (
                                              <div key={b.id} className="program-day-summary-line">
                                                <span className="program-day-summary-label">{label}:</span>
                                                <span className="program-day-summary-text">{text}</span>
                                              </div>
                                            );
                                          })
                                      ) : workoutBlocks.has(w.id) && workoutBlocks.get(w.id)!.length > 0 ? (
                                        workoutBlocks.get(w.id)!
                                          .filter((b) => ['skills', 'strength', 'metcon', 'accessory'].includes(b.block_type))
                                          .map((b) => {
                                            const label = b.block_type === 'metcon' ? 'Conditioning' : b.block_type.charAt(0).toUpperCase() + b.block_type.slice(1);
                                            const firstLine = b.block_text.split('\n')[0].trim();
                                            const text = firstLine.length > 40 ? firstLine.slice(0, 38) + '…' : firstLine;
                                            return (
                                              <div key={b.id} className="program-day-summary-line">
                                                <span className="program-day-summary-label">{label}:</span>
                                                <span className="program-day-summary-text">{text}</span>
                                              </div>
                                            );
                                          })
                                      ) : (
                                        workoutSummaryLines(w.workout_text).map((line) => (
                                          <div key={line.label} className="program-day-summary-line">
                                            <span className="program-day-summary-label">{line.label}:</span>
                                            <span className="program-day-summary-text">{line.text}</span>
                                          </div>
                                        ))
                                      )}
                                    </div>
                                  )}
                                </div>
                                <svg
                                  className="program-day-chevron"
                                  width="16" height="16" viewBox="0 0 24 24"
                                  fill="none" stroke="currentColor" strokeWidth="2"
                                  strokeLinecap="round" strokeLinejoin="round"
                                >
                                  <polyline points="9 6 15 12 9 18" />
                                </svg>
                              </button>
                              {!archived && (
                                <DayScheduleControl
                                  entry={scheduleByWorkout.get(w.id)}
                                  takenDates={takenProgramDates}
                                  onPick={(dateStr) => scheduleDay(w.id, dateStr)}
                                  onClear={() => unscheduleDay(w.id)}
                                />
                              )}
                              </div>
                              {isExpanded && (
                                <div className="program-day-body">
                                  <div className="program-day-blocks">
                                    {program?.program_version === 'v3' ? (
                                      <V3DayView
                                        blocks={v3BlocksByWorkout.get(w.id) ?? []}
                                        sourceId={w.id}
                                        workoutText={v3BlocksToProse(v3BlocksByWorkout.get(w.id) ?? [])}
                                        readOnly={archived}
                                        onUpdateMovement={updateMovementField}
                                        onUpdateBlock={updateBlockField}
                                        onAddMovement={addMovementToBlock}
                                        onRemoveMovement={removeMovementFromBlock}
                                      />
                                    ) : workoutBlocks.has(w.id) && workoutBlocks.get(w.id)!.length > 0 ? (
                                      <div className="workout-blocks">
                                        {workoutBlocks.get(w.id)!.map((b, bi) => (
                                          <div key={bi} className="workout-block">
                                            <div className="workout-block-label" data-block={b.block_type}>{
                                              b.block_type === 'warm-up' ? 'Warm-up' :
                                              b.block_type === 'cool-down' ? 'Cool down' :
                                              b.block_type.charAt(0).toUpperCase() + b.block_type.slice(1)
                                            }</div>
                                            <div className="workout-block-content">
                                              <BlockContent label={b.block_type === 'skills' ? 'Skills' : ''} content={b.block_text} />
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <WorkoutBlocksDisplay text={w.workout_text} />
                                    )}
                                  </div>
                                  <div className="program-day-actions">
                                    {!archived && (() => {
                                      // For v3, generate a v1-style prose representation from the
                                      // structured blocks so the existing Coach + Start flows work
                                      // unchanged. Include v3_blocks in state for future v3-native
                                      // log-form rendering (step 8b).
                                      const isV3 = program?.program_version === 'v3';
                                      const v3Blocks = isV3 ? (v3BlocksByWorkout.get(w.id) ?? []) : null;
                                      const text = isV3
                                        ? v3BlocksToProse(v3Blocks ?? [])
                                        : w.workout_text;
                                      const reviewState = {
                                        workout_text: text,
                                        source_id: w.id,
                                        program_id: id,
                                        week_num: week.weekNum,
                                        day_num: w.day_num,
                                        ...(isV3 ? { v3_blocks: v3Blocks, program_version: 'v3' as const } : {}),
                                      };
                                      return (
                                        <>
                                          {/* v3 days get inline per-block coaching; only v1 keeps the
                                              standalone Coach page button. */}
                                          {!isV3 && (
                                            <button
                                              className="auth-btn"
                                              onClick={() => navigate('/workout-review', { state: reviewState })}
                                              style={{ padding: '8px 14px', fontSize: 13, background: 'var(--surface2)', color: done ? 'var(--text-dim)' : 'var(--text)' }}
                                            >
                                              Coach
                                            </button>
                                          )}
                                          {!done && (
                                            <button
                                              className="auth-btn"
                                              onClick={() => isV3
                                                ? navigate(`/day/${w.id}`)
                                                : navigate('/workout/start', { state: reviewState })}
                                              style={{ padding: '8px 14px', fontSize: 13 }}
                                            >
                                              {ip ? 'Resume' : 'Start'}
                                            </button>
                                          )}
                                        </>
                                      );
                                    })()}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {/* One notes box, under the week in progress (founder,
                            2026-11-14: everything goes in the current week's
                            box — feedback on this week, wishes for next, a
                            thought about a later week; it is all read at the
                            next fill). Finished weeks show what was said,
                            read-only; outline weeks carry nothing. */}
                        {weekOpen && (() => {
                          const isOutlineWeek = week.days.every((d) => d.status === 'outline');
                          if (isOutlineWeek) return null;
                          const weekNotes = coachNotes.filter((n) => n.week_num === week.weekNum && (n.program_id == null || n.program_id === id));
                          if (archived && weekNotes.length === 0) return null;
                          if (archived || !notesWeeks.has(week.weekNum)) {
                            return <CoachNotesBox readOnly notes={weekNotes} programId={id ?? null} weekNum={week.weekNum} onChange={() => {}} />;
                          }
                          return (
                            <CoachNotesBox
                              notes={weekNotes}
                              programId={id ?? null}
                              weekNum={week.weekNum}
                              readBy={notesReadBy}
                              onChange={(next) => setCoachNotes((prev) => [
                                ...next,
                                ...prev.filter((n) => !(n.week_num === week.weekNum && (n.program_id == null || n.program_id === id))),
                              ])}
                            />
                          );
                        })()}
                      </div>
                            );
                          })}
                        </div>
                      );
                    });
                  })()}
                </div>
                {isGenerated && isAdmin && !archived && (
                  <div style={{ marginTop: 24, padding: '16px', background: 'var(--surface2)', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>
                        Month {program.generated_months || 1} of training (Admin)
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                        {generatingNextMonth
                          ? 'Generating next month — evaluating profile and building workouts...'
                          : 'Generate the next month to continue your program.'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button
                        className="auth-btn"
                        disabled={generatingNextMonth}
                        onClick={handleGenerateNextMonth}
                        style={{ whiteSpace: 'nowrap', opacity: generatingNextMonth ? 0.6 : 1 }}
                      >
                        {generatingNextMonth ? 'Generating...' : `Generate Month ${(program.generated_months || 1) + 1}`}
                      </button>
                      {program.program_version === 'v3' && (
                        <button
                          className="auth-btn"
                          disabled={generatingNextMonth}
                          onClick={handleGenerateNextMonthV3}
                          title="TEMP admin test: append next month via generate-program-v3 (continuation)"
                          style={{ whiteSpace: 'nowrap', opacity: generatingNextMonth ? 0.6 : 1, background: 'var(--surface)', border: '1px solid var(--accent)', color: 'var(--accent)' }}
                        >
                          {generatingNextMonth ? '…' : `v3 Month ${(program.generated_months || 1) + 1} (test)`}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <div className="program-detail-actions" style={{ marginTop: 24 }}>
                  <button className="auth-btn" style={{ background: 'var(--surface2)', color: 'var(--text)' }} onClick={() => navigate('/programs')}>
                    Back
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// v3BlocksToProse — bridge helper that converts v3 structured
// blocks + movements into a v1-style prose representation for the
// existing /workout-review (Coach) and /workout/start (logging)
// pages. Lets v3 days use those flows immediately; future iteration
// (step 8b) builds a v3-native log form that pre-fills typed fields.
/**
 * Render the rep prescription for a v3 movement. If rep_scheme has more
 * than one varying iteration (chipper 21-15-9, ascending ladder), surface
 * the structure as "21-15-9 reps". Otherwise fall back to the conventional
 * sets×reps / total-reps form.
 */
function formatRepPrescription(m: ProgramMovementV2): string | null {
  // "As many as possible in the remaining window" — the block's clock does
  // the capping; no number exists until the athlete logs one.
  if (m.max_effort === true) return 'Max effort';
  // Varying per-round calories ("21-15-9 cal") — the rep_scheme mirror.
  const calLabel = schemeLabel(m.cal_scheme);
  if (calLabel != null) return `${calLabel} cal`;
  // Calorie-counted (Cal Row / Cal Bike / Cal Ski) takes precedence — when
  // calories is populated the movement is monostructural cardio measured in
  // calories, not reps. Calories are per-round; sets carries the rounds
  // ("4×15 cal"). Legacy rows without sets render the bare number.
  if (m.calories != null && m.calories > 0) {
    return m.sets != null && m.sets > 1 ? `${m.sets}×${m.calories} cal` : `${m.calories} cal`;
  }
  const arr = Array.isArray(m.rep_scheme) ? m.rep_scheme : null;
  if (arr && arr.length > 1) {
    const allEqual = arr.every((n) => n === arr[0]);
    if (!allEqual) return `${arr.join('-')} reps`;
    // Uniform repeated rounds — sets×reps is clearer when sets is present
    // and matches the scheme length (e.g. 5×5 instead of 5-5-5-5-5).
    if (m.sets != null && m.sets === arr.length) return `${m.sets}×${arr[0]}`;
    return `${arr.length}×${arr[0]}`;
  }
  if (m.sets != null && m.reps != null) return `${m.sets}×${m.reps}`;
  if (m.sets != null) return `${m.sets} ${m.sets === 1 ? 'set' : 'sets'}`;
  if (m.reps != null) return `${m.reps} ${m.reps === 1 ? 'rep' : 'reps'}`;
  return null;
}

/** Varying scheme → "21-15-9"; uniform → "3×250"; null when unusable. */
function schemeLabel(scheme: number[] | null | undefined): string | null {
  if (!Array.isArray(scheme) || scheme.length === 0) return null;
  const valid = scheme.filter((n) => typeof n === 'number' && n > 0);
  if (valid.length === 0) return null;
  if (valid.length === 1) return String(valid[0]);
  return valid.every((n) => n === valid[0]) ? `${valid.length}×${valid[0]}` : valid.join('-');
}

/** Distance display: per-round distance with sets carrying the rounds
 *  ("3×250m"), or a varying distance_scheme as "500-400-300m". */
function formatDistance(m: { sets?: number | null; distance?: number | null; distance_scheme?: number[] | null; distance_unit?: string | null }): string {
  const scheme = schemeLabel(m.distance_scheme);
  if (scheme != null) return `${scheme}${m.distance_unit ?? ''}`;
  const rounds = m.sets != null && m.sets > 1 ? `${m.sets}×` : '';
  return `${rounds}${m.distance}${m.distance_unit ?? ''}`;
}

export function v3BlocksToProse(blocks: ProgramBlockV2[]): string {
  if (!blocks.length) return '';
  const fmt = (m: ProgramMovementV2) => {
    const parts: string[] = [];
    // Distance-based movements (row/run/bike/etc.) use distance as the work
    // spec; reps is meaningless there. Writer sometimes emits both — prefer
    // distance and drop reps to avoid "Row 250 reps · 250m".
    const hasDistance = m.distance != null || (Array.isArray(m.distance_scheme) && m.distance_scheme.length > 0);
    if (!hasDistance) {
      const repStr = formatRepPrescription(m);
      if (repStr) parts.push(repStr);
    }
    if (m.weight != null) parts.push(`${m.weight}${m.weight_unit ?? 'lbs'}`);
    if (m.rpe != null) parts.push(`RPE ${m.rpe}`);
    if (m.time_seconds != null) parts.push(formatDuration(m.time_seconds));
    if (hasDistance) parts.push(formatDistance(m));
    const scheme = parts.length > 0 ? ` — ${parts.join(' · ')}` : '';
    const scaling = m.scaling_note ? ` (${m.scaling_note})` : '';
    return `${m.movement}${scheme}${scaling}`;
  };

  const sections: string[] = [];
  for (const b of blocks) {
    const labelHeader = BLOCK_DISPLAY[b.block_type] ?? b.block_type;
    const lines: string[] = [];
    const headerSuffix: string[] = [];
    if (b.block_label) headerSuffix.push(b.block_label);
    if (b.block_scheme) headerSuffix.push(b.block_scheme);
    // Skip the redundant cap when the scheme already states the duration (AMRAP/EMOM).
    if (b.time_cap_seconds && !/\b(amrap|emom)\b/i.test(b.block_scheme ?? '')) headerSuffix.push(`cap ${Math.round(b.time_cap_seconds / 60)} min`);
    lines.push(`${labelHeader}:${headerSuffix.length ? ' ' + headerSuffix.join(' — ') : ''}`);
    // block_notes is internal writer reasoning — not exported to the athlete.
    for (const m of b.movements) lines.push(`  ${fmt(m)}`);
    sections.push(lines.join('\n'));
  }
  return sections.join('\n\n');
}

// ============================================================
// V3DayView — production day-expand UI for v3 programs.
// Mobile-first block cards: block-type chip + block_label header,
// prominent block_scheme line, time-cap pill, per-movement rows
// with clean prescription typography (sets × reps · weight · RPE),
// scaling notes inline in dim text.
// ============================================================

interface V3DayViewProps {
  blocks: ProgramBlockV2[];
  onUpdateMovement?: (movementId: string, patch: Partial<ProgramMovementV2>) => Promise<void>;
  onUpdateBlock?: (blockId: string, patch: Partial<ProgramBlockV2>) => Promise<void>;
  onAddMovement?: (blockId: string) => Promise<void>;
  onRemoveMovement?: (movementId: string) => Promise<void>;
  // Inline coaching ("Coach ▾" per block). The review is fetched once per day and
  // shared across blocks; sourceId = program_workout_id, workoutText = the prose.
  sourceId?: string;
  workoutText?: string;
  // When present (the day page), each block renders its type-specific log UI.
  logging?: DayLogController;
  // Archived program (2026-11-21): view only. No Edit, no Log, no coaching
  // request; what was logged is shown as plain text under each block.
  readOnly?: boolean;
  // Rendered between the intent row and the blocks (the day page passes its
  // "Ask the coach" bar here — the chat itself lives below the blocks, and
  // this is the always-visible sign on that door).
  coachBar?: React.ReactNode;
}

// Block types the workout review generates coaching for (skills/strength/metcon).
const COACHABLE_BLOCK_TYPES = ['skills', 'strength', 'metcon', 'accessory'];

// Block display labels — aligned with v1 prose conventions so the
// same labels work in the V3DayView UI chip + the v3BlocksToProse
// output. v1's workout-review parser keys off these substrings to
// generate per-block coaching cards, so "Metcon" and "Cool down"
// must match exactly (not "Conditioning" / "Cool-down").
const BLOCK_DISPLAY: Record<string, string> = {
  'warm-up': 'Warm-up',
  'mobility': 'Mobility',
  'skills': 'Skills',
  'strength': 'Strength',
  'accessory': 'Accessory',
  'metcon': 'Metcon',
  'cardio': 'Cardio',
  'active-recovery': 'Recovery',
  'cool-down': 'Cool down',
  'other': 'Other',
};

/** Render a duration human-friendly: 2400 → "40 min", 90 → "1:30", 30 → "30s". */
function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** "YYYY-MM-DD" → "Fri Jun 5" (parse as local, not UTC, to avoid date shift). */
function formatScheduleChip(dateStr: string): string {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (mo ?? 1) - 1, d ?? 1);
  return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
}

/** Next N days as { key: "YYYY-MM-DD", label } for the quick-pick list. */
function nextNDays(n: number): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  const base = new Date();
  for (let i = 0; i < n; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const label = i === 0 ? 'Today'
      : i === 1 ? 'Tomorrow'
      : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    out.push({ key, label });
  }
  return out;
}

/** Per-day calendar affordance: add button → quick-pick day list → date chip. */
function DayScheduleControl({ entry, takenDates, onPick, onClear }: {
  entry?: { id: string; scheduled_date: string };
  takenDates: Set<string>;
  onPick: (dateStr: string) => void;
  onClear: () => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [nativePicking, setNativePicking] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pickerOpen && !menuOpen) return;
    const h = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) { setPickerOpen(false); setMenuOpen(false); }
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [pickerOpen, menuOpen]);

  const pick = (dateStr: string) => { onPick(dateStr); setPickerOpen(false); setNativePicking(false); };

  if (nativePicking) {
    return (
      <input
        type="date"
        className="day-schedule-date-input"
        autoFocus
        defaultValue={entry?.scheduled_date ?? ''}
        onChange={(e) => { if (e.target.value) pick(e.target.value); else setNativePicking(false); }}
        onBlur={() => setNativePicking(false)}
      />
    );
  }

  const days = nextNDays(14);

  return (
    <div className="day-schedule-wrap" ref={wrapRef}>
      {entry ? (
        <button type="button" className="day-schedule-chip" onClick={() => setMenuOpen(o => !o)}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>
          {formatScheduleChip(entry.scheduled_date)}
        </button>
      ) : (
        <button type="button" className="day-schedule-add" onClick={() => setPickerOpen(o => !o)} title="Add to calendar" aria-label="Add to calendar">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /><line x1="12" y1="14" x2="12" y2="18" /><line x1="10" y1="16" x2="14" y2="16" /></svg>
        </button>
      )}

      {menuOpen && entry && (
        <div className="day-schedule-menu">
          <button type="button" onClick={() => { setMenuOpen(false); setPickerOpen(true); }}>Reschedule</button>
          <button type="button" onClick={() => { setMenuOpen(false); onClear(); }}>Remove</button>
        </div>
      )}

      {pickerOpen && (
        <div className="day-schedule-quickpick">
          {days.map(d => {
            const taken = takenDates.has(d.key) && d.key !== entry?.scheduled_date;
            return (
              <button
                key={d.key}
                type="button"
                className="day-schedule-qp-item"
                disabled={taken}
                onClick={() => pick(d.key)}
              >
                <span>{d.label}</span>
                {taken && <span className="day-schedule-qp-taken">scheduled</span>}
              </button>
            );
          })}
          <button
            type="button"
            className="day-schedule-qp-item day-schedule-qp-more"
            onClick={() => { setPickerOpen(false); setNativePicking(true); }}
          >
            Pick another date…
          </button>
        </div>
      )}
    </div>
  );
}

export function V3DayView({ blocks, sourceId, workoutText, logging, readOnly, onUpdateMovement, onUpdateBlock, onAddMovement, onRemoveMovement, ...ai }: V3DayViewProps) {
  // One review per day, lazily generated when any "Coach ▾" / intent / sources opens.
  const { review, loading, error, generate } = useWorkoutReview(sourceId ?? null, workoutText ?? '');
  const [intentOpen, setIntentOpen] = useState(false);
  const canCoach = !readOnly && !!sourceId && !!(workoutText && workoutText.trim());

  if (!blocks.length) {
    return (
      <div style={{ padding: 12, fontSize: 13, color: 'var(--text-dim)', fontStyle: 'italic' }}>
        No blocks for this day.
      </div>
    );
  }
  return (
    <div className="workout-blocks">
      {/* Session intent (day-level "why"), collapsed, near the top. */}
      {canCoach && (
        <div className="wr-sources-section">
          <button className="wr-sources-toggle" onClick={() => { const n = !intentOpen; setIntentOpen(n); if (n) generate(); }} aria-expanded={intentOpen}>
            <span className="wr-sources-label">Today's training intent</span>
            <span className={`workout-review-block-chevron${intentOpen ? ' workout-review-block-chevron--open' : ''}`}>{CHEVRON_DOWN}</span>
          </button>
          {intentOpen && (
            review?.intent
              ? <div className="wr-intent-body"><div className="workout-review-content" dangerouslySetInnerHTML={{ __html: formatReviewMarkdown(review.intent) }} /></div>
              : loading ? <div style={{ fontSize: 13, color: 'var(--text-dim)', padding: '8px 2px' }}>Loading coaching…</div>
              : error ? <div style={{ fontSize: 13, color: 'var(--accent)', padding: '8px 2px' }}>{error}</div>
              : null
          )}
        </div>
      )}

      {ai.coachBar}

      {blocks.map((b) => (
        <V3BlockCard
          key={b.id}
          block={b}
          onUpdateMovement={onUpdateMovement}
          onUpdateBlock={onUpdateBlock}
          onAddMovement={onAddMovement}
          onRemoveMovement={onRemoveMovement}
          canCoach={canCoach}
          coaching={coachingForBlockType(review, b.block_type)}
          coachingLoading={loading}
          coachingError={error}
          onEnsureCoaching={generate}
          logging={logging}
          readOnly={readOnly}
          {...ai}
        />
      ))}

    </div>
  );
}

function V3BlockCard({ block, onUpdateMovement, onUpdateBlock, onAddMovement, onRemoveMovement, canCoach, coaching, coachingLoading, coachingError, onEnsureCoaching, logging, readOnly }: {
  block: ProgramBlockV2;
  onUpdateMovement?: (movementId: string, patch: Partial<ProgramMovementV2>) => Promise<void>;
  onUpdateBlock?: (blockId: string, patch: Partial<ProgramBlockV2>) => Promise<void>;
  onAddMovement?: (blockId: string) => Promise<void>;
  onRemoveMovement?: (movementId: string) => Promise<void>;
  canCoach?: boolean;
  coaching?: ReviewBlock | null;
  coachingLoading?: boolean;
  coachingError?: string | null;
  onEnsureCoaching?: () => void;
  logging?: DayLogController;
  readOnly?: boolean;
}) {
  const displayLabel = BLOCK_DISPLAY[block.block_type] ?? block.block_type;

  // Reuse the existing .workout-block-label[data-block="…"] CSS for
  // per-block-type colors (warm-up amber, skills purple, strength pink,
  // metcon green, cool-down teal — see src/index.css).
  const labelStyle: React.CSSProperties = {
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--text)',
  };
  const schemeStyle: React.CSSProperties = {
    fontSize: 13,
    fontWeight: 500,
    color: 'var(--text)',
    lineHeight: 1.45,
    marginTop: 6,
    marginBottom: 4,
  };

  const [editing, setEditing] = useState(false);
  // Warm-up / cool-down / mobility / active-recovery are instructions, not
  // logged work — nobody edits them, so no action row at all (AI Edit and
  // Coach already exclude them below).
  const NON_EDITABLE_TYPES = ['warm-up', 'cool-down', 'mobility', 'active-recovery'];
  const canEdit = !readOnly && !!onUpdateMovement && !NON_EDITABLE_TYPES.includes(block.block_type);

  // Block-level scheme ("Every 90s for 12 min (8 sets)"), editable in edit mode.
  const [scheme, setScheme] = useState(block.block_scheme ?? '');
  const commitScheme = async () => {
    if (!onUpdateBlock) return;
    const trimmed = scheme.trim();
    const next = trimmed === '' ? null : trimmed;
    if (next === (block.block_scheme ?? null)) return;
    try { await onUpdateBlock(block.id, { block_scheme: next }); }
    catch { setScheme(block.block_scheme ?? ''); }
  };
  // Inline coaching disclosure (skills/strength/metcon). Collapsed by default;
  // opening it lazily generates the day's review.
  const showCoach = !!canCoach && COACHABLE_BLOCK_TYPES.includes(block.block_type);
  // Logged blocks dim to read as "done". The Log/Edit footer stays full-bright
  // (rendered outside the dimmed wrapper). Editing un-dims so fields are clear.
  const savedSnap = logging?.savedSnapshot?.(block.sort_order) ?? null;
  const loggedNames = loggedMovementNames(savedSnap);
  const loggedLine = savedSnap ? loggedOneLine(savedSnap, logging?.userUnits ?? 'lbs') : '';
  const fullyLogged = !!logging && logging.isSaved(block.sort_order) && blockFullyLogged(block, savedSnap);
  // View only: a logged block stays open so its results can be read.
  const isLogged = fullyLogged && !editing && !readOnly;
  // The card owns the log panel's open state and renders its "Log" / "Edit
  // log" toggle in the header row (rightmost, after Edit and Coach).
  const showLog = !readOnly && !!logging && isLoggableBlock(block.block_type) && !editing;
  const [logPanelOpen, setLogPanelOpen] = useState(false);
  // Rows-as-logger: while the log panel is open (strength/skills/accessory),
  // BlockLog renders the movement rows itself — hide the card's own copy.
  const logOpen = logPanelOpen && isRowLoggerBlock(block.block_type);
  const showActions = canEdit || showLog;
  // Logged blocks dim to read as "done". The header action buttons stay
  // full-bright so Edit log is always clearly tappable.
  const dimStyle: React.CSSProperties | undefined = isLogged ? { opacity: 0.5, transition: 'opacity 0.15s' } : undefined;
  const [coachOpen, setCoachOpen] = useState(false);
  const toggleCoach = () => { const n = !coachOpen; setCoachOpen(n); if (n) onEnsureCoaching?.(); };
  // Logged blocks render collapsed — done work gets out of the way so the
  // next open block leads the page. Tap re-opens (and re-collapses via the
  // chevron) for reviewing or amending the log.
  const [logExpanded, setLogExpanded] = useState(false);

  // Warm-up and cool-down are read once per session but take the most
  // vertical space, so they collapse to a one-line summary. Warm-up opens
  // expanded (it's the next thing to do when the day opens); cool-down
  // starts collapsed at the bottom of the page.
  const collapsible = block.block_type === 'warm-up' || block.block_type === 'cool-down';
  const [collapsed, setCollapsed] = useState(block.block_type === 'cool-down');

  if (collapsible && collapsed) {
    const names = block.movements.map((m) => m.movement).filter(Boolean);
    const summary = names.length
      ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3} more` : '')
      : (block.block_scheme ?? 'Tap to view');
    return (
      <div className="workout-block" data-block={block.block_type}>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          aria-label={`Show ${displayLabel} block`}
          style={{ display: 'block', width: '100%', background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', color: 'var(--text)' }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="workout-block-label" data-block={block.block_type} style={{ marginBottom: 0 }}>{displayLabel}</span>
            {block.block_label && <span style={{ ...labelStyle, opacity: 0.6 }}>{block.block_label}</span>}
            <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-dim)' }}>▼</span>
          </span>
          <span style={{ display: 'block', marginTop: 6, fontSize: 12.5, color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {summary}
          </span>
        </button>
      </div>
    );
  }

  if (isLogged && !logExpanded) {
    return (
      <div className="workout-block" data-block={block.block_type}>
        <button
          type="button"
          onClick={() => setLogExpanded(true)}
          aria-expanded={false}
          aria-label={`Show logged ${displayLabel} block`}
          style={{ display: 'block', width: '100%', background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', color: 'var(--text)' }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="workout-block-label" data-block={block.block_type} style={{ marginBottom: 0 }}>{displayLabel}</span>
            {block.block_label && <span style={{ ...labelStyle, opacity: 0.6 }}>{block.block_label}</span>}
            <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-dim)' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#34d399" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
              Logged
              <span style={{ fontSize: 10 }}>▼</span>
            </span>
          </span>
          {loggedLine && (
            <span className="logged-block-line" style={{ display: 'block', marginTop: 6, fontSize: 12.5, color: 'var(--text-dim)' }}>{loggedLine}</span>
          )}
        </button>
      </div>
    );
  }

  return (
    <div className="workout-block" data-block={block.block_type}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <span className="workout-block-label" data-block={block.block_type} style={dimStyle}>{displayLabel}</span>
        {block.block_label && <span style={{ ...labelStyle, ...dimStyle }}>{block.block_label}</span>}
        {showActions && (
          <span style={{ display: 'inline-flex', gap: 6, marginLeft: 'auto' }}>
            {canEdit && (
              <button
                type="button"
                className="block-edit-toggle"
                onClick={() => { if (!editing) setLogPanelOpen(false); setEditing(e => !e); }}
                aria-label={editing ? 'Done editing block' : 'Edit block'}
              >
                {editing ? (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12" /></svg>
                    Done
                  </>
                ) : (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
                    Edit
                  </>
                )}
              </button>
            )}
            {showCoach && (
              <button
                type="button"
                className={`block-ai-edit-toggle${coachOpen ? ' block-coach-toggle--open' : ''}`}
                onClick={toggleCoach}
                aria-expanded={coachOpen}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
                Coach
              </button>
            )}
            {showLog && (
              <button
                type="button"
                className={`block-edit-toggle${logPanelOpen ? ' block-coach-toggle--open' : ''}`}
                onClick={() => { const n = !logPanelOpen; setLogPanelOpen(n); if (n) onEnsureCoaching?.(); }}
                aria-expanded={logPanelOpen}
                aria-label={fullyLogged ? 'Edit log' : 'Log block'}
              >
                {fullyLogged ? 'Edit log' : 'Log'}
              </button>
            )}
          </span>
        )}
        {isLogged && (
          <button
            type="button"
            className="block-edit-toggle"
            onClick={() => setLogExpanded(false)}
            aria-label="Collapse logged block"
            style={showActions ? undefined : { marginLeft: 'auto' }}
          >
            ▲
          </button>
        )}
        {collapsible && !isLogged && (
          <button
            type="button"
            className="block-edit-toggle"
            onClick={() => setCollapsed(true)}
            aria-expanded={true}
            aria-label={`Collapse ${displayLabel} block`}
            style={{ marginLeft: 'auto' }}
          >
            ▲
          </button>
        )}
      </div>
      <div style={dimStyle}>
      {editing && onUpdateBlock ? (
        <input
          type="text"
          className="movement-edit-input"
          style={{ ...schemeStyle, width: '100%' }}
          value={scheme}
          onChange={e => setScheme(e.target.value)}
          onBlur={commitScheme}
          placeholder="Scheme (e.g. Every 90s for 12 min (8 sets))"
          aria-label="Block scheme"
        />
      ) : (
        block.block_scheme && <div style={schemeStyle}>{block.block_scheme}</div>
      )}
      {/* The piece's purpose and pacing, written for the athlete (2026-11-24).
          It used to be saved only in block_notes, which is never shown. */}
      {block.block_type === 'metcon' && block.stimulus_note && !editing && (
        <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5, margin: '4px 0 8px' }}>
          <span style={{ fontWeight: 700, color: 'var(--text)' }}>Purpose: </span>{block.stimulus_note}
        </div>
      )}
      {/* block_notes is the writer's internal reasoning (load math, percentile/
          ratio justification) — kept in the DB for admin/eval, not shown to the
          athlete. Execution cues live in each movement's scaling_note. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {!(logOpen && !editing) && block.movements.map((m) => (
          editing
            ? <V3MovementEditRow key={m.id} movement={m} onUpdate={onUpdateMovement!} onRemove={onRemoveMovement} />
            : <V3MovementRow key={m.id} movement={m} logged={loggedNames.has(m.movement)} />
        ))}
        {editing && onAddMovement && (
          <button type="button" className="movement-add-btn" onClick={() => onAddMovement(block.id)}>
            + Add movement
          </button>
        )}
      </div>
      </div>

      {showLog && <BlockLog block={block} controller={logging!} coaching={coaching ?? null} open={logPanelOpen} onOpenChange={setLogPanelOpen} />}

      {savedSnap && (readOnly || (!logPanelOpen && !editing)) && <LoggedResultSummary snap={savedSnap} units={logging?.userUnits ?? 'lbs'} />}

      {showCoach && coachOpen && (
        <div className="block-coach-body" style={{ marginTop: 10 }}>
          {coaching ? (
            <BlockCoachingBody block={coaching} hidePrescription />
          ) : coachingLoading ? (
            <div style={{ fontSize: 13, color: 'var(--text-dim)', padding: '4px 2px' }}>Loading coaching…</div>
          ) : coachingError ? (
            <div style={{ fontSize: 13, color: 'var(--accent)', padding: '4px 2px' }}>{coachingError}</div>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--text-dim)', padding: '4px 2px' }}>No coaching for this block.</div>
          )}
        </div>
      )}
    </div>
  );
}

/** What was logged for a block, as plain text. Shown under an opened, logged
 *  block on a live day, and on a day of an archived program (view only). */
function LoggedResultSummary({ snap, units }: { snap: SavedBlockSnapshot; units: 'lbs' | 'kg' }) {
  const head = loggedHead(snap);
  const lines = loggedLines(snap, units);
  const bench = benchmarkLine(snap);
  if (!head && lines.length === 0 && !snap.notes && !bench) return null;
  return (
    <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border)', fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.55 }}>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>What you logged</div>
      {head && <div style={{ color: 'var(--text)' }}>{head}</div>}
      {bench && <div>{bench}</div>}
      {lines.map((l, i) => <div key={i}>{l}</div>)}
      {snap.notes && <div style={{ fontStyle: 'italic', marginTop: 4 }}>{snap.notes}</div>}
    </div>
  );
}

/** Pure: which weeks of the first month are written, as the starting-point
 *  note says it ("Week 1 is written", "Weeks 1 and 2 are written",
 *  "Weeks 1 to 3 are written"). */
export function writtenWeeksLine(workouts: Array<{ month_number?: number | null; week_num: number; status?: string | null }>): string {
  const weeks = [...new Set(workouts.filter((w) => (w.month_number ?? 1) === 1 && w.status !== 'outline').map((w) => w.week_num))].sort((a, b) => a - b);
  if (weeks.length <= 1) return `Week ${weeks[0] ?? 1} is written`;
  if (weeks.length === 2) return `Weeks ${weeks[0]} and ${weeks[1]} are written`;
  return `Weeks ${weeks[0]} to ${weeks[weeks.length - 1]} are written`;
}

/** Render a movement (live row or proposal) as a single readable line. */
export function movementToLine(m: BlockProposalMovement): string {
  const parts: string[] = [];
  const hasDistance = m.distance != null || (Array.isArray(m.distance_scheme) && m.distance_scheme.length > 0);
  if (!hasDistance) {
    const r = formatRepPrescription({
      calories: m.calories ?? null, cal_scheme: m.cal_scheme ?? null, rep_scheme: m.rep_scheme ?? null,
      sets: m.sets ?? null, reps: m.reps ?? null, max_effort: m.max_effort ?? null,
    } as ProgramMovementV2);
    if (r) parts.push(r);
  }
  if (m.weight != null) {
    const pct = m.target_pct_1rm != null ? ` (${Math.round(m.target_pct_1rm)}%)` : '';
    parts.push(`${m.weight}${m.weight_unit ?? 'lbs'}${pct}`);
  }
  if (m.rpe != null) parts.push(`RPE ${m.rpe}`);
  if (m.time_seconds != null) parts.push(formatDuration(m.time_seconds));
  if (hasDistance) parts.push(formatDistance(m));
  const presc = parts.join(' · ');
  const scaling = m.scaling_note ? ` — ${m.scaling_note}` : '';
  return `${m.movement}${presc ? `  ${presc}` : ''}${scaling}`;
}

function V3MovementRow({ movement, logged }: { movement: ProgramMovementV2; logged?: boolean }) {
  const parts: string[] = [];
  // Distance-based movements (row/run/bike/etc.) use distance as the work
  // spec; reps is meaningless there. Writer sometimes emits both — prefer
  // distance and drop reps to avoid "Row 250 reps · 250m".
  const hasDistance = movement.distance != null || (Array.isArray(movement.distance_scheme) && movement.distance_scheme.length > 0);
  if (!hasDistance) {
    const repStr = formatRepPrescription(movement);
    if (repStr) parts.push(repStr);
  }
  if (movement.weight != null) {
    const pct = movement.target_pct_1rm != null ? ` (${Math.round(movement.target_pct_1rm)}%)` : '';
    parts.push(`${movement.weight}${movement.weight_unit ?? 'lbs'}${pct}`);
  }
  if (movement.rpe != null) parts.push(`RPE ${movement.rpe}`);
  if (movement.time_seconds != null) parts.push(formatDuration(movement.time_seconds));
  if (hasDistance) parts.push(formatDistance(movement));
  const prescription = parts.join(' · ');

  return (
    <div style={{
      display: 'flex',
      alignItems: 'baseline',
      flexWrap: 'wrap',
      gap: 8,
      padding: '4px 0',
      borderBottom: '1px dashed var(--border)',
    }}>
      <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--text)', flex: '0 0 auto' }}>
        {formatMovementName(movement.movement)}
        {logged && <span style={{ color: 'var(--accent)', fontWeight: 700, marginLeft: 6 }}>✓</span>}
      </span>
      {prescription && (
        <span style={{
          fontSize: 13,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          color: 'var(--text)',
          marginLeft: 'auto',
        }}>
          {prescription}
        </span>
      )}
      {movement.scaling_note && (
        <span style={{
          flex: '0 0 100%',
          fontSize: 12,
          color: 'var(--text-dim)',
          fontStyle: 'italic',
          marginTop: 2,
        }}>
          {movement.scaling_note}
        </span>
      )}
    </div>
  );
}

/**
 * Compact 1-3 line edit row shown when a block is in edit mode.
 * Per scope: only movement name, weight + unit, and scaling note are editable.
 * Other prescription fields (sets/reps/RPE/%/time/distance/calories) stay
 * read-only — those define the coaching stimulus and require regen / AI Edit.
 */
function repsToText(m: ProgramMovementV2): string {
  if (Array.isArray(m.rep_scheme) && m.rep_scheme.length > 0) return m.rep_scheme.join('-');
  return m.reps != null ? String(m.reps) : '';
}

function V3MovementEditRow({ movement, onUpdate, onRemove }: {
  movement: ProgramMovementV2;
  onUpdate: (movementId: string, patch: Partial<ProgramMovementV2>) => Promise<void>;
  onRemove?: (movementId: string) => Promise<void>;
}) {
  const [name, setName] = useState(movement.movement);
  const [sets, setSets] = useState<string>(movement.sets != null ? String(movement.sets) : '');
  const [reps, setReps] = useState<string>(repsToText(movement));
  const [weight, setWeight] = useState<string>(movement.weight != null ? String(movement.weight) : '');
  const [unit, setUnit] = useState<'lbs' | 'kg'>((movement.weight_unit as 'lbs' | 'kg') ?? 'lbs');
  const [scaling, setScaling] = useState(movement.scaling_note ?? '');
  // Cardio metcon movements measure work as distance or calories, not reps.
  // Surface the right field so editing PRESERVES the measure instead of
  // silently switching a "Row 500m" / "16 cal" into reps.
  const [distance, setDistance] = useState<string>(movement.distance != null ? String(movement.distance) : '');
  const [distanceUnit, setDistanceUnit] = useState<string>(movement.distance_unit ?? 'm');
  const [calories, setCalories] = useState<string>(movement.calories != null ? String(movement.calories) : '');
  // Which work measure the row edits. Derived initially from the movement, but
  // the athlete can switch it deliberately via the measure selector.
  const [measure, setMeasure] = useState<'reps' | 'distance' | 'calories'>(
    movement.distance != null ? 'distance' : movement.calories != null ? 'calories' : 'reps',
  );

  // Typeahead: suggest canonical movement names (matches display_name + aliases,
  // so "T2B" → "Toes To Bar"). Suggests, never forces — a no-match name is kept.
  const vocab = useMovementVocab();
  const [nameFocused, setNameFocused] = useState(false);
  const suggestions = useMemo(() => {
    if (!nameFocused) return [];
    const trimmed = name.trim();
    if (!trimmed) return [];
    return matchMovements(vocab, trimmed, 8).filter(dn => dn.toLowerCase() !== trimmed.toLowerCase());
  }, [vocab, name, nameFocused]);

  const commitName = async () => {
    const next = name.trim();
    if (!next || next === movement.movement) return;
    try { await onUpdate(movement.id, renamedTo(next)); }
    catch { setName(movement.movement); }
  };

  // Pick a canonical name from the typeahead. onMouseDown (not onClick) fires
  // before the input's blur, so the partial text is never committed first.
  const selectSuggestion = async (dn: string) => {
    setName(dn);
    setNameFocused(false);
    if (dn === movement.movement) return;
    try { await onUpdate(movement.id, renamedTo(dn)); }
    catch { setName(movement.movement); }
  };

  const commitSets = async () => {
    const trimmed = sets.trim();
    const next = trimmed === '' ? null : Math.round(Number(trimmed));
    if (next != null && (!Number.isFinite(next) || next < 0)) { setSets(movement.sets != null ? String(movement.sets) : ''); return; }
    if (next === (movement.sets ?? null)) return;
    try { await onUpdate(movement.id, { sets: next }); }
    catch { setSets(movement.sets != null ? String(movement.sets) : ''); }
  };

  // Reps doubles as the rep-scheme field: a single number → plain reps (scheme
  // cleared); multiple numbers ("21-15-9") → rep_scheme with reps = sum.
  const commitReps = async () => {
    const parts = reps.split(/[^0-9]+/).map(s => s.trim()).filter(Boolean).map(Number).filter(n => Number.isFinite(n) && n > 0);
    const patch = parts.length === 0 ? reconcileReps(null, null)
      : parts.length === 1 ? reconcileReps(parts[0], null)
      : reconcileReps(null, parts);
    const cur = reconcileReps(movement.reps, movement.rep_scheme);
    if (patch.reps === cur.reps && JSON.stringify(patch.rep_scheme) === JSON.stringify(cur.rep_scheme)) return;
    try { await onUpdate(movement.id, { reps: patch.reps, rep_scheme: patch.rep_scheme }); }
    catch { setReps(repsToText(movement)); }
  };

  const commitWeight = async () => {
    const trimmed = weight.trim();
    const next = trimmed === '' ? null : Number(trimmed);
    if (next != null && Number.isNaN(next)) { setWeight(movement.weight != null ? String(movement.weight) : ''); return; }
    if (next === (movement.weight ?? null)) return;
    // The percentage of 1RM was worked out for the old weight; a weight typed
    // by hand no longer matches it, so it goes (it used to stay: "115 lb (72%)").
    try { await onUpdate(movement.id, { weight: next, target_pct_1rm: null }); }
    catch { setWeight(movement.weight != null ? String(movement.weight) : ''); }
  };

  const commitUnit = async (nextUnit: 'lbs' | 'kg') => {
    setUnit(nextUnit);
    if (nextUnit === (movement.weight_unit ?? 'lbs')) return;
    try { await onUpdate(movement.id, { weight_unit: nextUnit, target_pct_1rm: null }); }
    catch { setUnit((movement.weight_unit as 'lbs' | 'kg') ?? 'lbs'); }
  };

  const commitScaling = async () => {
    const trimmed = scaling.trim();
    const next = trimmed === '' ? null : trimmed;
    if (next === (movement.scaling_note ?? null)) return;
    try { await onUpdate(movement.id, { scaling_note: next }); }
    catch { setScaling(movement.scaling_note ?? ''); }
  };

  const commitDistance = async () => {
    const trimmed = distance.trim();
    const next = trimmed === '' ? null : Number(trimmed);
    if (next != null && (!Number.isFinite(next) || next < 0)) { setDistance(movement.distance != null ? String(movement.distance) : ''); return; }
    if (next === (movement.distance ?? null)) return;
    try { await onUpdate(movement.id, { distance: next }); }
    catch { setDistance(movement.distance != null ? String(movement.distance) : ''); }
  };

  const commitDistanceUnit = async (nextUnit: string) => {
    setDistanceUnit(nextUnit);
    if (nextUnit === (movement.distance_unit ?? 'm')) return;
    try { await onUpdate(movement.id, { distance_unit: nextUnit }); }
    catch { setDistanceUnit(movement.distance_unit ?? 'm'); }
  };

  const commitCalories = async () => {
    const trimmed = calories.trim();
    const next = trimmed === '' ? null : Math.round(Number(trimmed));
    if (next != null && (!Number.isFinite(next) || next < 0)) { setCalories(movement.calories != null ? String(movement.calories) : ''); return; }
    if (next === (movement.calories ?? null)) return;
    try { await onUpdate(movement.id, { calories: next }); }
    catch { setCalories(movement.calories != null ? String(movement.calories) : ''); }
  };

  // Deliberately switch the work measure. Clears the other measures so the
  // movement always carries exactly one; the new field starts empty to fill in.
  const commitMeasure = async (next: 'reps' | 'distance' | 'calories') => {
    if (next === measure) return;
    const prev = measure;
    setMeasure(next);
    const patch: Partial<ProgramMovementV2> = {};
    if (next !== 'reps') { patch.reps = null; patch.rep_scheme = null; setReps(''); }
    if (next !== 'distance') { patch.distance = null; patch.distance_unit = null; setDistance(''); }
    if (next !== 'calories') { patch.calories = null; setCalories(''); }
    if (next === 'distance') patch.distance_unit = movement.distance_unit ?? distanceUnit ?? 'm';
    try { await onUpdate(movement.id, patch); }
    catch { setMeasure(prev); }
  };

  return (
    <div className="movement-edit-row">
      <div className="movement-edit-name-wrap">
        <input
          type="text"
          className="movement-edit-input movement-edit-input--name"
          value={name}
          onChange={e => setName(e.target.value)}
          onFocus={() => setNameFocused(true)}
          onBlur={() => { setNameFocused(false); commitName(); }}
          placeholder="Movement"
          autoComplete="off"
        />
        {suggestions.length > 0 && (
          <div className="movement-suggest">
            {suggestions.map(dn => (
              <button
                key={dn}
                type="button"
                className="movement-suggest-item"
                onMouseDown={e => { e.preventDefault(); selectSuggestion(dn); }}
              >
                {dn}
              </button>
            ))}
          </div>
        )}
      </div>
      <input
        type="number"
        inputMode="numeric"
        className="movement-edit-input movement-edit-input--num"
        value={sets}
        onChange={e => setSets(e.target.value)}
        onBlur={commitSets}
        placeholder="Sets"
        aria-label="Sets"
      />
      <select
        className="movement-edit-input"
        value={measure}
        onChange={e => commitMeasure(e.target.value as 'reps' | 'distance' | 'calories')}
        aria-label="Work measure"
        title="How this movement is measured"
      >
        <option value="reps">Reps</option>
        <option value="distance">Dist</option>
        <option value="calories">Cal</option>
      </select>
      {measure === 'distance' ? (
        <div className="movement-edit-weight">
          <input
            type="number"
            inputMode="decimal"
            className="movement-edit-input movement-edit-input--num"
            value={distance}
            onChange={e => setDistance(e.target.value)}
            onBlur={commitDistance}
            placeholder="Dist"
            aria-label="Distance"
          />
          <select
            className="movement-edit-input movement-edit-input--unit"
            value={distanceUnit}
            onChange={e => commitDistanceUnit(e.target.value)}
            aria-label="Distance unit"
          >
            <option value="m">m</option>
            <option value="ft">ft</option>
          </select>
        </div>
      ) : measure === 'calories' ? (
        <input
          type="number"
          inputMode="numeric"
          className="movement-edit-input movement-edit-input--reps"
          value={calories}
          onChange={e => setCalories(e.target.value)}
          onBlur={commitCalories}
          placeholder="Cal"
          aria-label="Calories"
        />
      ) : (
        <input
          type="text"
          className="movement-edit-input movement-edit-input--reps"
          value={reps}
          onChange={e => setReps(e.target.value)}
          onBlur={commitReps}
          placeholder="Reps"
          aria-label="Reps or scheme (e.g. 21-15-9)"
        />
      )}
      <div className="movement-edit-weight">
        <input
          type="number"
          inputMode="decimal"
          className="movement-edit-input movement-edit-input--weight"
          value={weight}
          onChange={e => setWeight(e.target.value)}
          onBlur={commitWeight}
          placeholder="Wt"
        />
        <select
          className="movement-edit-input movement-edit-input--unit"
          value={unit}
          onChange={e => commitUnit(e.target.value as 'lbs' | 'kg')}
        >
          <option value="lbs">lbs</option>
          <option value="kg">kg</option>
        </select>
      </div>
      {onRemove && (
        <button
          type="button"
          className="movement-edit-remove"
          onClick={() => onRemove(movement.id)}
          aria-label="Remove movement"
          title="Remove movement"
        >
          ×
        </button>
      )}
      <input
        type="text"
        className="movement-edit-input movement-edit-input--scaling"
        value={scaling}
        onChange={e => setScaling(e.target.value)}
        onBlur={commitScaling}
        placeholder="Scaling note (optional)"
      />
    </div>
  );
}

/**
 * The month in review, code only (founder, 2026-12-08): what the member
 * logged in one finished month, counted by the month-in-review function from
 * their own logs each time it is asked. Nothing here is written by an AI and
 * nothing is saved. The shapes are the function's own
 * (supabase/functions/_shared/program-review.ts and engine-review.ts).
 */
import { supabase, FunctionsHttpError } from './supabase';

export interface ReviewSetLine { what: string; weight: string; pct: string }
export interface ReviewSession { date: string; lines: ReviewSetLine[]; effort: number | null; note: string | null }
export interface ReviewItem { name: string; sessions: ReviewSession[]; total: string | null }
export interface ReviewNote { date: string; movements: string[]; note: string }
export interface ReviewBlock { items: ReviewItem[]; notes: ReviewNote[] }
export interface ReviewMetcon { date: string; format: string; lines: string[]; result: string; capped: boolean; effort: number | null; rx: boolean; note: string | null }
export interface ReviewOutside { date: string; text: string; minutes: number | null }
export interface ProgramReview {
  month: number;
  from: string | null;
  to: string | null;
  attendance: { trained: number; written: number; weeks: Array<{ week: number; days: Array<{ day: number; trained: boolean }> }> };
  strength: ReviewBlock;
  accessory: ReviewBlock;
  skills: ReviewBlock;
  metcons: ReviewMetcon[];
  outside: ReviewOutside[];
  /** Every count shown beside a list, counted by the server. */
  counts: { weeks: Record<string, number>; strength: ReviewBlockCounts; accessory: ReviewBlockCounts; skills: ReviewBlockCounts; metcons: number; outside: number };
}
export interface ReviewBlockCounts { items: number; notes: number; sessions: Record<string, number> }

export interface EngineReviewSession {
  date: string; machine: string; structure: string; output: string; pace: string; target: string;
  intervals: string[]; effort: number | null; heartRate: string;
}
export interface EngineReview {
  month: number;
  from: string | null;
  to: string | null;
  attendance: { completed: number; days: number; weeks: Array<{ week: number; days: Array<{ position: number; done: boolean }> }> };
  machines: Array<{ name: string; sessions: number }>;
  timeTrials: EngineReviewSession[];
  types: Array<{ name: string; sessions: EngineReviewSession[] }>;
  /** Every count shown beside a list, counted by the server. */
  counts: { weeks: Record<string, number>; machines: number; time_trials: number; sessions: number; types: Record<string, number> };
}

export interface ReviewList {
  program: Array<{ month: number; from: string; to: string; trained: number }>;
  engine: Array<{ month: number; from: string; to: string; completed: number }>;
}

export type ReviewKind = 'program' | 'engine';

/** The member's finished months that have a review. */
export async function loadReviewList(): Promise<ReviewList> {
  const { data, error } = await supabase.functions.invoke('month-in-review', { body: {} });
  if (error) throw error;
  return { program: data?.program ?? [], engine: data?.engine ?? [] };
}

/** One finished month in review, or null when there is none for that month. */
export async function loadReview(kind: 'program', month: number): Promise<ProgramReview | null>;
export async function loadReview(kind: 'engine', month: number): Promise<EngineReview | null>;
export async function loadReview(kind: ReviewKind, month: number): Promise<ProgramReview | EngineReview | null> {
  const { data, error } = await supabase.functions.invoke('month-in-review', { body: { kind, month } });
  // 404 = that month has no review (not finished, or nothing logged). Return
  // null so the page says so, instead of showing a load error.
  if (error instanceof FunctionsHttpError && (error.context as Response | undefined)?.status === 404) return null;
  if (error) throw error;
  return data?.review ?? null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-02" → "Nov 2". The date is the one the member logged on: it is
 *  read as written, with no time zone applied. */
export function reviewDay(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-').map(Number);
  return MONTHS[m - 1] && d ? `${MONTHS[m - 1]} ${d}` : iso;
}

/** "Nov 2 to Nov 29", or "" when nothing is dated. */
export function reviewSpan(from: string | null, to: string | null): string {
  return from && to ? `${reviewDay(from)} to ${reviewDay(to)}` : '';
}

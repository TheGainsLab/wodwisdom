/**
 * The account status, as the server works it out (the `account-status`
 * function; rules in supabase/functions/_shared/account-status.ts).
 *
 * The plan's name, whether the member has the Coach, every limited allowance
 * (used, limit, left) and the plan list with prices all come from there. A
 * page shows them. It does not count, hold a limit, name a plan or price one
 * itself; until the server has answered it shows none of them.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

export interface Allowance {
  tier: 'free' | 'paid' | 'unlimited';
  used: number;
  limit: number | null;
  left: number | null;
  period: 'lifetime' | 'day' | 'none';
  resets_at: string | null;
}

export interface PlanListing {
  plan: 'programming' | 'engine' | 'all_access' | 'ai_research' | 'coach';
  name: string;
  monthly: string;
  quarterly: string;
  includes: string[];
  blurb: string;
}

export interface AccountStatus {
  signed_in: boolean;
  plans: PlanListing[];
  limits: { coach_free: number; coach_daily: number; research_free: number; research_daily: number; human_coach_daily: number };
  /** The rest is present only for a signed-in member. */
  plan?: { name: string; tier: string; features: string[]; is_admin: boolean; coach_access: boolean; research_access: boolean };
  day?: { timezone: string; timezone_on_file: boolean; date: string; starts_at: string; ends_at: string };
  coach?: Allowance;
  research_library?: Allowance;
  research_papers?: Allowance;
  human_coach?: Allowance;
}

/** The usage block an answer carries back (chat, review, research): the same
 *  numbers, after the question just asked. */
export interface UsageBlock {
  tier: 'free' | 'paid';
  total_questions?: number;
  free_limit?: number | null;
  daily_questions?: number;
  daily_limit?: number | null;
  left?: number | null;
  unlimited?: boolean;
}

/** What a usage pill or a paywall needs, from either source. */
export interface Meter { tier: 'free' | 'paid' | 'unlimited'; used: number; limit: number | null; left: number | null }

export function meterOfAllowance(a: Allowance | null | undefined): Meter | null {
  return a ? { tier: a.tier, used: a.used, limit: a.limit, left: a.left } : null;
}

/** null when the block does not say how many are left (an older server). */
export function meterOfUsage(u: UsageBlock | null | undefined): Meter | null {
  if (!u || typeof u.left === 'undefined') return null;
  if (u.unlimited) return { tier: 'unlimited', used: u.daily_questions ?? 0, limit: null, left: null };
  return u.tier === 'free'
    ? { tier: 'free', used: u.total_questions ?? 0, limit: u.free_limit ?? null, left: u.left }
    : { tier: 'paid', used: u.daily_questions ?? 0, limit: u.daily_limit ?? null, left: u.left };
}

/** Used up: the server says none are left. Never while unknown. */
export function usedUp(m: Meter | null): boolean {
  return m != null && m.left === 0;
}

let shared: Promise<AccountStatus | null> | null = null;

export async function fetchAccountStatus(): Promise<AccountStatus | null> {
  try {
    const { data, error } = await supabase.functions.invoke('account-status', { body: {} });
    if (error || !data || !Array.isArray((data as AccountStatus).plans)) return null;
    return data as AccountStatus;
  } catch {
    return null;
  }
}

/** The plan list alone changes rarely: one request serves every page of a visit. */
function sharedStatus(): Promise<AccountStatus | null> {
  if (!shared) shared = fetchAccountStatus().then((s) => { if (!s) shared = null; return s; });
  return shared;
}

/** The member's account status. `refresh` asks the server again. */
export function useAccountStatus(): { status: AccountStatus | null; loaded: boolean; refresh: () => Promise<AccountStatus | null> } {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const refresh = useCallback(async () => {
    const s = await fetchAccountStatus();
    setStatus(s);
    setLoaded(true);
    return s;
  }, []);
  useEffect(() => {
    let live = true;
    void fetchAccountStatus().then((s) => { if (live) { setStatus(s); setLoaded(true); } });
    return () => { live = false; };
  }, []);
  return { status, loaded, refresh };
}

/** The plan list with prices and the limits, for a page that shows them
 *  (signed in or not). Nothing about the member is taken from this copy. */
export function usePlansAndLimits(): { plans: PlanListing[] | null; limits: AccountStatus['limits'] | null } {
  const [info, setInfo] = useState<{ plans: PlanListing[] | null; limits: AccountStatus['limits'] | null }>({ plans: null, limits: null });
  useEffect(() => {
    let live = true;
    void sharedStatus().then((s) => { if (live) setInfo({ plans: s?.plans ?? null, limits: s?.limits ?? null }); });
    return () => { live = false; };
  }, []);
  return info;
}

export function usePlanList(): PlanListing[] | null {
  return usePlansAndLimits().plans;
}

export function planOf(plans: PlanListing[] | null, plan: PlanListing['plan']): PlanListing | null {
  return plans?.find((p) => p.plan === plan) ?? null;
}

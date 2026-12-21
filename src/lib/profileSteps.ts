/**
 * Which steps of the profile are done, as the server says (stage 5b).
 *
 * The rule is the server's alone (supabase/functions/_shared/tier-status.ts).
 * A page is told the answer two ways: by the `account-status` function, and
 * by the reply to a profile save. No page works it out, and until the server
 * has answered a page does not know (null) and says nothing is done or not
 * done on its own account.
 */
import { supabase } from './supabase';

export interface StepStatus {
  complete: boolean;
  /** Steps 1 and 3: the fields still empty. Step 2: which of lifts, skills
   *  and conditioning have blanks (for information; they do not hold it open). */
  missing: string[];
}

export interface ProfileSteps {
  tier1: StepStatus;
  tier2: StepStatus;
  tier3: StepStatus;
  highestCompleteTier: 0 | 1 | 2 | 3;
  nextTier: 1 | 2 | 3 | null;
  canRunEval: boolean;
  canRunPrograms: boolean;
}

/** The answer as sent, or null when it is not one. */
export function stepsFrom(sent: unknown): ProfileSteps | null {
  const s = sent as ProfileSteps | null | undefined;
  const ok = (t: StepStatus | undefined) => !!t && typeof t.complete === 'boolean' && Array.isArray(t.missing);
  return s && ok(s.tier1) && ok(s.tier2) && ok(s.tier3) && typeof s.canRunEval === 'boolean' && typeof s.canRunPrograms === 'boolean' ? s : null;
}

/** Ask the server which steps are done. null when it could not be read. */
export async function fetchProfileSteps(): Promise<ProfileSteps | null> {
  try {
    const { data, error } = await supabase.functions.invoke('account-status', { body: { want: 'profile_steps' } });
    if (error) return null;
    return stepsFrom((data as { profile_steps?: unknown } | null)?.profile_steps);
  } catch {
    return null;
  }
}

// ── Everything else the profile page shows that is worked out (build 19) ────
// Credits, whether an evaluation can be run, which evaluations count, the
// Step 3 hold, the Generate gate and their notes: the server's answer
// (supabase/functions/_shared/profile-page-answer.ts). No page works it out.
import type { ProfilePageAnswer } from '../../supabase/functions/_shared/profile-page-answer.ts';
export type ProfilePage = ProfilePageAnswer;

/** The answer as sent, or null when it is not one. */
export function profilePageFrom(sent: unknown): ProfilePage | null {
  const p = sent as ProfilePage | null | undefined;
  return p && typeof p === 'object' && !!p.evaluation && Array.isArray(p.evaluation.counted_ids) && Array.isArray(p.evaluation.earlier_ids)
    && !!p.evaluation.blank && !!p.step3 && !!p.generate && typeof p.needs_basics === 'boolean' ? p : null;
}

/** Ask the server for the steps and the rest of the profile page's answer. null when it could not be read. */
export async function fetchProfilePage(): Promise<{ steps: ProfileSteps; page: ProfilePage } | null> {
  try {
    const { data, error } = await supabase.functions.invoke('account-status', { body: { want: 'profile_page' } });
    if (error) return null;
    const d = data as { profile_steps?: unknown; profile_page?: unknown } | null;
    const steps = stepsFrom(d?.profile_steps);
    const page = profilePageFrom(d?.profile_page);
    return steps && page ? { steps, page } : null;
  } catch {
    return null;
  }
}

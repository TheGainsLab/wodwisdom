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

/**
 * account-status-load.ts — the account status for one member, with every
 * count read. The reads are the member record's (pullAccount,
 * pullAllowanceRows); the rules are account-status.ts. A read that fails
 * throws: no limit is decided from a count that was not read.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { featuresInForce, pullAccount, pullAllowanceRows } from "./member-record.ts";
import { type AccountStatus, accountStatus, memberDay, RESEARCH_LIBRARY_SLUG } from "./account-status.ts";

export async function loadAccountStatus(supa: SupabaseClient, userId: string, now: Date = new Date()): Promise<AccountStatus> {
  const account = await pullAccount(supa, userId);
  const person = account.person as { role?: string | null; timezone?: string | null } | null;
  const day = memberDay(person?.timezone ?? null, now);
  const allowances = await pullAllowanceRows(supa, userId, day.starts_at, RESEARCH_LIBRARY_SLUG);
  return accountStatus({
    role: person?.role ?? null,
    timezone: person?.timezone ?? null,
    features: featuresInForce(account, now),
    questionsToday: account.questionsToday,
    questionsTotal: account.questionsTotal,
    standaloneReviewsTotal: account.standaloneReviewsTotal,
    allowances,
  }, now);
}

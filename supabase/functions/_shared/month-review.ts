/**
 * month-review.ts — writes a member's month in review and saves it as that
 * month's training evaluation (founder, 2026-12-03).
 *
 * The review is a document the member reads on their profile. It is asked for
 * when a new month is built: once when the build starts (saved hidden, and
 * revealed with the month when the build saves), and once more after the
 * build has saved, in case the first did not arrive. The build never waits
 * for it and never fails because of it.
 *
 * It used to be one field of the coach state the build generated at its
 * second stage. It is now its own call (evaluation.ts), made by the
 * evaluation function.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildWriterPayload, type WriterPayload } from "./build-writer-payload.ts";
import { generateMonthReview } from "./evaluation.ts";
import { loadArchiveCutoff } from "./program-archive.ts";

export interface MonthReviewRequest {
  monthNumber: number;
  programId: string | null;
  /** Show it to the member as soon as it is saved. False while the month is
   *  still being built: the build reveals it when it saves. */
  visible: boolean;
  /** Write nothing when this month already has a review (the ask after the
   *  build: only fills a gap). */
  onlyIfMissing: boolean;
}

export type MonthReviewOutcome = "written" | "exists" | "no_cycle";

interface Deps {
  buildPayload: (supa: SupabaseClient, userId: string) => Promise<WriterPayload>;
  generate: (payload: WriterPayload) => Promise<string | null>;
}

const REAL: Deps = {
  // Read-only: writing a review saves no new version of the member's facts.
  buildPayload: (supa, userId) => buildWriterPayload(supa, userId, { readOnly: true }),
  generate: generateMonthReview,
};

/** This month's review rows for the member. Keyed by user + month NUMBER,
 *  and only rows written since their programs were last archived: a
 *  returner's new Month 1 must not touch the review their archived
 *  program's Month 1 left behind (2026-11-21). */
// deno-lint-ignore no-explicit-any
function thisMonths(query: any, userId: string, monthNumber: number, archiveCutoff: string | null) {
  let q = query.eq("user_id", userId).eq("month_number", monthNumber);
  if (archiveCutoff) q = q.gt("created_at", archiveCutoff);
  return q;
}

async function existingReview(supa: SupabaseClient, userId: string, monthNumber: number, archiveCutoff: string | null): Promise<{ visible: boolean } | null> {
  const { data, error } = await thisMonths(supa.from("training_evaluations").select("id, visible"), userId, monthNumber, archiveCutoff)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`training_evaluations: ${error.message ?? "read failed"}`);
  return data ? { visible: (data as { visible?: boolean | null }).visible === true } : null;
}

/**
 * Write the month in review. Throws when the AI call or the save fails; the
 * caller logs it (nothing depends on a review).
 *
 * Two asks can overlap (the one at the start of a build can still be running
 * when the one after the build arrives), so a review is never hidden again
 * once the member can see one: whichever finishes last keeps it visible.
 */
export async function writeMonthReview(
  supa: SupabaseClient,
  userId: string,
  req: MonthReviewRequest,
  deps: Deps = REAL,
): Promise<MonthReviewOutcome> {
  const archiveCutoff = await loadArchiveCutoff(supa, userId);
  if (req.onlyIfMissing) {
    const existing = await existingReview(supa, userId, req.monthNumber, archiveCutoff);
    if (existing) {
      if (req.visible && !existing.visible) {
        const { error } = await thisMonths(supa.from("training_evaluations").update({ visible: true }), userId, req.monthNumber, archiveCutoff);
        if (error) throw new Error(`training_evaluations reveal: ${error.message ?? "failed"}`);
      }
      return "exists";
    }
  }

  const payload = await deps.buildPayload(supa, userId);
  const review = await deps.generate(payload);
  if (!review) return "no_cycle";

  // Delete-then-insert, so asking twice leaves one review.
  const before = await existingReview(supa, userId, req.monthNumber, archiveCutoff);
  const { error: delErr } = await thisMonths(supa.from("training_evaluations").delete(), userId, req.monthNumber, archiveCutoff);
  if (delErr) throw new Error(`training_evaluations clear: ${delErr.message ?? "failed"}`);
  const { error: insErr } = await supa.from("training_evaluations").insert({
    user_id: userId,
    analysis: review,
    month_number: req.monthNumber,
    visible: req.visible || before?.visible === true,
    ...(req.programId ? { program_id: req.programId } : {}),
  });
  if (insErr) throw new Error(`training_evaluations save: ${insErr.message ?? "failed"}`);
  return "written";
}

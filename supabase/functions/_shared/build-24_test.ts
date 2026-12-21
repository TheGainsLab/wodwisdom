// Build 24: the record's windows are said, and one read for the shown evaluation.
import { assert, assertEquals } from "jsr:@std/assert";
import { LOGGED_SETS_DAYS } from "./member-record.ts";
import { TRAINING_WINDOW_DAYS, trainingSummaryFromRows } from "./training-summary.ts";
import { EVIDENCE_HEADING_MONTH } from "./program-evidence.ts";
import { repoFile } from "./lock-files.ts";

Deno.test("the logged sets are read for exactly the window the summary states", () => {
  assertEquals(LOGGED_SETS_DAYS, TRAINING_WINDOW_DAYS);
  // The summary carries its own window, so a reader is never left to assume it.
  assertEquals(trainingSummaryFromRows([], "2026-12-20").window_days, TRAINING_WINDOW_DAYS);
});

Deno.test("what they did is headed as one month's, not the whole program's", () => {
  assert(EVIDENCE_HEADING_MONTH.startsWith("WHAT THE ATHLETE ACTUALLY DID on the written days of that month"));
  assert(repoFile("supabase/functions/_shared/member-record-text.ts")!.includes('{ key: "did", title: EVIDENCE_HEADING_MONTH,'));
});

Deno.test("the evaluation follow-up quotes the evaluation the member was shown, by the one read", () => {
  const fn = repoFile("supabase/functions/lifecycle-nudges/index.ts")!;
  assert(fn.includes("pullShownEvaluation(supa, c.user_id, await pullArchivedAt(supa, c.user_id))"));
  assert(!fn.includes('.from("profile_evaluations")'));
  assert(fn.includes("eval_followup_evaluation_unread"));
});

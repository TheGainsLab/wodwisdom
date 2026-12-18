/**
 * metcon-dry-run — run the planner and the composer for one member and SAVE
 * NOTHING (metcon rebuild step 3, 2026-11-27).
 *
 * So the founder can read real plans and metcons before a change to what the
 * planner or composer is told reaches a member. It reads the member's
 * profile, numbers, saved requests and equipment NOW, read-only, exactly as a
 * build of their current month would, and runs the SAME planner and composer
 * code a build runs, with the same library draw. It writes to no table: no
 * program, no job, no audit log, no coach state, no snapshot.
 *
 * (Until 2026-12-01 it started from the inputs stored with the member's last
 * finished build. Those could be weeks old and hold things a build no longer
 * sends.)
 *
 * Service role only. Two steps, because the planner and the composer
 * together do not fit one request:
 *
 *   POST { "user_id": "...", "step": "plan" }
 *     → { skeleton, time_domains, hard_passed, hard_failures, counts }
 *   ONE planner call. To send a plan back the way a build does, call again
 *   with "retry_failures": the hard_failures, or [counts], from the reply.
 *
 *   POST { "user_id": "...", "step": "compose", "skeleton": <from plan>,
 *          "week": 1, "prior_pieces": [] }
 *     → { pieces, text, violations, warnings, retried, first_pass_violations }
 *   For week 2+, pass the earlier weeks' pieces as prior_pieces: the composer
 *   is shown them as the month so far, as in a real weekly job.
 *
 *   POST { "user_id": "...", "step": "day", "week": 1, "day": 2, "request": "..." }
 *     → what the program's day writer changes on that day for that request
 *       (day-writer.ts): the blocks it touched, before and after. Saves nothing.
 *
 *   POST { "user_id": "...", "step": "member" | "judge" | "compare", ... }
 *     → the test rig (coach-suite.ts): a simulated member's next message, a
 *       judge's verdict on a whole conversation, or two weeks side by side.
 *       Run by scripts/coach-suite/run.mjs. Saves nothing.
 *
 *   POST { "user_id": "...", "step": "evaluation" }
 *     → { evaluation, text, as_a_coach_sees_it, sent_back_for, still_wrong, on_file }
 *   The member's evaluation, written now by the same call the evaluation
 *   function makes (evaluation.ts), beside the one they have on file.
 *
 *   POST { "user_id": "...", "step": "write", "skeleton": <from plan>,
 *          "week": 1, "pieces": <from compose>, "prior_weeks": [] }
 *     → { text, checks_would_flag, week_written }
 *   The writer's week: every block of every day, with what the plan asked for
 *   beside it. The rewriter and the finish-time estimates are not run. What
 *   the member logged is not shown to the writer (a dry-run plan is not the
 *   plan they trained).
 */
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  evaluationAsText,
  evaluationTexts,
  generateEvaluation,
  loadEvaluationIntake,
  proseProblems,
  renderSavedEvaluationForCoach,
} from "../_shared/evaluation.ts";
import { pullArchivedAt, pullEvaluations } from "../_shared/member-record.ts";
import { memberProfileText, type MemberProfileRow } from "../_shared/profile-on-file.ts";
import { getDomainPack } from "../_shared/domain-packs/registry.ts";
import { callSkeletonWriter, callWeekFill } from "../_shared/engine/pipeline.ts";
import { renderWeekSchemesInPlace } from "../_shared/compose-block-scheme.ts";
import { formatSkeletonViolationsForRetry } from "../_shared/v3-skeleton-audits.ts";
import { planCounts, plannerDocument, plannerInputFor } from "../_shared/planner-inputs.ts";
import type { TrainingDesignInput } from "../_shared/training-design-input.ts";
import { buildWriterPayload, fetchMovementsByBlock, type WriterPayload } from "../_shared/build-writer-payload.ts";
import type { SkeletonOutput } from "../_shared/v3-output-schema.ts";
import {
  type ComposedMetcon,
  deriveMetconSlots,
  describeComposedPiece,
  normalizeMetconTimeDomains,
} from "../_shared/metcon-composer.ts";
import { timeDomainTable, weekAsText } from "../_shared/metcon-dry-run-text.ts";
import { pieceAsText, placeComposedMetcons, withoutComposedMetcons } from "../_shared/place-metcons.ts";
import { buildComposerInputs, composeMetconsForSlots } from "../_shared/compose-metcons.ts";
import { COMPOSER_ARTICLES, loadArticleBlock, loadExampleBlock, PLANNER_ARTICLES } from "../_shared/metcon-library.ts";
import { monthStoreFromRecord } from "../_shared/weekly-fill.ts";
import { priorWeeksFromRecord } from "../_shared/written-weeks.ts";

import { editViewFromRecord, loadDaysBlocks, sameWork } from "../_shared/block-edit.ts";
import { blockFormProblems, formSendBack, weekFormProblems } from "../_shared/form-check.ts";
import { readChatEvents } from "../_shared/chat-dry-run.ts";
import { savedRequestsBlock } from "../_shared/coach-notes.ts";
import { trainedDayLogs } from "../_shared/day-trained.ts";
import { loadMemberText, loadRecordForText, memberTextFromRecord, recordWithMonthPlan } from "../_shared/member-record-text.ts";
import { programTextFromRecord } from "../_shared/training-program.ts";
import {
  askJson, buildCompareMessage, buildJudgeMessage, buildMemberMessage, COMPARE_SYSTEM,
  JUDGE_MODELS, JUDGE_SYSTEM, MEMBER_MODEL, MEMBER_SYSTEM, type Turn,
} from "../_shared/coach-suite.ts";
import { loadDayWriterPayload, writeDayChange } from "../_shared/day-writer.ts";
import type { BlockPrescription } from "../_shared/v2-output-schema.ts";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const PACK = getDomainPack("crossfit@3");

function isServiceRole(header: string | null): boolean {
  const token = (header ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;
  if (token === SUPABASE_SERVICE_KEY) return true;
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return payload?.role === "service_role";
  } catch {
    return false;
  }
}

interface BuildInputs {
  payload: WriterPayload;
  tdi: TrainingDesignInput;
  programId: string;
  monthNumber: number;
}

/**
 * What a build of this member's current month would be given TODAY: their
 * profile, numbers, saved requests and equipment read now, read-only. It used
 * to reuse the inputs stored with their last finished build, which could be
 * weeks old and held things a build no longer sends (2026-12-01: the injury
 * avoid list removed that morning was still in two members' stored inputs).
 */
async function loadBuildInputs(supa: SupabaseClient, userId: string): Promise<BuildInputs | null> {
  const view = editViewFromRecord(await loadRecordForText(supa, userId));
  if (!view.position) return null;
  const { programId, month } = view.position;
  // The same options a build passes, plus readOnly.
  const built = await buildWriterPayload(supa, userId, {
    includeAllResults: false,
    includeEvaluations: true,
    monthNumber: month,
    programId,
    includeEngineTraining: true,
    readOnly: true,
  });
  const payload: WriterPayload = { ...built, vocabulary_by_block: await fetchMovementsByBlock(supa) };
  return { payload, tdi: plannerInputFor(payload), programId, monthNumber: month };
}

Deno.serve(async (req) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });
  if (!isServiceRole(req.headers.get("Authorization"))) return json({ error: "service role only" }, 401);
  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "send a JSON body" }, 400); }
  const userId = typeof body?.user_id === "string" ? body.user_id : "";
  const step = body?.step;
  const STEPS = ["plan", "compose", "write", "day", "chat", "member", "judge", "compare", "member_file", "evaluation", "review", "competition_workout"];
  if (!userId || !STEPS.includes(step)) {
    return json({ error: `send { "user_id": "...", "step": ${STEPS.map((x) => `"${x}"`).join(" | ")} }` }, 400);
  }

  // ── The whole chat, as a member would use it, saving nothing (2026-11-30) ──
  //   POST { "user_id": "...", "step": "chat", "question": "...",
  //          "history": [{role, content}...]?, "workout_id": "..."?, "preview": true?, "writer": true? }
  //     → { reply, changes, cards, receipt, seconds }
  // Founder: "testing needs to mirror what users do and test everything."
  // The block step above tests the block writer alone; the faults it missed
  // were in what the coach asked the writer for, in the steps before a save,
  // and in what the coach then told the member. This runs the real chat
  // function for the member in its dry-run mode: the same coach, the same
  // instructions, the same block writer, and no save of any kind.
  // "history" is the conversation so far, the new question last, as the app
  // sends it; "workout_id" makes it the coach on that program day.
  // ── What the competition service says about one workout (2026-12-18) ──
  //   POST { user_id, step: "competition_workout", competition_workout_id }
  //     → { detail, same_workout_in_catalog, catalog_rows, catalog_sample }
  // Reads only: no AI is called and nothing is saved. Asked to learn whether
  // the service says which field (men's or women's) a workout entry is.
  if (step === "competition_workout") {
    const id = typeof body?.competition_workout_id === "string" ? body.competition_workout_id.trim() : "";
    const baseUrl = Deno.env.get("COMPETITION_SERVICE_BASE_URL");
    const serviceKey = Deno.env.get("COMPETITION_SERVICE_KEY");
    if (!id || !baseUrl || !serviceKey) return json({ error: "competition_workout_id and the service settings are needed" }, 400);
    const get = async (path: string) => {
      try {
        const r = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, { headers: { "X-Service-Key": serviceKey }, signal: AbortSignal.timeout(10_000) });
        return { status: r.status, body: await r.json().catch(() => null) };
      } catch (e) { return { status: 0, body: null, error: (e as Error).message }; }
    };
    const detail = await get(`/workouts/${encodeURIComponent(id)}`);
    const list = await get("/workouts");
    // deno-lint-ignore no-explicit-any
    const lb: any = list.body;
    // deno-lint-ignore no-explicit-any
    const rows: any[] = Array.isArray(lb) ? lb : Array.isArray(lb?.workouts) ? lb.workouts : Array.isArray(lb?.results) ? lb.results : [];
    const mine = rows.find((r) => r?.competition_workout_id === id) ?? null;
    const same = mine ? rows.filter((r) => r?.season === mine.season && r?.stage === mine.stage && r?.ordinal === mine.ordinal && r?.workout_name === mine.workout_name) : [];
    return json({ detail, catalog_status: list.status, catalog_top_keys: lb && !Array.isArray(lb) ? Object.keys(lb) : null, catalog_rows: rows.length, same_workout_in_catalog: same, catalog_sample: rows.slice(0, 2) });
  }

  // ── What the workout briefing's AI is told about a member (2026-12-04) ──
  //   POST { user_id, step: "review" }
  //     → { member_text, parts, chat_profile_block }
  // Reads only: no AI is called and nothing is saved.
  if (step === "review") {
    try {
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/workout-review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, apikey: SUPABASE_SERVICE_KEY },
        body: JSON.stringify({ dry_run_user_id: userId }),
        signal: AbortSignal.timeout(60_000),
      });
      const text = await resp.text();
      let given: Record<string, unknown> | null = null;
      try { given = JSON.parse(text); } catch { /* not JSON */ }
      if (!resp.ok || !given || given.dry_run !== true) {
        return json({ error: `workout-review answered ${resp.status} without a dry run; deploy it and try again`, body: text.slice(0, 300) }, resp.ok ? 409 : 502);
      }
      return json(given);
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  if (step === "chat") {
    const question = typeof body.question === "string" ? body.question : "";
    if (!question.trim()) return json({ error: 'chat needs "question"' }, 400);
    const started = Date.now();
    try {
      // "preview": true runs the chat deployed as chat-preview (the code
      // being tested) and leaves the live chat alone.
      const chatFunction = body.preview === true ? "chat-preview" : "chat";
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/${chatFunction}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, apikey: SUPABASE_SERVICE_KEY },
        body: JSON.stringify({
          dry_run_user_id: userId,
          question,
          history: Array.isArray(body.history) ? body.history : [{ role: "user", content: question }],
          ...(typeof body.workout_id === "string" && body.workout_id ? { workout_id: body.workout_id } : {}),
          // An Engine day chat: "engine_day" is the day's position in the
          // member's program (what the day page sends), with the machine and
          // unit chosen there and, optionally, the page's target rows.
          ...(typeof body.engine_day === "number" && body.engine_day > 0 ? {
            engine_sequence_position: body.engine_day,
            ...(typeof body.engine_modality === "string" ? { engine_modality: body.engine_modality } : {}),
            ...(typeof body.engine_units === "string" ? { engine_units: body.engine_units } : {}),
            ...(typeof body.engine_target_pace === "number" ? { engine_target_pace: body.engine_target_pace } : {}),
            ...(Array.isArray(body.engine_screen_targets) ? { engine_screen_targets: body.engine_screen_targets } : {}),
          } : {}),
          // Unless "writer": true is sent, the run stops once the coach has
          // named the days: the day writer (one AI call per day) is skipped.
          dry_run_stop_at_days: body.writer !== true,
          // "prompt_only": true returns what the coach would be given and
          // stops there: the coach is not called.
          ...(body.prompt_only === true ? { dry_run_prompt_only: true } : {}),
          // "omit": ["THE ATHLETE'S EVALUATION"] leaves those sections out of
          // what the coach is given, for this one test question.
          ...(Array.isArray(body.omit) ? { dry_run_omit: body.omit } : {}),
          // "thinking": true gives the coach a private thinking step for
          // this one test question.
          ...(body.thinking === true ? { dry_run_thinking: true } : {}),
        }),
        signal: AbortSignal.timeout(140_000),
      });
      const text = await resp.text();
      if (!resp.ok) return json({ error: `chat answered ${resp.status}`, body: text.slice(0, 500) }, 502);
      if (body.prompt_only === true) {
        let given: Record<string, unknown> | null = null;
        try { given = JSON.parse(text); } catch { /* an older chat answers with a stream */ }
        if (!given || given.prompt_only !== true) {
          return json({ error: `${chatFunction} does not return its prompt yet; deploy it and try again`, ran: chatFunction }, 409);
        }
        return json({ question, ran: chatFunction, model: given.model, system: given.system, tools: given.tools, messages: given.messages, omitted: given.omitted, omit_not_found: given.omit_not_found, saved: "nothing", coach_called: false });
      }
      const events = readChatEvents(text);
      return json({
        seconds: Math.round((Date.now() - started) / 1000),
        question,
        ran: chatFunction,
        reply: events.reply,
        receipt: events.byType("change_applied"),
        changes: events.byType("dry_run_change"),
        lookups: events.byType("dry_run_lookup"),
        cards: [...events.byType("profile_proposal"), ...events.byType("note_proposal")],
        errors: events.byType("error"),
        saved: "nothing",
      });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e), seconds: Math.round((Date.now() - started) / 1000) }, 500);
    }
  }
  const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  // ── The member file, as every AI is to read it (stage 1a, 2026-12-01) ──
  //   POST { user_id, step: "member_file", library?: true }
  //     → { sections: [{ key, title, characters }], characters, text }
  // Reads only. See _shared/member-record-text.ts.
  if (step === "member_file") {
    try {
      const file = await loadMemberText(supa, userId, { library: body.library === true });
      // "week": N also shows what a week job writing week N of "month" (the
      // current month when not given) would be sent besides the file: the
      // earlier weeks as they stand and what was logged against them. No AI.
      let weekJob: unknown = undefined;
      if (Number.isInteger(body.week)) {
        const record = await loadRecordForText(supa, userId);
        const month = Number.isInteger(body.month) ? body.month : (editViewFromRecord(record).position?.month ?? 1);
        weekJob = {
          month,
          week: body.week,
          prior_weeks: priorWeeksFromRecord(record, month, body.week),
          month_plan_stored: !!monthStoreFromRecord(record, month),
        };
      }
      return json({
        sections: file.sections.map((x) => ({ key: x.key, title: x.title, characters: x.text.length })),
        characters: file.text.length,
        text: file.text,
        ...(weekJob ? { week_job: weekJob } : {}),
        saved: "nothing",
      });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  // ── The evaluation, written now (2026-12-03) ──
  //   POST { user_id, step: "evaluation" }
  // The same intake the evaluation function builds and the same AI call it
  // makes. Nothing is saved: no evaluation row, no new version of the
  // member's facts. What the member has on file is returned beside it, to
  // read the two together.
  if (step === "evaluation") {
    const started = Date.now();
    const seconds = () => Math.round((Date.now() - started) / 1000);
    try {
      const onFile = await pullEvaluations(supa, userId, await pullArchivedAt(supa, userId));
      let sentBackFor: string[] = [];
      // Exactly what the evaluation is given: tier 1, tier 2 and the
      // figures computed from them. Returned as `given`, to read beside it.
      const intake = await loadEvaluationIntake(supa, userId);
      const evaluation = await generateEvaluation(intake, (problems) => { sentBackFor = problems; });
      return json({
        seconds: seconds(),
        given: intake,
        evaluation,
        text: evaluationAsText(evaluation),
        as_a_coach_sees_it: renderSavedEvaluationForCoach({ structured: evaluation, analysis: null, created_at: null }).trim(),
        sent_back_for: sentBackFor,
        still_wrong: proseProblems(evaluationTexts(evaluation)),
        on_file: onFile.shown
          ? { written: onFile.shown.created_at, evaluation: onFile.shown.structured, text: onFile.shown.analysis }
          : null,
        saved: "nothing",
      });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e), seconds: seconds() }, 500);
    }
  }

  // ── One day, changed by the program's day writer (2026-12-01) ──
  //   POST { user_id, step: "day", week: 1, day: 2, request: "...", member_words?: "...", period?: "today only" }
  //     → { where, model, seconds, changed: [{ where, what_changed, was, now, purpose, form_problems, same_work }], nothing, error }
  // The same call a member's change makes (day-writer.ts), on a real day of
  // their current month. Nothing is saved.
  if (step === "day") {
    try {
      const request = typeof body.request === "string" ? body.request.trim() : "";
      if (!request || typeof body.week !== "number" || typeof body.day !== "number") return json({ error: 'day needs "week", "day" and "request"' }, 400);
      // The member record, read once: the program's days, which are trained,
      // and the member's file all come from it.
      const record = await loadRecordForText(supa, userId);
      const view = editViewFromRecord(record);
      if (!view.position) return json({ error: "this member has no program" }, 404);
      const rows = record.sections.program.data.days;
      const dayRow = (rows as Array<{ id: string; week_num: number; day_num: number; month_number?: number | null; status?: string | null }>)
        .find((r) => (r.month_number ?? 1) === view.position!.month && r.week_num === body.week && r.day_num === body.day && r.status !== "outline");
      if (!dayRow) return json({ error: "that day is not written in this member's current month" }, 404);
      const [payload, file, blocksByDay, examples, articles] = await Promise.all([
        loadDayWriterPayload(supa, userId, { programId: view.position.programId, month: view.position.month }, { readOnly: true }),
        Promise.resolve(memberTextFromRecord(record)),
        loadDaysBlocks(supa, [dayRow.id]),
        loadExampleBlock(supa),
        loadArticleBlock(supa, COMPOSER_ARTICLES),
      ]);
      const stored = blocksByDay.get(dayRow.id) ?? [];
      const blocks = stored.map((b) => {
        const { stimulus_note: purposeNow, ...original } = b.original as BlockPrescription & { stimulus_note?: string };
        return { id: b.id, original: original as BlockPrescription, purposeNow: purposeNow ?? "" };
      });
      const started = Date.now();
      const out = await writeDayChange({
        payload, memberFile: file.text, request, articles, examples,
        memberWords: typeof body.member_words === "string" ? [body.member_words] : [],
        period: typeof body.period === "string" ? body.period : "today only",
        weekNum: dayRow.week_num, monthNum: dayRow.month_number ?? 1, days: [{ dayNum: dayRow.day_num, blocks }],
      });
      const line = (b: BlockPrescription | null | undefined) => (b?.movements ?? []).map((m) => {
        const r = Array.isArray(m.rep_scheme) && m.rep_scheme.length ? m.rep_scheme.join("-") : m.reps ?? m.calories ?? (m.distance != null ? `${m.distance}${m.distance_unit ?? ""}` : m.time_seconds != null ? `${m.time_seconds}s` : "");
        return `${m.movement}${m.sets ? ` ${m.sets}x` : " "}${r}${m.weight != null ? ` @ ${m.weight}${m.weight_unit ?? ""}` : ""}`;
      });
      return json({
        where: `Week ${dayRow.week_num} Day ${dayRow.day_num}`,
        model: out.model,
        seconds: Math.round((Date.now() - started) / 1000),
        request,
        day_as_written: stored.map((b) => ({ block_type: b.original.block_type, movements: line(b.original) })),
        changed: out.changed.map((c) => {
          const before = stored.find((b) => b.id === c.block_id)!.original;
          return {
            where: before.block_type, what_changed: c.what_changed, was: line(before), now: line(c.block), purpose: c.purpose,
            form_problems: blockFormProblems(c.block), same_work: sameWork(before, c.block), block: c.block,
          };
        }),
        nothing: out.nothing[dayRow.day_num] || null,
        lowered: out.lowered ?? [],
        error: out.error ?? null,
        saved: "nothing",
      });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  // ── The test rig: a simulated member, a judge, a comparer (2026-11-30) ──
  // See _shared/coach-suite.ts. Each is one short AI call that reads the
  // member's real program and profile and saves nothing; the conversation
  // itself runs through the chat step above, one turn per request.
  //   POST { user_id, step: "member", situation, transcript: [{role, text}], where: "tab" | "day" }
  //     → { message, done, intent, model, workout_id, position, has_written_days, not_applicable }
  //   POST { user_id, step: "judge", situation, notes?, intent, transcript, changes, cards }
  //     → { verdict, summary, faults, good, model }
  //   POST { user_id, step: "compare", a, b }
  //     → { better, summary, by_block, reasons, faults_a, faults_b, model }
  if (step === "member" || step === "judge" || step === "compare") {
    try {
      const transcript: Turn[] = (Array.isArray(body.transcript) ? body.transcript : [])
        // deno-lint-ignore no-explicit-any
        .filter((t: any) => (t?.role === "member" || t?.role === "coach") && typeof t?.text === "string");
      const situation = typeof body.situation === "string" ? body.situation : "";
      // The member's profile, as the coach is shown it: read from the member
      // record and written out by the one function the chat uses (2026-12-06).
      // It used to be a database row read here, so the rehearsal's member and
      // judge saw the profile in a different form from the coach they check.
      // A read that FAILED stops the step: a rehearsal on an empty profile
      // would mislead.
      const record = await loadRecordForText(supa, userId);
      const profileRead = record.sections.profile;
      if (profileRead.status === "failed") {
        return json({ error: "the member's profile could not be read; nothing was run", detail: profileRead.error ?? null }, 503);
      }
      const profileText = memberProfileText(profileRead.data as MemberProfileRow | null);
      const profile = profileText ? `THEIR PROFILE (what they have saved, in the order the intake asks it):\n${profileText}` : "";

      if (step === "compare") {
        if (typeof body.a !== "string" || typeof body.b !== "string") return json({ error: 'compare needs "a" and "b"' }, 400);
        const out = await askJson({ models: JUDGE_MODELS, system: COMPARE_SYSTEM, user: buildCompareMessage({ member: profile, a: body.a, b: body.b }), maxTokens: 3000 });
        return json({ ...(out.json ?? {}), model: out.model, error: out.error ?? null });
      }

      if (!situation.trim()) return json({ error: `${step} needs "situation"` }, 400);
      // Their program, which days are trained and their saved requests: all
      // from the member record, in the words the coach is given.
      const program = programTextFromRecord(record);
      const view = editViewFromRecord(record);
      // Which days are trained and which are not: facts, as the coach is given them.
      const position = view.facts;
      let savedRequests = "", trained = "";
      if (view.position) {
        const p = view.position;
        savedRequests = savedRequestsBlock(record.sections.saved_requests.data, "coach", { programId: p.programId, month: p.month }).text;
        const done = trainedDayLogs(record.sections.trained.data.logs, record.sections.trained.data.savedBlocks);
        trained = record.sections.program.data.days
          .filter((r) => (r.month_number ?? 1) === p.month && r.status !== "outline" && done.has(r.id))
          .sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num)
          .map((d) => `Week ${d.week_num} Day ${d.day_num}`).join(", ");
      }

      if (step === "member") {
        // The day chat opens on the first written day they have not trained.
        const workoutId: string | null = view.days[0]?.id ?? null;
        const out = await askJson({ models: [MEMBER_MODEL], system: MEMBER_SYSTEM, user: buildMemberMessage({ situation, profile, savedRequests, trained, program, position, transcript }), maxTokens: 800 });
        return json({
          message: typeof out.json?.message === "string" ? out.json.message : "",
          done: out.json?.done === true,
          not_applicable: out.json?.not_applicable === true ? String(out.json?.reason ?? "does not apply") : null,
          intent: out.json?.intent ?? null,
          model: out.model,
          error: out.error ?? null,
          said_instead: out.text ?? null,
          workout_id: workoutId,
          position,
          has_written_days: view.days.length > 0,
        });
      }

      const out = await askJson({
        models: JUDGE_MODELS,
        system: JUDGE_SYSTEM,
        user: buildJudgeMessage({
          situation,
          notes: typeof body.notes === "string" ? body.notes : undefined,
          intent: body.intent ?? null,
          member: profile,
          program,
          position,
          savedRequests,
          trained,
          transcript,
          changes: Array.isArray(body.changes) ? body.changes : [],
          cards: Array.isArray(body.cards) ? body.cards : [],
        }),
        maxTokens: 3000,
      });
      return json({ ...(out.json ?? {}), model: out.model, error: out.error ?? null });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  try {
    const build = await loadBuildInputs(supa, userId);
    if (!build) return json({ error: "this member has no program to plan a month for" }, 404);
    const from = { program_id: build.programId, month_number: build.monthNumber, inputs: "read now, as a build reads them" };

    if (step === "plan") {
      // As a build does: the member's file, where each lift stands, the
      // skill ratings, and the planner's article.
      const file = await loadMemberText(supa, userId);
      const doc = plannerDocument(file.text, await loadArticleBlock(supa, PLANNER_ARTICLES));
      // ONE planner call per request. A build makes the first call and, on a
      // miss, sends the plan back; both do not fit in a single web request
      // here (Supabase ends a request after 150 seconds). So this step
      // returns the plan with everything the checks found, and the caller
      // sends it back by calling again with "retry_failures" set to the
      // "hard_failures" (or the "counts") it was given.
      const retryFailures = Array.isArray(body.retry_failures) ? body.retry_failures : [];
      const skeleton = await callSkeletonWriter(
        build.tdi,
        retryFailures.length ? formatSkeletonViolationsForRetry(retryFailures) : "",
        PACK,
        doc,
      );
      // The hard plan checks (a build retries on these, up to 3 planner calls).
      const hard = PACK.audits.runSkeleton({ skeleton, daysPerWeek: build.tdi.days_per_week, trainingDesignInput: build.tdi });
      // The counts (a build sends these back once, then accepts).
      const counts = planCounts(skeleton);
      return json({
        dry_run: true, saved: "nothing", from,
        sent_back_with: retryFailures.length,
        time_domains: timeDomainTable(skeleton),
        hard_passed: hard.passed,
        hard_failures: hard.passed ? [] : hard.failures,
        counts,
        skeleton,
      });
    }

    if (step === "write") {
      // The week, exactly as a build makes it: the writer writes every block
      // but the metcon, and the composer's metcons are put in as written.
      // The rewriter and the finish-time estimates are NOT run.
      if (!body.skeleton?.weeks) return json({ error: 'write needs "skeleton": the skeleton returned by the plan step' }, 400);
      const skeleton = normalizeMetconTimeDomains(body.skeleton as SkeletonOutput);
      const week = Number.isInteger(body.week) ? body.week : 1;
      const pieces: ComposedMetcon[] = (Array.isArray(body.pieces) ? body.pieces : []).filter((p: ComposedMetcon) => p.week_num === week);
      const priorWeeks = Array.isArray(body.prior_weeks) ? body.prior_weeks : [];
      // To see a send-back as a build makes one: pass "send_back": { "problems":
      // [lines], "as_written": <the week_written of an earlier call> }. The
      // week writer is then shown its week and those lines, exactly as in a build.
      const sb = body.send_back;
      const composedDaysForSendBack = new Set(pieces.map((m) => m.day_num));
      const sentBack = sb && Array.isArray(sb.problems) && sb.problems.length > 0 && sb.as_written
        ? formSendBack(sb.problems, withoutComposedMetcons(sb.as_written, composedDaysForSendBack))
        : "";
      // The plan the week is written from is the one passed in: it is put in
      // the record, so the member's text shows it as a build's text does.
      const writerFile = memberTextFromRecord(recordWithMonthPlan(await loadRecordForText(supa, userId), build.monthNumber, skeleton)).text;
      const wk = await callWeekFill(build.payload, skeleton, week, priorWeeks, sentBack, PACK, pieces, writerFile, build.monthNumber);
      // What the week writer itself returned for a metcon (its form offers none).
      const writerWroteMetcon = (wk.days ?? []).filter((d) => (d.blocks ?? []).some((b) => b.block_type === "metcon")).map((d) => d.day_num);
      placeComposedMetcons(wk, pieces, (skeleton.weeks ?? []).find((w) => w.week_num === week)?.days ?? null);
      renderWeekSchemesInPlace(wk);
      // THE form check, as a build runs it on the week writer's work (a
      // composed metcon is the composer's to answer for). A build would send
      // these lines back to the week writer once.
      const composedDays = new Set(pieces.map((m) => m.day_num));
      const audit = { failures: weekFormProblems(wk, {
        daysPerWeek: build.payload.training_context.days_per_week,
        planDays: (skeleton.weeks ?? []).find((w) => w.week_num === week)?.days ?? null,
        leaveOut: (dayNum, block) => block.block_type === "metcon" && composedDays.has(dayNum),
      }) };
      const skeletonWeek = (skeleton.weeks ?? []).find((w) => w.week_num === week);
      return json({
        dry_run: true, saved: "nothing", from, week,
        list_by_block: build.payload.vocabulary_by_block != null,
        composed_metcons_given: pieces.length,
        sent_back: sentBack !== "",
        week_writer_wrote_a_metcon_on_days: writerWroteMetcon,
        would_be_sent_back_with: audit.failures,
        text: weekAsText(wk, skeletonWeek),
        week_written: wk,
      });
    }

    // step === "compose"
    if (!body.skeleton?.weeks) return json({ error: 'compose needs "skeleton": the skeleton returned by the plan step' }, 400);
    const skeleton = normalizeMetconTimeDomains(body.skeleton as SkeletonOutput);
    const week = Number.isInteger(body.week) ? body.week : 1;
    const priorPieces: ComposedMetcon[] = Array.isArray(body.prior_pieces) ? body.prior_pieces : [];
    const slots = deriveMetconSlots(skeleton);
    const [examples, articles] = await Promise.all([loadExampleBlock(supa), loadArticleBlock(supa, COMPOSER_ARTICLES)]);
    const composed = await composeMetconsForSlots({
      inputs: buildComposerInputs(build.payload, build.tdi, { examples, articles, memberFile: (await loadMemberText(supa, userId)).text }),
      slots: slots.filter((s) => s.week_num === week),
      priorSlots: slots.filter((s) => s.week_num < week),
      priorPieces: priorPieces.filter((p) => p.week_num < week),
      auditOpts: { engineActive: build.payload.engine_active },
      logPrefix: "[metcon-dry-run]",
    });
    return json({
      dry_run: true, saved: "nothing", from, week,
      examples_loaded: examples !== "", articles_loaded: articles !== "",
      sent_back: composed.retried,
      first_pass_violations: composed.firstPassViolations,
      violations: composed.violations,
      empty_slots: composed.emptySlots,
      warnings: composed.warnings,
      text: composed.pieces.map(pieceAsText).join("\n\n"),
      pieces: composed.pieces,
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});

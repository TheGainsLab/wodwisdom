/**
 * metcon-dry-run — run the planner and the composer for one member and SAVE
 * NOTHING (metcon rebuild step 3, 2026-11-27).
 *
 * So the founder can read real metcons before a change to what the planner
 * or composer is told reaches a member. It reads the member's most recent
 * finished build (program_jobs.resume_state: the payload, coach state and
 * plan inputs that build used) and runs the SAME planner and composer code a
 * build runs, with the same library draw. It writes to no table: no program,
 * no job, no audit log, no coach state.
 *
 * Because it starts from the last build's stored inputs, a profile change
 * made since that build is not reflected. The movement list is the one
 * exception: it is read fresh, as a build reads it.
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
 *   POST { "user_id": "...", "step": "block", "block_id": "...", "change": "..." }
 *     → the block as the program's block writer rewrites it (block-writer.ts),
 *       with what it was, the model, the seconds taken. Saves nothing.
 *
 *   POST { "user_id": "...", "step": "member" | "judge" | "compare", ... }
 *     → the test rig (coach-suite.ts): a simulated member's next message, a
 *       judge's verdict on a whole conversation, or two weeks side by side.
 *       Run by scripts/coach-suite/run.mjs. Saves nothing.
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
import { getDomainPack } from "../_shared/domain-packs/registry.ts";
import { auditOutput, callSkeletonWriter, callWeekFill } from "../_shared/engine/pipeline.ts";
import { renderWeekSchemesInPlace } from "../_shared/compose-block-scheme.ts";
import { formatSkeletonViolationsForRetry } from "../_shared/v3-skeleton-audits.ts";
import { planCounts, plannerDocument, tdiForPlanner } from "../_shared/planner-inputs.ts";
import type { CoachStateContent } from "../_shared/coach-state.ts";
import type { TrainingDesignInput } from "../_shared/training-design-input.ts";
import { fetchMovementsByBlock, fetchVocabulary, movementListFor, type WriterPayload } from "../_shared/build-writer-payload.ts";
import type { SkeletonOutput } from "../_shared/v3-output-schema.ts";
import {
  type ComposedMetcon,
  deriveMetconSlots,
  describeComposedPiece,
  normalizeMetconTimeDomains,
} from "../_shared/metcon-composer.ts";
import { pieceAsText, timeDomainTable, weekAsText } from "../_shared/metcon-dry-run-text.ts";
import { buildComposerInputs, composeMetconsForSlots } from "../_shared/compose-metcons.ts";
import { COMPOSER_ARTICLES, loadArticleBlock, loadExampleBlock, PLANNER_ARTICLES } from "../_shared/metcon-library.ts";
import { loadMonthStore } from "../_shared/weekly-fill.ts";

import { loadEditView, loadOwnedBlock, positionLine, sameWork, validateBlockProposal } from "../_shared/block-edit.ts";
import { readChatEvents } from "../_shared/chat-dry-run.ts";
import { buildCoachNotesBlock } from "../_shared/coach-notes.ts";
import { loadTrainedDayLogs } from "../_shared/day-trained.ts";
import { buildMemberFile } from "../_shared/member-file.ts";
import { fetchAndFormatProgramContext } from "../_shared/training-program.ts";
import {
  askJson, buildCompareMessage, buildJudgeMessage, buildMemberMessage, COMPARE_SYSTEM,
  JUDGE_MODELS, JUDGE_SYSTEM, MEMBER_MODEL, MEMBER_SYSTEM, type Turn,
} from "../_shared/coach-suite.ts";
import { writeBlock } from "../_shared/block-writer.ts";
import { composedOf, planDayOf } from "../_shared/block-writer-context.ts";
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

interface StoredBuild {
  job_id: string;
  built_at: string;
  payload: WriterPayload;
  coachState: CoachStateContent | null;
  tdi: TrainingDesignInput;
  programId: string | null;
  monthNumber: number;
}

/** The member's most recent finished build that still holds its inputs. */
async function loadLastBuild(supa: SupabaseClient, userId: string): Promise<StoredBuild | null> {
  const { data, error } = await supa
    .from("program_jobs")
    .select("id, created_at, resume_state")
    .eq("user_id", userId)
    .eq("status", "complete")
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw new Error(`reading the member's builds failed: ${error.message}`);
  // deno-lint-ignore no-explicit-any
  for (const row of (data ?? []) as any[]) {
    const rs = row.resume_state;
    if (rs?.payload && rs?.trainingDesignInput) {
      return {
        job_id: row.id,
        built_at: row.created_at,
        payload: rs.payload,
        coachState: rs.coachState ?? null,
        tdi: rs.trainingDesignInput,
        programId: rs.continuation?.programId ?? rs.programId ?? null,
        monthNumber: rs.continuation?.monthNumber ?? 1,
      };
    }
  }
  return null;
}

Deno.serve(async (req) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });
  if (!isServiceRole(req.headers.get("Authorization"))) return json({ error: "service role only" }, 401);
  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "send a JSON body" }, 400); }
  const userId = typeof body?.user_id === "string" ? body.user_id : "";
  const step = body?.step;
  const STEPS = ["plan", "compose", "write", "block", "chat", "member", "judge", "compare", "member_file"];
  if (!userId || !STEPS.includes(step)) {
    return json({ error: `send { "user_id": "...", "step": ${STEPS.map((x) => `"${x}"`).join(" | ")} }` }, 400);
  }

  // ── The whole chat, as a member would use it, saving nothing (2026-11-30) ──
  //   POST { "user_id": "...", "step": "chat", "question": "...",
  //          "history": [{role, content}...]?, "workout_id": "..."? }
  //     → { reply, changes, cards, receipt, seconds }
  // Founder: "testing needs to mirror what users do and test everything."
  // The block step above tests the block writer alone; the faults it missed
  // were in what the coach asked the writer for, in the steps before a save,
  // and in what the coach then told the member. This runs the real chat
  // function for the member in its dry-run mode: the same coach, the same
  // instructions, the same block writer, and no save of any kind.
  // "history" is the conversation so far, the new question last, as the app
  // sends it; "workout_id" makes it the coach on that program day.
  if (step === "chat") {
    const question = typeof body.question === "string" ? body.question : "";
    if (!question.trim()) return json({ error: 'chat needs "question"' }, 400);
    const started = Date.now();
    try {
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, apikey: SUPABASE_SERVICE_KEY },
        body: JSON.stringify({
          dry_run_user_id: userId,
          question,
          history: Array.isArray(body.history) ? body.history : [{ role: "user", content: question }],
          ...(typeof body.workout_id === "string" && body.workout_id ? { workout_id: body.workout_id } : {}),
        }),
        signal: AbortSignal.timeout(140_000),
      });
      const text = await resp.text();
      if (!resp.ok) return json({ error: `chat answered ${resp.status}`, body: text.slice(0, 500) }, 502);
      const events = readChatEvents(text);
      return json({
        seconds: Math.round((Date.now() - started) / 1000),
        question,
        reply: events.reply,
        receipt: events.byType("change_applied"),
        changes: events.byType("dry_run_change"),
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
  // Reads only. See _shared/member-file.ts.
  if (step === "member_file") {
    try {
      const file = await buildMemberFile(supa, userId, { library: body.library === true });
      return json({
        sections: file.sections.map((x) => ({ key: x.key, title: x.title, characters: x.text.length })),
        characters: file.text.length,
        text: file.text,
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
      const { data: profile } = await supa
        .from("athlete_profiles")
        .select("lifts, skills, conditioning, bodyweight, units, gender, age, days_per_week, goal, injuries_constraints, session_length_minutes, height, equipment, injuries_structured, coaching_intake_raw")
        .eq("user_id", userId)
        .maybeSingle();

      if (step === "compare") {
        if (typeof body.a !== "string" || typeof body.b !== "string") return json({ error: 'compare needs "a" and "b"' }, 400);
        const out = await askJson({ models: JUDGE_MODELS, system: COMPARE_SYSTEM, user: buildCompareMessage({ member: profile, a: body.a, b: body.b }), maxTokens: 3000 });
        return json({ ...(out.json ?? {}), model: out.model, error: out.error ?? null });
      }

      if (!situation.trim()) return json({ error: `${step} needs "situation"` }, 400);
      const [program, view] = await Promise.all([fetchAndFormatProgramContext(supa, userId), loadEditView(supa, userId)]);
      const position = view.position ? positionLine(view.position) : "";
      // What the coach can see and the program text does not say: the member's
      // saved requests, and which days of this month are already trained.
      let savedRequests = "", trained = "";
      if (view.position) {
        const p = view.position;
        savedRequests = (await buildCoachNotesBlock(supa, userId, "coach", { programId: p.programId, month: p.month })).text;
        const { data: rows } = await supa
          .from("program_workouts").select("id, week_num, day_num, month_number, status").eq("program_id", p.programId);
        const days = ((rows ?? []) as Array<{ id: string; week_num: number; day_num: number; month_number: number | null; status: string | null }>)
          .filter((r) => (r.month_number ?? 1) === p.month && r.status !== "outline");
        const done = await loadTrainedDayLogs(supa, userId, days.map((d) => d.id));
        trained = days.filter((d) => done.has(d.id))
          .sort((a, b) => a.week_num - b.week_num || a.day_num - b.day_num)
          .map((d) => `Week ${d.week_num} Day ${d.day_num}`).join(", ");
      }

      if (step === "member") {
        // The day chat opens on the member's next session.
        let workoutId: string | null = null;
        const p = view.position;
        if (p && p.trainingWeek != null && p.nextDay != null) {
          // Week and day numbers repeat every month: the day is this month's.
          const { data: days } = await supa
            .from("program_workouts").select("id, month_number")
            .eq("program_id", p.programId).eq("week_num", p.trainingWeek).eq("day_num", p.nextDay)
            .neq("status", "outline");
          const day = ((days ?? []) as Array<{ id: string; month_number: number | null }>).find((d) => (d.month_number ?? 1) === p.month);
          workoutId = day?.id ?? null;
        }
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
          has_written_days: view.blocks.length > 0,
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
    const build = await loadLastBuild(supa, userId);
    if (!build) return json({ error: "this member has no finished build with stored inputs to run from" }, 404);
    // The movement list is read fresh, as a build reads it: the stored build
    // holds the list as it was on the day it ran, so a change to the list
    // made since would not show in the dry run.
    const listNow = await fetchVocabulary(supa);
    if (listNow.length > 0) {
      build.payload = { ...build.payload, vocabulary: listNow, vocabulary_by_block: await fetchMovementsByBlock(supa) };
      // As a build does: the planner is shown the strength and skills part.
      build.tdi = { ...build.tdi, vocabulary: movementListFor(build.payload, ["strength", "skills"]) };
    }
    // As a build does: the planner is not given a skill area, a strength area
    // or the strength emphasis. (A build stored before 2026-11-28 holds them.)
    build.tdi = tdiForPlanner(build.tdi);
    const from = { job_id: build.job_id, built_at: build.built_at, month_number: build.monthNumber };

    // ── One block, rewritten by the program's block writer (2026-11-30) ──
    //   POST { "user_id": "...", "step": "block", "block_id": "...", "change": "what must change" }
    //     → { where, model, was, now, purpose, form_problems, same_work, block }
    // The same call a coach's change makes (block-writer.ts), on a real block
    // of the member's program, with the stored plan and composed metcon.
    // Nothing is saved: the block in the program is left as it is.
    if (step === "block") {
      const blockId = typeof body.block_id === "string" ? body.block_id : "";
      const change = typeof body.change === "string" ? body.change.trim() : "";
      if (!blockId || !change) return json({ error: 'block needs "block_id" and "change"' }, 400);
      const owned = await loadOwnedBlock(supa, blockId, userId);
      if (!owned) return json({ error: "that block is not in this member's current program" }, 404);
      const { data: day } = await supa
        .from("program_workouts").select("id, program_id, week_num, day_num, month_number").eq("id", owned.programWorkoutId).maybeSingle();
      const d = (day ?? {}) as { program_id?: string; week_num?: number; day_num?: number; month_number?: number | null };
      const { data: month } = await supa
        .from("program_month_skeletons").select("skeleton, composed_metcons")
        .eq("program_id", d.program_id ?? "").eq("month_number", d.month_number ?? 1).maybeSingle();
      const { data: dayBlocks } = await supa
        .from("program_blocks_v2")
        .select("id, block_type, block_scheme, sort_order, program_movements_v2(movement, sort_order)")
        .eq("program_workout_id", owned.programWorkoutId).order("sort_order");
      type DayRow = { id: string; block_type: string; block_scheme: string | null; program_movements_v2: Array<{ movement: string; sort_order: number }> | null };
      const names = (b: DayRow) => [...(b.program_movements_v2 ?? [])].sort((x, y) => x.sort_order - y.sort_order).map((m) => m.movement).join(", ");
      const { stimulus_note: _purpose, ...original } = owned.original as BlockPrescription & { stimulus_note?: string };
      const stored = (month ?? {}) as { skeleton?: unknown; composed_metcons?: unknown };
      const started = Date.now();
      const out = await writeBlock({
        payload: build.payload,
        memberFile: (await buildMemberFile(supa, userId)).text,
        memberWords: typeof body.member_words === "string" ? [body.member_words] : [],
        period: typeof body.period === "string" ? body.period : "today only",
        planDay: planDayOf(stored.skeleton, d.week_num, d.day_num),
        weekNum: d.week_num ?? null,
        dayNum: d.day_num ?? null,
        original: original as BlockPrescription,
        restOfDay: ((dayBlocks ?? []) as DayRow[]).filter((b) => b.id !== blockId).map((b) => `${b.block_type}: ${names(b)}${b.block_scheme ? ` (${b.block_scheme})` : ""}`),
        change,
        composed: original.block_type === "metcon" ? composedOf(stored.composed_metcons, d.week_num, d.day_num) : null,
      });
      const line = (b: BlockPrescription | null) => (b?.movements ?? []).map((m) => {
        const r = Array.isArray(m.rep_scheme) && m.rep_scheme.length ? m.rep_scheme.join("-") : m.reps ?? m.calories ?? (m.distance != null ? `${m.distance}${m.distance_unit ?? ""}` : m.time_seconds != null ? `${m.time_seconds}s` : "");
        return `${m.movement}${m.sets ? ` ${m.sets}x` : " "}${r}${m.weight != null ? ` @ ${m.weight}${m.weight_unit ?? ""}` : ""}${m.counts_toward ? ` [${m.counts_toward}]` : ""}`;
      });
      return json({
        from,
        where: `Week ${d.week_num} Day ${d.day_num} ${original.block_type}`,
        model: out.model,
        seconds: Math.round((Date.now() - started) / 1000),
        change,
        was: line(original as BlockPrescription),
        now: line(out.block),
        purpose: out.purpose,
        error: out.error ?? null,
        form_problems: out.block ? validateBlockProposal(out.block) : [],
        same_work: out.block ? sameWork(original as BlockPrescription, out.block) : null,
        block: out.block,
        saved: "nothing",
      });
    }

    if (step === "plan") {
      // As a build does: the coach state without its skill areas, the
      // athlete's skills, and the planner's article.
      const doc = plannerDocument(build.coachState, build.payload, await loadArticleBlock(supa, PLANNER_ARTICLES));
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
      // The writer, for one week, exactly as a build calls it: the plan, that
      // week's composed metcons, and the weeks before it. The rewriter and the
      // finish-time estimates are NOT run, so this is the writer's own work.
      if (!body.skeleton?.weeks) return json({ error: 'write needs "skeleton": the skeleton returned by the plan step' }, 400);
      const skeleton = normalizeMetconTimeDomains(body.skeleton as SkeletonOutput);
      const week = Number.isInteger(body.week) ? body.week : 1;
      const pieces: ComposedMetcon[] = (Array.isArray(body.pieces) ? body.pieces : []).filter((p: ComposedMetcon) => p.week_num === week);
      const priorWeeks = Array.isArray(body.prior_weeks) ? body.prior_weeks : [];
      const wk = await callWeekFill(build.payload, skeleton, week, priorWeeks, "", PACK, pieces, (await buildMemberFile(supa, userId)).text);
      renderWeekSchemesInPlace(wk);
      // As a build does: the composer's purpose goes on the metcon block.
      for (const m of pieces) {
        const metconBlock = wk.days?.find((d) => d.day_num === m.day_num)?.blocks?.find((b) => b.block_type === "metcon");
        if (metconBlock && m.stimulus_note?.trim()) (metconBlock as { stimulus_note?: string }).stimulus_note = m.stimulus_note.trim().slice(0, 500);
      }
      // What the checks after the writer would send for a rewrite. Listed, not acted on.
      const audit = auditOutput({ month_plan: skeleton.month_plan, weeks: [wk] } as never, build.payload, skeleton, PACK, 1);
      const skeletonWeek = (skeleton.weeks ?? []).find((w) => w.week_num === week);
      return json({
        dry_run: true, saved: "nothing", from, week,
        list_by_block: build.payload.vocabulary_by_block != null,
        composed_metcons_given: pieces.length,
        checks_would_flag: (audit as { failures?: unknown }).failures ?? audit,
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
    let previousCycleMetcons: string[] = [];
    if (build.programId && build.monthNumber > 1) {
      const last = await loadMonthStore(supa, build.programId, build.monthNumber - 1).catch(() => null);
      previousCycleMetcons = (last?.composed_metcons ?? []).map(describeComposedPiece);
    }
    const composed = await composeMetconsForSlots({
      inputs: buildComposerInputs(build.payload, build.tdi, { examples, articles, previousCycleMetcons, memberFile: (await buildMemberFile(supa, userId)).text }),
      slots: slots.filter((s) => s.week_num === week),
      priorSlots: slots.filter((s) => s.week_num < week),
      priorPieces: priorPieces.filter((p) => p.week_num < week),
      auditOpts: { engineActive: build.payload.engine_training != null },
      logPrefix: "[metcon-dry-run]",
    });
    return json({
      dry_run: true, saved: "nothing", from, week,
      examples_loaded: examples !== "", articles_loaded: articles !== "", last_month_pieces: previousCycleMetcons.length,
      sent_back: composed.retried,
      first_pass_violations: composed.firstPassViolations,
      violations: composed.violations,
      warnings: composed.warnings,
      text: composed.pieces.map(pieceAsText).join("\n\n"),
      pieces: composed.pieces,
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});

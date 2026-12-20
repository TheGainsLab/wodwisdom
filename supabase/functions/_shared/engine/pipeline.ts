/**
 * engine/pipeline.ts — the sport-agnostic generation pipeline (Engine core).
 *
 * Extracted from generate-program-v3 (writer calls + audit/surgical recovery loops
 * + benchmark recompute) so both the wodwisdom dispatcher and the standalone Engine
 * entrypoint (engine-generate) consume ONE implementation. Behavior is identical to
 * the pre-extraction generate-program-v3 (docs/portfolio/ENGINE_EXTRACTION.md).
 *
 * These functions are the CONTROL PLANE: LLM I/O, audit orchestration, surgical
 * recovery, benchmark recompute. All SPORT-COUPLED content (prompts, tool schemas,
 * audit rules, recovery helpers) arrives via the injected `DomainPack` — this file
 * imports ZERO sport modules at runtime (only the pack TYPE, which is erased). A new
 * sport is a new pack, no change here. DB-coupled glue (buildWriterPayload,
 * coach-state persistence, saveProgramV3, the program_jobs dispatcher) stays
 * surface-side in generate-program-v3.
 */

import { writeLoads } from "../written-loads.ts";
import { requireUnits } from "../units-on-file.ts";
import { TWO_DAY_FILL_ADDENDUM } from "../v2-system-prompt.ts";
import type { WriterPayload } from "../build-writer-payload.ts";
import type { TrainingDesignInput } from "../training-design-input.ts";
import type { SkeletonOutput } from "../v3-output-schema.ts";
import type { WriterOutput, WeekPrescription } from "../v2-output-schema.ts";
import { MONTH_PLAN_TITLE } from "../training-program.ts";
import type { SkeletonAuditResult } from "../v3-skeleton-audits.ts";
import { weekFormProblems } from "../form-check.ts";
import { pieceAsText } from "../place-metcons.ts";
import type { BenchmarkMember, BlockLocation } from "../compute-block-benchmark.ts";
import type { Gender } from "../compute-benchmarks.ts";
import type { DomainPack } from "../domain-packs/types.ts";
import type { ComposedMetcon } from "../metcon-composer.ts";
import { MODELS } from "../model-profiles.ts";
import { weekLabel } from "../program-position-answer.ts";
import { COUNTS_TOWARD_INSTRUCTION } from "../counts-toward.ts";
import { normalizeMetconTimeDomains } from "../metcon-composer.ts";
import { HOW_TO_READ_THE_FILE, memberFileBlock, WRITER_RULE_BARBELL_MAX, WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_ON_BARBELL, WRITER_RULE_SKILL_CAPS_FIRST, WRITER_RULE_WORK } from "../writer-rules.ts";

/** Failure list shape from a hard-audit run (type-only; erased at runtime). */

// Pipeline-family key (program generation / evals) for spend attribution;
// falls back to the shared key so a missing secret never breaks generation.
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY_PIPELINE") ?? Deno.env.get("ANTHROPIC_API_KEY");
const MODEL = MODELS.sonnet;
// Week-fill seat (2026-11-14): gated move to Sonnet 5.5. Set the WEEK_FILL_MODEL
// function secret to MODELS.sonnet5's id to run the fill there; unset, the fill
// stays on MODELS.sonnet. Sonnet 5.5 rejects forced tool_choice (probe
// 2026-11-14: `tool` and `any` both 400; `auto` works and calls the tool when
// told to), so the 5.x path sends `auto` plus an instruction, and a reply with
// no tool call is retried once with a nudge. Flip the default here once the
// weekly fills on the test athlete read well; then drop the secret.
const WEEK_FILL_MODEL = Deno.env.get("WEEK_FILL_MODEL") || MODEL;
const WEEK_FILL_FORCED_TOOL_OK = WEEK_FILL_MODEL === MODEL; // 4.x accepts forced tool_choice
const WEEK_FILL_TOOL_INSTRUCTION =
  "\n\nREPLY FORMAT: your ONLY valid reply is a single call to the emit_week tool with the complete week. Never answer in prose.";
// 2026-08 adoption: the skeleton is the judgment-translation layer — it reads
// the full CoachState document and structures the cycle. Frontier model per the
// shadow-test series (clean sweeps on rules + letter fidelity); the week-fill
// stays on Sonnet (pure execution). Fable emits longer skeletons (~7-9K tokens)
// less reliably — hence the 16K budget and the structural repair below.
const SKELETON_MODEL = MODELS.fable;
export const MAX_SKELETON_ATTEMPTS = 3;
// The skeleton emits up to ~9k tokens of Fable output; the LLM call sits inside
// the MAX_SKELETON_ATTEMPTS audit-retry loop (the ONLY multiplier) — keep
// ATTEMPTS × this timeout under the ~400s edge wall-clock (3 × 130s = 390s).
const SKELETON_TIMEOUT_MS = 130_000;

interface ClaudeContentBlock {
  type?: string;
  name?: string;
  input?: unknown;
  text?: string;
}

interface ClaudeResponse {
  content?: ClaudeContentBlock[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

// Stage update helper — retained as a no-op callback for the writer/audit helpers,
// which still take a setStage parameter. The dispatcher owns the human-facing
// `stage` column via each stage's displayStage.
export type SetStage = (stage: string) => Promise<void> | void;
const NO_STAGE: SetStage = () => {};

// Preserve last skeleton / failures on exhaustion so admin can inspect the writer's
// output. resultJson is picked up by the dispatcher's failure path.
export class SkeletonLoopExhausted extends Error {
  constructor(
    public readonly lastSkeleton: SkeletonOutput,
    public readonly lastFailures: SkeletonAuditResult[],
  ) {
    super(
      `Skeleton audits persisted after ${MAX_SKELETON_ATTEMPTS} attempts. Last failures: ${lastFailures.map((f) => f.rule).join(", ")}`,
    );
    this.name = "SkeletonLoopExhausted";
  }

  get resultJson(): Record<string, unknown> {
    return {
      skeleton: this.lastSkeleton,
      skeleton_failures: this.lastFailures,
      rejected_at: "skeleton",
    };
  }
}

// ============================================================
// Writer calls
// ============================================================

/** Call the skeleton writer for the given pack. Returns parsed SkeletonOutput.
 *  intentDocument (optional) is the judgment layer's full written document
 *  (e.g. the CoachState document block) — pack-agnostic string, appended after
 *  the TDI so the writer reads the letter it is structurally executing. */
export async function callSkeletonWriter(
  tdi: TrainingDesignInput,
  retryViolations: string,
  pack: DomainPack,
  intentDocument = "",
): Promise<SkeletonOutput> {
  if (!ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not configured");

  const daysPerWeek = tdi.days_per_week;

  // Day-composition template is pack-supplied (the crossfit pack returns the
  // pre-seam string byte-for-byte; a variant pack supplies e.g. the class shape).
  const ruleRecap = pack.writer.skeletonRuleRecap(daysPerWeek, tdi);

  const body = [pack.writer.skeletonInput(tdi), intentDocument, ruleRecap].filter(Boolean).join("\n\n");
  const userMessage = retryViolations ? `${retryViolations}\n\n---\n\n${body}` : body;

  const t0 = Date.now();
  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: SKELETON_MODEL,
      max_tokens: 16000,
      stream: false,
      system: pack.writer.skeletonSystemPrompt,
      tools: [pack.writer.buildSkeletonTool(daysPerWeek)],
      tool_choice: { type: "tool", name: "emit_skeleton" },
      messages: [{ role: "user", content: userMessage }],
    }),
    signal: AbortSignal.timeout(SKELETON_TIMEOUT_MS),
  });

  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Claude HTTP ${resp.status}: ${body.slice(0, 500)}`);
  }

  const data = (await resp.json()) as ClaudeResponse;
  const toolUse = (data.content ?? []).find(
    (b) => b.type === "tool_use" && b.name === "emit_skeleton",
  );
  if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
    throw new Error(
      `Claude response missing emit_skeleton tool_use. stop_reason=${data.stop_reason} content=${JSON.stringify(data.content).slice(0, 500)}`,
    );
  }
  console.log(
    `[engine skeleton] Claude usage: input=${data.usage?.input_tokens} output=${data.usage?.output_tokens} stop_reason=${data.stop_reason} fetch_ms=${Date.now() - t0}`,
  );
  return repairSkeletonEmission(toolUse.input as SkeletonOutput);
}

/** Anthropic tool-schema enforcement is imperfect even under forced tool-use:
 *  Fable has emitted month_plan as a JSON-STRINGIFIED object (schema-illegal —
 *  the node is strictly object-typed; observed 2026-08-10). Un-stringify when
 *  the content parses; the unparseable variant fails the structural audit and
 *  rides the existing retry loop. */
function repairSkeletonEmission(skeleton: SkeletonOutput): SkeletonOutput {
  // deno-lint-ignore no-explicit-any
  const s = skeleton as any;
  if (typeof s?.month_plan === "string") {
    try {
      const parsed = JSON.parse(s.month_plan);
      if (parsed && typeof parsed === "object") {
        console.warn(`[engine skeleton] repaired double-encoded month_plan (string → object)`);
        s.month_plan = parsed;
      }
    } catch {
      console.warn(`[engine skeleton] month_plan is a string of unparseable JSON — structural audit will retry`);
    }
  }
  // The metcon's typed time domain, and the text line the screens read.
  normalizeMetconTimeDomains(s);
  return s as SkeletonOutput;
}

// A verbose week fill can need >150s of Sonnet output, so ONE attempt gets a
// generous budget. (2026-11-23) A PASSING error no longer fails the build: a
// transient failure — HTTP 429/500/502/503/504/529, a network error, or a
// timeout — is retried ONCE after a short pause, and only when enough of the
// stage's budget is left for a second attempt to have a real chance. Those
// errors usually come back within seconds, so there normally is; a timeout
// that used up the whole first window is not retried (no room under the ~400s
// edge wall-clock). Anything else (400/401/403/404, a malformed reply) throws
// at once, as before. This retry lives in callWeekFill only; the dispatcher's
// "a writer stage that throws fails the job" rule is unchanged.
const MAX_WEEK_FILL_ATTEMPTS = 2;
const WEEK_FILL_TIMEOUT_MS = 330_000;
/** All attempts, the pause included, finish inside this. */
export const WEEK_FILL_BUDGET_MS = 360_000;
export const WEEK_FILL_RETRY_PAUSE_MS = 5_000;
/** Below this a second attempt could not finish a week: do not start one. */
export const WEEK_FILL_MIN_RETRY_WINDOW_MS = 120_000;

export const TRANSIENT_HTTP_STATUSES = [429, 500, 502, 503, 504, 529];

/** A non-2xx reply from the model API, with its status kept for the retry decision. */
export class ClaudeHttpError extends Error {
  constructor(public readonly status: number, body: string) {
    super(`Claude HTTP ${status}: ${body.slice(0, 500)}`);
    this.name = "ClaudeHttpError";
  }
}

/** Pure: is this failure one that passes by itself? */
export function isTransientFillError(err: unknown): boolean {
  if (err instanceof ClaudeHttpError) return TRANSIENT_HTTP_STATUSES.includes(err.status);
  if (!(err instanceof Error)) return false;
  // A timeout (AbortSignal.timeout) or an aborted request. Decided by the
  // error's NAME, never by words in its message: our own "malformed reply"
  // errors quote the model's text, which can say anything.
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  // A network failure: fetch rejects with a TypeError (connection refused or
  // reset, DNS, TLS, a body cut off mid-read). Other TypeErrors are bugs.
  return err.name === "TypeError" &&
    /fetch|request|network|connect|dns|tls|socket|body|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/i.test(err.message);
}

/**
 * Run `attempt` and, when it fails with a transient error, run it once more
 * after a pause — if the budget still has room. `attempt` is told the time by
 * which it must be done. Exported for the test; callWeekFill is the only user.
 */
export async function withOneTransientRetry<T>(
  attempt: (deadlineMs: number, attemptNo: number) => Promise<T>,
  opts: {
    budgetMs: number;
    attemptTimeoutMs: number;
    pauseMs: number;
    minRetryWindowMs: number;
    maxAttempts?: number;
    isTransient?: (err: unknown) => boolean;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    onRetry?: (err: unknown, attemptNo: number, elapsedMs: number) => void;
    onGiveUp?: (err: unknown, attemptNo: number, elapsedMs: number, why: string) => void;
  },
): Promise<T> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const isTransient = opts.isTransient ?? isTransientFillError;
  const maxAttempts = opts.maxAttempts ?? 2;
  const start = now();
  const hardStop = start + opts.budgetMs;
  for (let n = 1; ; n++) {
    const deadline = Math.min(now() + opts.attemptTimeoutMs, hardStop);
    try {
      return await attempt(deadline, n);
    } catch (err) {
      const elapsed = now() - start;
      const why = !isTransient(err)
        ? "not a transient error"
        : n >= maxAttempts
        ? "already retried"
        : hardStop - (now() + opts.pauseMs) < opts.minRetryWindowMs
        ? "no time left in the stage's budget"
        : "";
      if (why) { opts.onGiveUp?.(err, n, elapsed, why); throw err; }
      opts.onRetry?.(err, n, elapsed);
      await sleep(opts.pauseMs);
    }
  }
}

/** Fill ONE week of the program. Reuses the pack's week-fill prompt + emit_week
 *  tool, with the full skeleton as context, the specific week to fill, and the
 *  already-generated prior weeks (so loads/volume progress across the cycle). */
/** Structural problems in an emit_week input that the audits would otherwise
 *  trip over (a cut-off or prose-shaped reply): the days list, its length,
 *  and that every day has a blocks list. Content is the audits' job. */
export function weekShapeProblems(week: unknown, daysPerWeek: number): string[] {
  const problems: string[] = [];
  const w = week as { days?: unknown } | null;
  if (!w || !Array.isArray(w.days)) return ["days must be a list"];
  if (w.days.length !== daysPerWeek) problems.push(`expected ${daysPerWeek} days, got ${w.days.length}`);
  w.days.forEach((d, i) => {
    const day = d as { blocks?: unknown } | null;
    if (!day || !Array.isArray(day.blocks) || day.blocks.length === 0) problems.push(`day ${i + 1} has no blocks`);
  });
  return problems;
}

export async function callWeekFill(
  payload: WriterPayload,
  skeleton: SkeletonOutput,
  weekNum: number,
  priorWeeks: WeekPrescription[],
  extraContext: string,
  pack: DomainPack,
  // This week's metcons, already written in full by the composer. When
  // present the writer writes NO metcon (its form does not offer one) and is
  // shown them so the rest of each day fits around its metcon. The caller
  // puts them into the week afterwards (place-metcons.ts).
  composedMetcons?: ComposedMetcon[],
  // The member's file (member-record-text.ts): what the writer is told about the
  // member, the same text every other writer reads. Null for a gym class,
  // which is written for a cohort and has no member: the class payload is
  // then what it reads.
  memberFile: string | null = null,
  // The month the week is in, for a member: the week is then named as their
  // file names it (program-position-answer.ts weekLabel). Not given: the first.
  monthNumber: number | null = null,
): Promise<WeekPrescription> {
  if (!ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not configured");
  // One name for the week in everything a member's writer reads. week_num,
  // the field it fills, stays the week's number in its month.
  const weekName = weekLabel(monthNumber ?? 1, weekNum);

  const daysPerWeek = payload.training_context.days_per_week;
  const units = requireUnits(payload.basics.units);
  const weekSkeleton = skeleton.weeks.find((w) => w.week_num === weekNum) ?? null;
  const hasComposed = (composedMetcons?.length ?? 0) > 0;

  const ruleRecap = [
    "=== KEY RULES (re-check before emit) ===",
    memberFile && weekName !== `Week ${weekNum}`
      ? `- Emit EXACTLY ${weekName}: week_num=${weekNum} (week_num is the week's number in its month) with ${daysPerWeek} days (day_num 1..${daysPerWeek}).`
      : `- Emit EXACTLY week ${weekNum}: week_num=${weekNum} with ${daysPerWeek} days (day_num 1..${daysPerWeek}).`,
    memberFile
      ? `- Honor ${weekName === `Week ${weekNum}` ? `week ${weekNum}` : weekName} of THE MONTH'S PLAN: each day's blocks, lift, strength scheme, skills, accessory and metcon time domain are already decided. Fill in movement-level prescriptions only.`
      : "- Honor THIS WEEK's skeleton: each day's block_types, primary_lift, strength_scheme, metcon time domain, skill_focus are already decided. Fill in movement-level prescriptions only.",
    ...(payload.vocabulary_by_block
      ? [WRITER_RULE_MOVEMENT_LIST]
      : []),
    WRITER_RULE_BARBELL_MAX,
    "- At most one metcon block per day.",
    WRITER_RULE_WORK,
    // What the writer is told about the member is their file, with how to
    // read it (writer-rules.ts), sent in the message below. The two blocks
    // that stood here until 2026-12-01, "THIS ATHLETE'S FILE" and "ABSOLUTE
    // RESTRICTIONS", are gone for every writer.
    // Which weights are barbell weights (2026-11-24): plate rounding used to
    // hit every weight, turning a 24 kg kettlebell into 25 kg. The writer says
    // which is which; code only rounds what it is told is a barbell.
    // What a movement counts toward (2026-11-25): code used to work this out
    // from the name's spelling, and the profile and the catalogue spell the
    // same skill differently. The writer says it; code reads it.
    "- EVERY movement carries " + COUNTS_TOWARD_INSTRUCTION,
    WRITER_RULE_ON_BARBELL,
    // Session-budget phase: honor the skeleton's time allocation when it
    // emitted one. Guidance only — nothing checks or enforces it.
    ...((payload.training_context.session_length_minutes ?? 0) > 0
      ? [
        `- ${memberFile ? "The plan's Minutes line" : "The skeleton's block_minutes"} (when present on a day) is that day's time allocation and part of each block's PURPOSE: size the work — interval lengths, set counts, secondary movements, rest — so the block genuinely occupies about its allotted minutes. A large allocation is deliberate: a 28-minute strength slot carries more than a lone 5x5 (add working sets or a secondary movement); working sets plus realistic rest should approach the allocation. The metcon has no allotted minutes: it is transcribed as composed, inside its time domain.`,
        WRITER_RULE_SKILL_CAPS_FIRST,
      ]
      : []),
    hasComposed
      ? "- THE WEEK'S METCONS ARE ALREADY WRITTEN (below). Each is put into its day for you exactly as shown. Do NOT write a metcon block: the form does not offer one. Write every other block of the day around it."
      : "- The metcon's clock (an AMRAP, EMOM or intervals piece) or its time cap (a for-time piece) lands inside the skeleton's stated metcon_focus window. Do not state how long it will take this athlete.",
    priorWeeks.length > 0
      ? `- PROGRESS from ${memberFile ? "the weeks already written, in THEIR PROGRAM, per the plan's arc" : "the prior weeks below per the month_plan's arc"} (add load/volume, advance schemes) — do NOT copy them verbatim. ` +
        `When a WHAT THE ATHLETE ACTUALLY DID block is present above, it OUTRANKS the prior weeks as written: what was lifted and logged, ` +
        `not what was planned, tells you whether to step a lift's percentage up, hold it or ease it; do not progress from a day or block that was not done; ` +
        `read each skip reason for what it says. When that block ends with a "Last logged N days ago" line, ease back in: that line is the app's count, and you count no days yourself. ` +
        `You choose the percentage; you never work a weight out from a logged weight.`
      : `- This is week 1 — set the cycle's opening baseline.`,
    ...(memberFile
      ? ["- WHAT THEY HAVE ASKED THE COACH TO KEEP, in their file, applies to this week: honour each request inside the skeleton's day types, in the blocks you write (emphasis, volume and movement choice, never the day count)."]
      : []),
  ].join("\n");

  // The week's metcons, as the member will read them. Context only: the
  // writer is shown them so the rest of each day fits, and writes none.
  const composedBlock = hasComposed
    ? `THE WEEK'S METCONS ARE ALREADY WRITTEN:\n\n${composedMetcons!.map(pieceAsText).join("\n\n")}`
    : "";
  const thisWeekBlock = `THIS WEEK TO FILL (week ${weekNum} skeleton):\n${JSON.stringify(weekSkeleton, null, 2)}`;
  const arcBlock = `FULL 4-WEEK SKELETON (context — the whole arc + month_plan was already decided):\n${JSON.stringify(skeleton, null, 2)}`;
  const priorBlock = priorWeeks.length > 0
    ? `ALREADY-GENERATED PRIOR WEEKS:\n${JSON.stringify(priorWeeks, null, 2)}`
    : "No prior weeks (this is week 1).";
  // The week-fill EXECUTES the skeleton — it must not reinterpret intent, so the
  // DECISION-data (athlete_model, competition, evals) is stripped from its payload.
  const {
    profile_evaluation: _pe,
    athlete_model: _am,
    competition: _comp,
    ...fillPayloadAll
  } = payload;
  // When the movement list is marked by block, the writer is shown it by
  // block and not as one flat list (the flat list offered every movement for
  // every block: a goblet squat in a metcon).
  const { vocabulary: _flatList, ...fillPayloadByBlock } = fillPayloadAll;
  const fillPayload = payload.vocabulary_by_block ? fillPayloadByBlock : fillPayloadAll;
  // A member: their file, how to read it, and the movement list. A gym class:
  // the class payload, read by the same lines.
  const payloadBlock = memberFile
    ? `${memberFileBlock(memberFile)}\n\nTHE MOVEMENT LIST:\n${JSON.stringify(payload.vocabulary_by_block ?? payload.vocabulary)}`
    : `ATHLETE PAYLOAD (JSON):\n${JSON.stringify(fillPayload, null, 2)}\n\n${HOW_TO_READ_THE_FILE}`;
  // Accessory supports the strength work (founder, 2026-11-28). Where each of
  // the member's lifts stands is in their file (WHERE THEIR NUMBERS STAND),
  // so the writer can find the weak link. Until 2026-12-09 it was sent again
  // here, in a block of its own.
  // A member: the plan and the weeks already written are in their file, once,
  // as plain text (THEIR PROGRAM: every written day in full, then THE MONTH'S
  // PLAN). Until 2026-12-09 the plan was also sent here twice as JSON and the
  // written weeks once more as JSON. One line says which week to write.
  const weekLine = `WRITE ${weekName.toUpperCase()}. Its plan, and the whole month's, is ${MONTH_PLAN_TITLE} in their file, under THEIR PROGRAM: where these instructions say "the skeleton", that plan is meant. The weeks already written are in THEIR PROGRAM, as they stand now.`;
  const baseMessage = (memberFile
    ? [weekLine, composedBlock, payloadBlock, ruleRecap]
    : [thisWeekBlock, composedBlock, priorBlock, arcBlock, payloadBlock, ruleRecap])
    .filter(Boolean).join("\n\n");
  const userMessage = extraContext ? `${extraContext}\n\n---\n\n${baseMessage}` : baseMessage;

  // 2-day athletes get the scoped addendum; 3-6 day prompts are
  // byte-identical to before two-day support. The 5.x path appends the
  // reply-format instruction that replaces the forced tool_choice.
  const systemPrompt = (daysPerWeek === 2
    ? pack.writer.weekFillSystemPrompt(units) + TWO_DAY_FILL_ADDENDUM
    : pack.writer.weekFillSystemPrompt(units)) + (WEEK_FILL_FORCED_TOOL_OK ? "" : WEEK_FILL_TOOL_INSTRUCTION);
  const weekTool = pack.writer.buildWeekTool(daysPerWeek, units, payload.training_context.session_length_minutes ?? null, { metconsAlreadyWritten: hasComposed });
  // Thinking-on models spend part of the budget before the tool call; a full
  // 5-day week is ~10-12K tokens of JSON on its own.
  const maxTokens = WEEK_FILL_FORCED_TOOL_OK ? 16000 : 32000;

  const describe = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  return await withOneTransientRetry(async (deadlineMs) => {
    // One nudge when a non-forced reply carries no tool call (text instead).
    // The nudge is not a retry: it shares this attempt's deadline.
    let nudge = "";
    for (;;) {
      const t0 = Date.now();
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: WEEK_FILL_MODEL,
          max_tokens: maxTokens,
          stream: false,
          system: systemPrompt,
          tools: [weekTool],
          tool_choice: WEEK_FILL_FORCED_TOOL_OK ? { type: "tool", name: "emit_week" } : { type: "auto" },
          messages: [{ role: "user", content: nudge ? `${nudge}\n\n---\n\n${userMessage}` : userMessage }],
        }),
        signal: AbortSignal.timeout(Math.max(1_000, deadlineMs - Date.now())),
      });

      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        throw new ClaudeHttpError(resp.status, body);
      }

      const data = (await resp.json()) as ClaudeResponse;
      console.log(
        `[engine fill week ${weekNum}] model=${WEEK_FILL_MODEL} usage: input=${data.usage?.input_tokens} output=${data.usage?.output_tokens} stop_reason=${data.stop_reason} fetch_ms=${Date.now() - t0}`,
      );
      const toolUse = (data.content ?? []).find(
        (b) => b.type === "tool_use" && b.name === "emit_week",
      );
      if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
        // Non-forced model answered in prose (or was cut off): nudge once.
        if (!WEEK_FILL_FORCED_TOOL_OK && !nudge && data.stop_reason !== "max_tokens") {
          nudge = "YOUR PREVIOUS REPLY DID NOT CALL emit_week. Reply ONLY with one emit_week tool call carrying the complete week.";
          console.warn(`[engine fill week ${weekNum}] no tool call in reply (stop_reason=${data.stop_reason}); nudging once`);
          continue;
        }
        throw new Error(
          `week ${weekNum}: missing emit_week tool_use. stop_reason=${data.stop_reason} content=${JSON.stringify(data.content).slice(0, 300)}`,
        );
      }
      const week = toolUse.input as WeekPrescription;
      const shape = weekShapeProblems(week, daysPerWeek);
      if (shape.length) {
        throw new Error(`week ${weekNum}: emit_week input malformed (stop_reason=${data.stop_reason}): ${shape.join("; ")}`);
      }
      week.week_num = weekNum; // enforce regardless of what the model emitted
      return week;
    }
  }, {
    budgetMs: WEEK_FILL_BUDGET_MS,
    attemptTimeoutMs: WEEK_FILL_TIMEOUT_MS,
    pauseMs: WEEK_FILL_RETRY_PAUSE_MS,
    minRetryWindowMs: WEEK_FILL_MIN_RETRY_WINDOW_MS,
    maxAttempts: MAX_WEEK_FILL_ATTEMPTS,
    onRetry: (err, n, elapsed) =>
      console.warn(`[engine fill week ${weekNum}] transient after ${elapsed}ms (${describe(err)}); retrying once (attempt ${n + 1}/${MAX_WEEK_FILL_ATTEMPTS})`),
    onGiveUp: (err, _n, elapsed, why) =>
      console.warn(`[engine fill week ${weekNum}] giving up after ${elapsed}ms (${describe(err)}) — ${why}`),
  });
}

// ============================================================
// Loops
// ============================================================

export async function generateSkeletonWithAudits(
  tdi: TrainingDesignInput,
  pack: DomainPack,
  setStage: SetStage = NO_STAGE,
  intentDocument = "",
): Promise<SkeletonOutput> {
  let retryViolations = "";
  let lastSkeleton: SkeletonOutput | null = null;
  let lastFailures: SkeletonAuditResult[] = [];

  for (let attempt = 1; attempt <= MAX_SKELETON_ATTEMPTS; attempt++) {
    console.log(`[engine] skeleton attempt ${attempt}/${MAX_SKELETON_ATTEMPTS}`);
    await setStage(`skeleton_attempt_${attempt}`);
    let skeleton: SkeletonOutput;
    try {
      skeleton = await callSkeletonWriter(tdi, retryViolations, pack, intentDocument);
    } catch (err) {
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      const isTransient = err instanceof Error &&
        (err.name === "TimeoutError" ||
          /timed out|timeout|aborted/i.test(err.message) ||
          /Claude HTTP (5\d\d|429)/.test(err.message));
      if (isTransient && attempt < MAX_SKELETON_ATTEMPTS) {
        console.warn(`[engine] skeleton transient (${msg}); retry ${attempt}/${MAX_SKELETON_ATTEMPTS}`);
        continue;
      }
      throw err;
    }
    lastSkeleton = skeleton;
    await setStage("skeleton_auditing");
    const auditResult = pack.audits.runSkeleton({
      skeleton,
      daysPerWeek: tdi.days_per_week,
      trainingDesignInput: tdi,
    });
    console.log(`[engine] skeleton audits: ${pack.audits.summarizeSkeleton(auditResult)}`);
    if (auditResult.passed) return skeleton;
    lastFailures = auditResult.failures;
    retryViolations = pack.audits.formatSkeletonViolationsForRetry(auditResult.failures);
  }

  if (!lastSkeleton) {
    throw new Error("Skeleton loop exhausted but no skeleton was produced.");
  }
  throw new SkeletonLoopExhausted(lastSkeleton, lastFailures);
}

// ============================================================
// After the weeks are written: finish-time estimates and the weight guard.
// ============================================================

/** Resolve gender for benchmark cohort lookups (null gender → "men" at the
 *  cohort layer, matching compute-benchmarks). */
export function resolveGender(payload: WriterPayload): Gender | null {
  const genderRaw = (payload.basics.gender ?? "").toLowerCase();
  return genderRaw === "men" || genderRaw === "male" ? "men"
    : genderRaw === "women" || genderRaw === "female" ? "women"
      : null;
}

/**
 * Everything done to weeks that are already written, for a path with no
 * send-back of its own (a gym class; the engine's one-shot run): finish-time
 * estimates, the weight-above-max guard, and THE form check's lines for the
 * record. Nothing here rewrites a block. (A member's build checks each week
 * as it is written and sends a miss back to the week writer once:
 * generate-program-v3 stageFillWeek.)
 */
export async function finishWrittenWeeks(
  output: WriterOutput,
  payload: WriterPayload,
  skeleton: SkeletonOutput,
  pack: DomainPack,
): Promise<{ guardLog: string[]; formProblems: string[] }> {
  // Every barbell weight is the app's: the percentage the writer chose times
  // the max in the payload (written-loads.ts, D98). Before the estimates and
  // the guard, which read the weights.
  const loads = writeLoads(output.weeks ?? [], payload.lifts, requireUnits(payload.basics.units));
  await recomputeBenchmarks(output, resolveGender(payload), [], pack);
  const guard = pack.recovery.clampLoadSanity(output, payload.lifts);
  const formProblems = (output.weeks ?? []).flatMap((wk) =>
    weekFormProblems(wk, {
      daysPerWeek: payload.training_context.days_per_week,
      planDays: skeleton.weeks.find((w) => w.week_num === wk.week_num)?.days ?? null,
    })
  );
  return { guardLog: guard.log, formProblems: [...formProblems, ...loads.problems] };
}

/**
 * Recompute metcon benchmarks. Full (changedLocations undefined) computes every
 * metcon block; targeted computes the union of previously-failed + newly-changed
 * blocks. Returns the new pendingFailures set.
 */
export async function recomputeBenchmarks(
  output: WriterOutput,
  gender: Gender | null,
  pendingFailures: BlockLocation[],
  pack: DomainPack,
  changedLocations?: BlockLocation[],
  /** The member the weeks are written for (not given for a gym class). */
  member?: BenchmarkMember,
): Promise<BlockLocation[]> {
  let targetLocations: BlockLocation[] | undefined;
  if (changedLocations !== undefined) {
    const seen = new Set<string>();
    targetLocations = [];
    for (const loc of [...pendingFailures, ...changedLocations]) {
      const key = `${loc.week}-${loc.day}-${loc.blockIdx}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targetLocations.push(loc);
    }
    if (targetLocations.length === 0) {
      console.log(`[engine] benchmarks: skipped — no blocks need recompute`);
      return pendingFailures;
    }
  }
  const stats = await pack.recovery.attachBenchmarks(output.weeks ?? [], gender, targetLocations, member);
  const mode = targetLocations ? `targeted(n=${targetLocations.length})` : "full";
  console.log(
    `[engine] benchmarks ${mode}: computed=${stats.computed} skipped=${stats.skipped} failed=${stats.failed}`,
  );
  return stats.failedLocations;
}

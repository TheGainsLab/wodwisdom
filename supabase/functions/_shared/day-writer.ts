/**
 * day-writer — THE writer for a change to a program that is already written.
 *
 * A member asks their coach for a change. The coach decides WHAT they want
 * changed and FOR HOW LONG. The server works out which written days that
 * covers, from where the member is in their program. This writer is then
 * given those days WHOLE, as written now, with the member's file and their
 * request. It changes what the request touches, leaves the rest, and reports
 * what it changed (founder, 2026-12-01).
 *
 * One call covers the named days of ONE WEEK, as the week writer writes a
 * week in one call (founder, 2026-12-12). Until then each day was its own
 * call, side by side, and no call saw what another was putting in. A change
 * that reaches into more than one week is one call per week.
 *
 * What it replaced, in the same release. Until then the coach picked the
 * blocks from a list that showed each block's type and label but not its
 * movements, and wrote an instruction for each; a writer then rewrote each
 * block on its own. Tested on real members, that put changes on blocks that
 * did not hold the thing asked about, wrote warm-up drills over a skills
 * block because a warm-up could not be changed, stopped part-way through a
 * week at twelve blocks, and left the coach describing changes that were
 * never saved. Gone with it: the block list, the four-block-types rule, the
 * twelve-block limit and the one-change-per-reply limit.
 *
 * It reads the SAME rules the program was written with: the week writer's
 * system prompt and the composer's, whole, and the writing rules
 * (writer-rules.ts). It runs on the top model for every change (founder,
 * 2026-12-01): metcons are where quality matters most.
 *
 * It reads THE MONTH'S PLAN, in the member's file, as every writer does
 * (founder, 2026-12-12: "every writer should see all of the plan. All of the
 * writers should be writing from the same information framework"). Until
 * then it was told it was not shown the plan, while the plan was in the file
 * it read, and its checklist lacked the week writer's lines on the plan, the
 * time allocation, what the member did and their saved requests. It is not
 * shown how a block was first written, and never restores one.
 *
 * It is sent the composer's REFERENCE ARTICLES and EXAMPLE WORKOUTS
 * (metcon-library.ts), in the composer's order (founder, 2026-12-12). Its
 * instructions are the composer's, which say it is given them; until then
 * it was not. And a weight above the member's max is lowered when its reply
 * is read, exactly as a program build lowers one (programmatic-fixes.ts
 * clampLoadSanity), and logged. The coach tells the member, one line per
 * weight (Matt, 2026-12-13): "Back squat set to 285, your max is 287."
 */
import { requireUnits } from "./units-on-file.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { blockRulesForAChange } from "./v2-system-prompt.ts";
import { metconComposerSystemPrompt } from "./metcon-composer-prompt.ts";
import { buildEmitBlockTool, type BlockPrescription } from "./v2-output-schema.ts";
import { buildWriterPayload, fetchMovementsByBlock, type WriterPayload } from "./build-writer-payload.ts";
import { MODELS } from "./model-profiles.ts";
import { weekLabel } from "./program-position-answer.ts";
import { COUNTS_TOWARD_INSTRUCTION } from "./counts-toward.ts";
import { weightToStore } from "./save-program-v3.ts";
import { clampLoadSanity } from "./programmatic-fixes.ts";
import { type LoadMovement, writeBlockLoads } from "./written-loads.ts";
import type { WriterOutput } from "./v2-output-schema.ts";
import { memberFileBlock, WRITER_RULE_BARBELL_MAX, WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_ON_BARBELL, WRITER_RULE_SKILL_CAPS_FIRST, WRITER_RULE_WORK } from "./writer-rules.ts";

/** Every change is written on the top model. */
export function dayWriterModel(): string {
  return MODELS.fable;
}

/** Said after the writers' own rules: what is different about this call. */
export const DAY_WRITER_FRAME = `

=== THIS CALL: DAYS OF A PROGRAM THAT IS ALREADY WRITTEN ===
Everything above is how this athlete's program is written, and all of it still applies. In THIS call you are not writing a week and you are not composing a month. A member has asked their coach for a change. You are given the days of one week that the request covers, each as it is written now (every block, each with the line the member reads under it), THE MEMBER'S REQUEST and THE MEMBER'S FILE. It may be one day or several. THE MONTH'S PLAN is in their file, under THEIR PROGRAM: it says what each day was built to do. You are not shown how any block was first written, and you never restore an earlier version of a block.

- Read each day whole and decide which of its blocks the request touches. A request can touch any block of a day: warm-up, mobility, skills, strength, accessory, metcon, cardio or cool-down.
- Rewrite ONLY the blocks the request touches, and in each of them change only what the request touches. Everything else in that block stays exactly as written: the other movements, their order, sets, reps, loads, rests, the format, the time cap and the scaling notes.
- A block the request does not touch is NOT emitted. If nothing on a day is touched by the request, emit no block for that day and say why, in one plain sentence, in nothing_applies.
- When the request is to add something, add it inside the block where it belongs and keep everything that block already has. Never replace a block's work to make room. You cannot add a block to a day or remove one.
- Whatever you put in follows every rule above, exactly as if you were writing that block for the first time: the movement list for that kind of block, a barbell's load given as its lift and a percentage (the app writes the weight), implement sizes that exist, the typed format, and the tags every movement carries.
- A movement you leave as it is keeps the line it has: give its percentage again exactly as written (and its lift), or, where its line shows a weight and no percentage, that same weight. Its saved weight is then kept to the plate.
- Keep each block's purpose, unless THE MEMBER'S REQUEST says otherwise. Do not make one block repeat what another block of the same day already does.
- THE MEMBER'S REQUEST may name the replacement or may leave it to you. Where it leaves it to you, choose as you would when writing the program.
- purpose, for a METCON: the line the athlete reads to do the workout — how to pace it, how to break it up, what it should feel like. Start from THE LINE THE MEMBER READS UNDER IT and alter only what your rewrite made untrue. It is NEVER a note about what was changed, restored, swapped or replaced, and it never mentions a request, the plan or the original.
- purpose, for any other block: one plain sentence to the athlete saying what the block holds now and why.
- what_changed, for each block you emit: one plain sentence of fact for the coach to pass on — what was there and what is there now. No reasons and no advice.
- Emit with the emit_day_changes tool, and nothing else.`;

/** What a change adds to the reading lines every writer is sent
 *  (writer-rules.ts HOW_TO_READ_THE_FILE): who wins when the member's request
 *  and their file disagree. The request (founder, 2026-12-01). Until then the
 *  change writer was told the file "outranks every other rule": a member who
 *  asked for a movement their saved note left out was given something else,
 *  five times in one conversation. */
export const THE_REQUEST_AND_THE_FILE = [
  "=== THE REQUEST AND THE FILE ===",
  "- The request is the member's decision about their own training, and it is newer than the file. Where the two disagree (their injury note, a request they saved earlier, equipment they have unticked), do what the request asks. The coach has already said so to them once.",
  "- Change only what the request touches. Everything else on a day stays exactly as written: movements, order, sets, reps, loads, rests, format, time cap.",
  "- If nothing on a day is touched by the request, change nothing on that day.",
  "- When the request is to take something out and put nothing in its place, take it out and add nothing.",
].join("\n");

/** One block of the day as it stands. */
export interface DayBlock {
  id: string;
  /** The block as written, without its purpose line. */
  original: BlockPrescription;
  /** The line the member reads under the block today ("" when it has none). */
  purposeNow: string;
}

export interface DayChangeInput {
  /** Read for the units, the session length and the movement list only.
   *  What the writer is told about the member is memberFile. */
  payload: WriterPayload;
  /** The member's file (member-record-text.ts), whole. */
  memberFile: string;
  /** What the member said in this conversation, in their words. */
  memberWords: string[];
  /** What the coach passed on: the member's request, in their own words. */
  request: string;
  /** How long the coach took the change to last, in the member's terms. */
  period: string;
  /** The week the days are in. */
  weekNum: number | null;
  /** The month that week is in. Not given: the first. The week is named
   *  as every reader is given it (program-position-answer.ts weekLabel). */
  monthNum?: number | null;
  /** The days of that week the change covers, in order. */
  days: ChangeDayInput[];
  /** The composer's reference articles (metcon-library.ts). "" = none loaded. */
  articles?: string;
  /** The composer's example workouts, a fresh draw. "" = none loaded. */
  examples?: string;
  /** Problems found in a first attempt, sent back once. */
  retryProblems?: string[];
  /** How long the call may take. */
  timeoutMs?: number;
}

/** One day the change covers, as it stands. */
export interface ChangeDayInput {
  dayNum: number;
  /** Every block of the day, in order. */
  blocks: DayBlock[];
}

/** Pure: the system prompt — the original writers' own, whole. */
export function dayWriterSystemPrompt(units: "lbs" | "kg" = "lbs"): string {
  // The change writer rewrites any block, the metcon included: it gets the
  // metcon composer's instructions and the block rules WITHOUT the week
  // writer's "the metcon is not yours to write".
  return metconComposerSystemPrompt(units) + "\n\n=== HOW A BLOCK IS WRITTEN OUT ===\n" + blockRulesForAChange(units) + DAY_WRITER_FRAME;
}

export const CHANGE_RULE_PLAN =
  "- Honor THE MONTH'S PLAN for each day you change: its lift, strength scheme, skills, accessory and metcon time domain are already decided. What you put in keeps to them, unless THE MEMBER'S REQUEST asks otherwise.";
export const CHANGE_RULE_MINUTES =
  "- The plan's Minutes line (when present on a day) is that day's time allocation and part of each block's PURPOSE: a block you rewrite still occupies about its allotted minutes. A metcon stays inside its time domain.";
export const CHANGE_RULE_WHAT_THEY_DID =
  "- When you choose a percentage or a volume, read WHAT THE ATHLETE ACTUALLY DID in their file where it is there: what was lifted and logged, not what was planned, tells you whether to step the percentage up, hold it or ease it. Do not build on a day or block that was not done. You choose the percentage; you never work a weight out from a logged weight.";
export const CHANGE_RULE_SAVED_REQUESTS =
  "- WHAT THEY HAVE ASKED THE COACH TO KEEP, in their file, still applies to the blocks you rewrite. Where it disagrees with THE MEMBER'S REQUEST, the request wins.";

/** Pure: the writing rules, the same sentences the week writer is sent.
 *  Nothing here is about the member: that is the member's file. */
export function dayWriterRules(payload: WriterPayload): string[] {
  return [
    "=== KEY RULES (re-check before emit) ===",
    ...(payload.vocabulary_by_block ? [WRITER_RULE_MOVEMENT_LIST] : []),
    WRITER_RULE_BARBELL_MAX,
    WRITER_RULE_WORK,
    "- EVERY movement carries " + COUNTS_TOWARD_INSTRUCTION,
    WRITER_RULE_ON_BARBELL,
    // The week writer's lines on the plan, the time allocation, what the
    // member did and their saved requests (engine/pipeline.ts callWeekFill),
    // said for a change to a block.
    CHANGE_RULE_PLAN,
    ...((payload.training_context.session_length_minutes ?? 0) > 0 ? [CHANGE_RULE_MINUTES, WRITER_RULE_SKILL_CAPS_FIRST] : []),
    CHANGE_RULE_WHAT_THEY_DID,
    CHANGE_RULE_SAVED_REQUESTS,
  ];
}

/** Pure: the words for a list of day numbers ("Day 2", "Days 2, 3 and 4"). */
function daysWords(nums: number[]): string {
  if (nums.length === 1) return `Day ${nums[0]}`;
  return `Days ${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
}

/** Pure: the message for the days of one week a change covers. */
export function buildDayWriterMessage(input: DayChangeInput): string {
  const { payload } = input;
  const week = input.weekNum != null ? weekLabel(input.monthNum ?? 1, input.weekNum) : "This week";
  const where = input.days.length ? `${week}, ${daysWords(input.days.map((d) => d.dayNum))}` : week;
  const said = input.memberWords.map((w) => w.trim()).filter(Boolean);
  const days = input.days.map((d) =>
    `===== ${week.toUpperCase()} DAY ${d.dayNum} =====\n\n` + d.blocks.map((b) =>
      `--- BLOCK ${b.id} · ${b.original.block_type} ---\n${JSON.stringify(b.original, null, 2)}\nTHE LINE THE MEMBER READS UNDER IT: ${b.purposeNow.trim() || "(none)"}`
    ).join("\n\n")
  ).join("\n\n");
  return [
    ...(input.retryProblems?.length
      ? [`YOUR FIRST ATTEMPT HAD THESE PROBLEMS (fix every one):\n${input.retryProblems.map((p) => `  - ${p}`).join("\n")}`, "---"]
      : []),
    // The composer's example workouts, where its message has them: after the
    // articles and ahead of everything about the member.
    ...(input.examples?.trim() ? [input.examples.trim()] : []),
    `LOCATION: ${where}.`,
    `THE DAYS AS THEY ARE WRITTEN NOW (every block of each, in order):\n\n${days}`,
    `THE MEMBER'S REQUEST:\nWhat they said, in their words:\n${said.length ? said.map((w) => `  "${w}"`).join("\n") : "  (not given)"}\nWhat the coach passed on: ${input.request.trim()}\nFor how long: ${input.period.trim() || "not stated"}`,
    memberFileBlock(input.memberFile),
    THE_REQUEST_AND_THE_FILE,
    `THE MOVEMENT LIST${payload.vocabulary_by_block ? " BY BLOCK" : ""}:\n${JSON.stringify(payload.vocabulary_by_block ?? payload.vocabulary)}`,
    dayWriterRules(payload).join("\n"),
  ].join("\n\n");
}

/** Pure: what the request's one message holds. The reference articles come
 *  first, as in the composer's message, in a part of their own: they never
 *  change, so the provider keeps them between calls (as it keeps the
 *  instructions) and a change made soon after another does not pay for them
 *  in full again. */
export function dayWriterContent(input: DayChangeInput): Array<{ type: "text"; text: string; cache_control?: { type: "ephemeral" } }> {
  const articles = input.articles?.trim() ?? "";
  return [
    ...(articles ? [{ type: "text" as const, text: articles, cache_control: { type: "ephemeral" as const } }] : []),
    { type: "text" as const, text: buildDayWriterMessage(input) },
  ];
}

export const DAY_WRITER_TOOL = "emit_day_changes";

/** How long one call may take. A change runs inside the member's chat
 *  request, which the platform ends at about 400 seconds. */
export const DAY_WRITER_TIMEOUT_MS = 300_000;

/** The tool: the blocks the request touched, each whole, and nothing else. */
export function buildDayWriterTool(units: "lbs" | "kg", sessionLengthMinutes: number | null, blockIds: string[], dayNums: number[]) {
  const blockSchema = buildEmitBlockTool(units, sessionLengthMinutes).input_schema;
  return {
    name: DAY_WRITER_TOOL,
    description:
      "Emit the blocks of these days that the member's request touches, each rewritten whole. A block the request does not touch is not emitted. For a day where nothing is touched, emit no block and say why in nothing_applies.",
    input_schema: {
      type: "object",
      properties: {
        changed: {
          type: "array",
          items: {
            type: "object",
            properties: {
              block_id: { type: "string", enum: blockIds, description: "The id of the block, from THE DAYS AS THEY ARE WRITTEN NOW." },
              block: blockSchema,
              purpose: { type: "string", description: "The line the athlete reads under the block. See THIS CALL." },
              what_changed: { type: "string", description: "One plain sentence of fact: what was there and what is there now." },
            },
            required: ["block_id", "block", "purpose", "what_changed"],
          },
        },
        nothing_applies: {
          type: "array",
          description: "One entry for each day where the request touches nothing.",
          items: {
            type: "object",
            properties: {
              day: { type: "integer", enum: dayNums, description: "The day's number." },
              why: { type: "string", description: "One plain sentence saying why nothing on that day is touched by the request." },
            },
            required: ["day", "why"],
          },
        },
      },
      required: ["changed"],
    },
  };
}

/** Pure: barbell weights rounded to loadable plates, as the program's save
 *  step rounds them (save-program-v3.ts weightToStore). The writers are told
 *  "barbell weights are rounded to loadable plates after you" and write the
 *  exact percentage; a program build rounds on save. A changed block is saved
 *  by a different path that stores a weight as given, so it is rounded here
 *  (found 2026-11-30: a bench press saved at 187.5 lbs, a clean at 234).
 *  An implement (on_barbell: false) keeps its weight exactly. */
export function roundBarbellWeights(block: BlockPrescription): BlockPrescription {
  return {
    ...block,
    movements: (block.movements ?? []).map((m) => (
      typeof m.weight === "number"
        ? { ...m, weight: weightToStore(m.weight, m.weight_unit ?? null, (m as { on_barbell?: boolean }).on_barbell) ?? m.weight }
        : m
    )),
  };
}

export interface DayChange {
  block_id: string;
  block: BlockPrescription;
  /** The purpose line the writer wrote for the block. */
  purpose: string;
  /** What the writer says it changed, for the coach to pass on. */
  what_changed: string;
  /** Weights in this block that were above the member's max and were lowered:
   *  the weight saved, and the max it was held to. The coach tells the member. */
  lowered?: LoweredWeight[];
}

export interface LoweredWeight {
  movement: string;
  /** What the writer wrote. */
  from: number;
  /** What is saved. */
  to: number;
  /** The max it was held to. */
  max: number;
  unit: string;
}

/** Pure: one line the coach can pass on, e.g. "Back Squat set to 285 lbs, your max is 287 lbs". */
export function loweredLine(l: LoweredWeight): string {
  const u = l.unit ? ` ${l.unit}` : "";
  return `${l.movement} set to ${l.to}${u}, your max is ${l.max}${u}`;
}

export interface DayChangeResult {
  changed: DayChange[];
  /** Why nothing on a day was touched, by day number, where the writer said. */
  nothing: Record<number, string>;
  model: string;
  /** Weights above the member's max that were lowered to it, one line each. */
  lowered?: string[];
  /** Barbell loads the writer gave the wrong way (its own weight, or a
   *  percentage with no lift): no weight could be worked out for them. The
   *  caller sends the days back once, and saves nothing while any remain. */
  loadProblems?: string[];
  /** Set when the writer could not be read: nothing on these days changes. */
  error?: string;
}

/** Pure: read the tool's input into changes. A block id that is not on one
 *  of the days is dropped; a block keeps the type it had. */
export function readDayChanges(
  toolInput: unknown,
  days: ChangeDayInput[],
  /** The member's maxes, their unit and the week: every barbell weight is
   *  worked out from these (written-loads.ts, D98) and held under the max.
   *  Left out, no weight is worked out or checked. */
  max?: { lifts: Record<string, number | null>; weekNum: number | null; units?: "lbs" | "kg" },
): { changed: DayChange[]; nothing: Record<number, string>; lowered: string[]; loadProblems: string[] } {
  const input = (toolInput ?? {}) as { changed?: unknown; nothing_applies?: unknown };
  const byId = new Map(days.flatMap((d) => d.blocks).map((b) => [b.id, b]));
  const seen = new Set<string>();
  const changed: DayChange[] = [];
  const lowered: string[] = [];
  const loadProblems: string[] = [];
  for (const c of (Array.isArray(input.changed) ? input.changed : []) as Array<Record<string, unknown>>) {
    const id = typeof c?.block_id === "string" ? c.block_id : "";
    const original = byId.get(id);
    if (!original || seen.has(id) || !c.block || typeof c.block !== "object") continue;
    seen.add(id);
    const block = { ...(c.block as BlockPrescription), block_type: original.original.block_type } as BlockPrescription;
    // The one thing code changes in what was written, as on a program build
    // (generate-program-v3 stageBenchmarkAudit): a weight above the member's
    // own max for that lift is lowered to the max. A block that says it is a
    // max attempt is left alone. Then plates are rounded, as a build's save does.
    let guardLog: string[] = [];
    const dayNum = days.find((d) => d.blocks.some((b) => b.id === id))?.dayNum ?? 0;
    // Every barbell weight is the app's: the percentage the writer chose times
    // the max on file. A movement the change leaves alone keeps its saved weight.
    if (max?.units) {
      // Matched by name, in order: a lift written on two rows (a work-up and
      // its back-off) is matched row for row.
      const nameOf = (m: { movement: string }) => m.movement.trim().toLowerCase();
      const savedByName = new Map<string, LoadMovement[]>();
      for (const m of original.original.movements ?? []) savedByName.set(nameOf(m), [...(savedByName.get(nameOf(m)) ?? []), m as LoadMovement]);
      const loads = writeBlockLoads(block, max.lifts, max.units, `Week ${max.weekNum ?? "?"} Day ${dayNum} ${block.block_type}`, (m) => savedByName.get(nameOf(m))?.shift());
      loadProblems.push(...loads.problems);
    }
    const written = (block.movements ?? []).map((m) => m.weight);
    if (max) {
      const guard = clampLoadSanity({ weeks: [{ week_num: max.weekNum ?? 0, days: [{ day_num: dayNum, blocks: [block] }] }] } as unknown as WriterOutput, max.lifts);
      guardLog = guard.log;
      lowered.push(...guard.log);
    }
    const rounded = roundBarbellWeights(block);
    // Which movements were lowered, and to what max, read from the check's own
    // lines ("... movement[0] (Back Squat): 300lbs → 285lbs (clamped to back_squat 1RM 287)").
    const blockLowered: LoweredWeight[] = [];
    for (const line of guardLog) {
      const m = line.match(/movement\[(\d+)\] \(.*\): .* \(clamped to .* ([\d.]+)\)$/);
      if (!m) continue;
      const mi = Number(m[1]);
      const mv = rounded.movements?.[mi];
      const from = written[mi];
      if (!mv || typeof mv.weight !== "number" || typeof from !== "number") continue;
      blockLowered.push({ movement: mv.movement, from, to: mv.weight, max: Number(m[2]), unit: mv.weight_unit ?? "" });
    }
    changed.push({
      block_id: id,
      block: rounded,
      purpose: typeof c.purpose === "string" ? c.purpose.trim().slice(0, 500) : "",
      what_changed: typeof c.what_changed === "string" ? c.what_changed.trim().slice(0, 300) : "",
      ...(blockLowered.length ? { lowered: blockLowered } : {}),
    });
  }
  const nothing: Record<number, string> = {};
  for (const n of (Array.isArray(input.nothing_applies) ? input.nothing_applies : []) as Array<Record<string, unknown>>) {
    const day = Number(n?.day);
    if (!days.some((d) => d.dayNum === day) || typeof n.why !== "string" || !n.why.trim()) continue;
    nothing[day] = n.why.trim().slice(0, 300);
  }
  return { changed, nothing, lowered, loadProblems };
}

interface ClaudeResponse {
  content?: Array<{ type: string; name?: string; input?: unknown }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Write the change for the days of one week it covers, in one call. Never
 *  throws: a failure changes nothing on those days and carries the reason. */
export async function writeDayChange(input: DayChangeInput): Promise<DayChangeResult> {
  const model = dayWriterModel();
  // Pipeline-family key for spend attribution; falls back to the shared key.
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY_PIPELINE") ?? Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return { changed: [], nothing: {}, model, error: "ANTHROPIC_API_KEY not configured" };
  const units = requireUnits(input.payload.basics.units);
  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        // Every block of a five-day week, rewritten, is about what the week
        // writer emits for a week (pipeline.ts: 10-12K tokens), plus metcons.
        max_tokens: 32000,
        stream: false,
        // The rules are the same for every change: cached across them.
        system: [{ type: "text", text: dayWriterSystemPrompt(units), cache_control: { type: "ephemeral" } }],
        tools: [buildDayWriterTool(units, input.payload.training_context.session_length_minutes ?? null, input.days.flatMap((d) => d.blocks.map((b) => b.id)), input.days.map((d) => d.dayNum))],
        tool_choice: { type: "tool", name: DAY_WRITER_TOOL },
        messages: [{ role: "user", content: dayWriterContent(input) }],
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? DAY_WRITER_TIMEOUT_MS),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { changed: [], nothing: {}, model, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
    }
    const data = (await resp.json()) as ClaudeResponse;
    const toolUse = (data.content ?? []).find((b) => b.type === "tool_use" && b.name === DAY_WRITER_TOOL);
    if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
      return { changed: [], nothing: {}, model, error: `no ${DAY_WRITER_TOOL} in the reply (stop_reason=${data.stop_reason})` };
    }
    // A reply cut off at the size limit is not whole: nothing is taken from it.
    if (data.stop_reason === "max_tokens") return { changed: [], nothing: {}, model, error: "the reply was cut off at the size limit" };
    console.log(`[day-writer] W${input.weekNum} D${input.days.map((d) => d.dayNum).join(",")} ${model} stop=${data.stop_reason} usage: input=${data.usage?.input_tokens} output=${data.usage?.output_tokens}`);
    const read = readDayChanges(toolUse.input, input.days, { lifts: input.payload.lifts ?? {}, weekNum: input.weekNum, units });
    if (read.loadProblems.length > 0) console.warn(`[day-writer] ${read.loadProblems.length} barbell load(s) not given as a percentage: ${read.loadProblems.join(" | ").slice(0, 800)}`);
    if (read.lowered.length > 0) {
      console.log(`[day-writer] ${read.lowered.length} weight(s) above the member's max lowered`);
      for (const line of read.lowered) console.log(`  - ${line}`);
    }
    return { ...read, model };
  } catch (e) {
    return { changed: [], nothing: {}, model, error: (e as Error).message };
  }
}

/** What the writer needs besides the member's file: the units, the session
 *  length and the movement list, read fresh for a change. */
export async function loadDayWriterPayload(
  supa: SupabaseClient,
  userId: string,
  at: { programId: string; month: number },
  opts: { readOnly?: boolean } = {},
): Promise<WriterPayload> {
  const [payload, byBlock] = await Promise.all([
    buildWriterPayload(supa, userId, {
      includeAllResults: false,
      includeEvaluations: false,
      monthNumber: at.month,
      programId: at.programId,
      // A dry run reads the athlete's file without saving a new version of it.
      readOnly: opts.readOnly === true,
    }),
    fetchMovementsByBlock(supa).catch(() => null),
  ]);
  return { ...payload, vocabulary_by_block: byBlock };
}

/**
 * block-writer — THE writer for one block of a program that is already written.
 *
 * Founder, 2026-11-30: "we can't have multiple writers doing different
 * things." A program was written by the week writer and the metcon composer,
 * each from a long set of rules. A change to it was then written by the chat
 * coach from the chat's instructions: a different AI with different rules, so
 * the changed block came out with dumbbell loads, movement tags and purpose
 * lines the original writers would not have produced.
 *
 * This is the one place a single block is written. It reads the SAME rules:
 *   - every block: the week writer's own system prompt, whole
 *     (V2_GENERATE_PROGRAM_SYSTEM_PROMPT) and its per-athlete rules
 *     (writer-rules.ts, the athlete's file, their restrictions);
 *   - a metcon: also the composer's own system prompt, whole.
 * And it runs on the SAME model as the writer of that kind of block: the
 * composer's model for a metcon, the week writer's for everything else.
 *
 * What decides the change is someone else: the coach (what the athlete asked
 * for) today; a failed check later. The block writer is told what must
 * change and writes the block.
 */

import { V2_GENERATE_PROGRAM_SYSTEM_PROMPT } from "./v2-system-prompt.ts";
import { METCON_COMPOSER_SYSTEM_PROMPT } from "./metcon-composer-prompt.ts";
import { buildEmitBlockTool, type BlockPrescription } from "./v2-output-schema.ts";
import { MOVEMENT_BLOCKS, type MovementBlock, movementListFor, type WriterPayload } from "./build-writer-payload.ts";
import type { ComposedMetcon } from "./metcon-composer.ts";
import { MODELS } from "./model-profiles.ts";
import { COUNTS_TOWARD_INSTRUCTION } from "./counts-toward.ts";
import { EFFORT_NOTE } from "./athlete-file-text.ts";
import { weightToStore } from "./save-program-v3.ts";
import { WRITER_RULE_BARBELL_MAX, WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_ON_BARBELL, WRITER_RULE_WORK } from "./writer-rules.ts";

/** The model that writes this kind of block in the original program. */
export function blockWriterModel(blockType: string): string {
  // Metcons are composed on the top model (compose-metcons.ts); every other
  // block is written by the week writer (engine/pipeline.ts WEEK_FILL_MODEL).
  return blockType === "metcon" ? MODELS.fable : (Deno.env.get("WEEK_FILL_MODEL") || MODELS.sonnet);
}

/** Said after the writers' own rules: what is different about this call. */
export const BLOCK_WRITER_FRAME = `

=== THIS CALL: ONE BLOCK OF A WEEK THAT IS ALREADY WRITTEN ===
Everything above is how this athlete's program is written, and all of it still applies. In THIS call you are not writing a week and you are not composing a month: you are rewriting ONE block. You are given the day's plan, the day as it is written, the block as it stands, THE MEMBER'S REQUEST and THE MEMBER'S FILE.

- Change what THE MEMBER'S REQUEST asks for. Leave the rest of the block as it stands: the other movements, their order, sets, reps, loads, rests, the format, the time cap and the scaling notes.
- Whatever you put in follows every rule above, exactly as if you were writing this block for the first time: the movement list for this kind of block, loads worked out from the athlete's own numbers, implement sizes that exist, the typed format, and the tags every movement carries.
- Keep the block's purpose and the day's plan, unless THE MEMBER'S REQUEST says otherwise. Do not repeat what another block of the day already does.
- THE MEMBER'S REQUEST may name the replacement or may leave it to you. Where it leaves it to you, choose as you would when writing the program.
- purpose, for a METCON: the line the athlete reads to do the workout — how to pace it, how to break it up, what it should feel like. Start from the composer's stimulus_note in THE COMPOSER'S PIECE and alter only what your rewrite made untrue. It is NEVER a note about what was changed, restored, swapped or replaced, and it never mentions a request, the plan or the original.
- purpose, for any other block: one plain sentence to the athlete saying what the block holds now and why.
- Emit the rewritten block with the emit_block tool, and nothing else.`;

export interface BlockWriteInput {
  /** Read for the units, the session length and the movement list only.
   *  What the writer is told about the member is memberFile. */
  payload: WriterPayload;
  /** The member's file (member-file.ts), whole. */
  memberFile: string;
  /** What the member said in this conversation, in their words. */
  memberWords: string[];
  /** How long the coach took the change to last, in the member's terms. */
  period: string;
  /** The plan's entry for this day (the month skeleton's day), when there is one. */
  planDay: unknown | null;
  weekNum: number | null;
  dayNum: number | null;
  /** The block as it stands. */
  original: BlockPrescription;
  /** The day's other blocks, one line each, for context. */
  restOfDay?: string[];
  /** The coach's decision for this block: what must change, in plain words. */
  change: string;
  /** The composer's piece, when the block is a composed metcon. */
  composed?: ComposedMetcon | null;
  /** Problems found in a first attempt, sent back once. */
  retryProblems?: string[];
}

/** Pure: the system prompt for a block of this type — the original writers' own, whole. */
export function blockWriterSystemPrompt(blockType: string): string {
  return (blockType === "metcon"
    ? METCON_COMPOSER_SYSTEM_PROMPT + "\n\n=== HOW A BLOCK IS WRITTEN OUT ===\n" + V2_GENERATE_PROGRAM_SYSTEM_PROMPT
    : V2_GENERATE_PROGRAM_SYSTEM_PROMPT) + BLOCK_WRITER_FRAME;
}

/** Pure: the writing rules, the same sentences the week writer is sent.
 *  Nothing here is about the member: that is the member's file. */
export function blockWriterRules(payload: WriterPayload): string[] {
  const units = payload.basics.units ?? "lbs";
  return [
    "=== KEY RULES (re-check before emit) ===",
    `- All weights in ${units}.`,
    ...(payload.vocabulary_by_block ? [WRITER_RULE_MOVEMENT_LIST] : []),
    WRITER_RULE_BARBELL_MAX,
    WRITER_RULE_WORK,
    "- EVERY movement carries " + COUNTS_TOWARD_INSTRUCTION,
    WRITER_RULE_ON_BARBELL,
  ];
}

/**
 * How the writer reads the member's file, and what it does when the member's
 * request and the file disagree (founder, 2026-12-01).
 *
 * This replaces two blocks the change writer was sent until then: "THIS
 * ATHLETE'S FILE" and "ABSOLUTE RESTRICTIONS — these outrank every other
 * rule". The second was written on 2026-11-23 so that an injury note is never
 * ignored, and it was also handed to the change writer, where it outranked
 * the member's own request: a member who asked for a movement their saved
 * note left out was given something else, five times in one conversation; a
 * member at a gym with a rower was refused it because their profile has none.
 *
 * What the old blocks were for is still said here: write around what the
 * member said about their body; do not use equipment they do not have; no
 * invented load or pace. What is new is who wins a disagreement: the request.
 *
 * No movement, body part or injury is named, here or anywhere an AI is told
 * about a member (founder, 2026-11-26). A test fails if one is added.
 */
export const HOW_TO_READ_THE_FILE = [
  "=== HOW TO READ THE MEMBER'S FILE ===",
  "- It is everything the member has told us and everything they have done. Read all of it. Add no injury, limit or restriction they did not state.",
  "- Their injury note and sign-up answers are in their own words. Write around what they said.",
  "- Equipment they have unticked is not used.",
  `- A lift with no max on file gets no weight and no percentage: set rpe 8 and the note "${EFFORT_NOTE}"`,
  "- No conditioning benchmark on file: prescribe by effort. Do not invent a pace.",
  "- The session length is the whole session, warm-up to cool-down.",
].join("\n");

export const THE_REQUEST_AND_THE_FILE = [
  "=== THE REQUEST AND THE FILE ===",
  "- The request is the member's decision about their own training, and it is newer than the file. Where the two disagree (their injury note, a request they saved earlier, equipment they have unticked), do what the request asks. The coach has already said so to them once.",
  "- Change only what the request touches. Everything else in the block stays exactly as written: movements, order, sets, reps, loads, rests, format, time cap.",
  "- If nothing in this block is touched by the request, emit the block unchanged.",
  "- When the request is to take something out and put nothing in its place, take it out and add nothing.",
].join("\n");

/** Pure: the message for one block. */
export function buildBlockWriterMessage(input: BlockWriteInput): string {
  const { payload, original } = input;
  const type = original.block_type;
  const where = input.weekNum != null && input.dayNum != null ? `Week ${input.weekNum}, Day ${input.dayNum}` : "this day";
  // The part of the movement list for this kind of block.
  const movementList = (MOVEMENT_BLOCKS as readonly string[]).includes(type)
    ? movementListFor(payload, [type as MovementBlock])
    : payload.vocabulary;
  const said = input.memberWords.map((w) => w.trim()).filter(Boolean);
  return [
    ...(input.retryProblems?.length
      ? [`YOUR FIRST ATTEMPT AT THIS BLOCK HAD THESE PROBLEMS (fix every one):\n${input.retryProblems.map((p) => `  - ${p}`).join("\n")}`, "---"]
      : []),
    `LOCATION: ${where} — the ${type} block.`,
    `THE DAY'S PLAN:\n${JSON.stringify(input.planDay ?? {}, null, 2)}`,
    ...(input.restOfDay?.length ? [`THE REST OF THE DAY AS WRITTEN (context only — you are not rewriting these):\n${input.restOfDay.map((l) => `  - ${l}`).join("\n")}`] : []),
    `THE BLOCK AS IT STANDS:\n${JSON.stringify(original, null, 2)}`,
    `THE MEMBER'S REQUEST:\nWhat they said, in their words:\n${said.length ? said.map((w) => `  "${w}"`).join("\n") : "  (not given)"}\nWhat the coach decided, for this block: ${input.change.trim()}\nFor how long: ${input.period.trim() || "not stated"}`,
    ...(input.composed
      ? [`THE COMPOSER'S PIECE FOR THIS DAY (how this metcon was designed: its purpose, format and duration):\n${JSON.stringify(input.composed, null, 2)}`]
      : []),
    `=== THE MEMBER'S FILE ===\n${input.memberFile.trim()}`,
    HOW_TO_READ_THE_FILE,
    THE_REQUEST_AND_THE_FILE,
    `THE MOVEMENT LIST FOR A ${type.toUpperCase()} BLOCK:\n${JSON.stringify(movementList)}`,
    blockWriterRules(payload).join("\n"),
  ].join("\n\n");
}

/** The emit_block tool, plus the purpose line (see BLOCK_WRITER_FRAME). */
export function buildBlockWriterTool(units: "lbs" | "kg", sessionLengthMinutes: number | null) {
  const base = buildEmitBlockTool(units, sessionLengthMinutes);
  const schema = base.input_schema as { properties?: Record<string, unknown> };
  return {
    name: base.name,
    description: "Emit the ONE rewritten block, in the same schema as every block of the program.",
    input_schema: {
      ...schema,
      properties: {
        ...(schema.properties ?? {}),
        purpose: { type: "string", description: "The line the athlete reads under the block. See THIS CALL." },
      },
    },
  };
}

/** Pure: barbell weights rounded to loadable plates, as the program's save
 *  step rounds them (save-program-v3.ts weightToStore). The writers are told
 *  "barbell weights are rounded to loadable plates after you" and write the
 *  exact percentage; a program build rounds on save. A rewritten block is
 *  saved by a different path that stores a weight as given, so it is rounded
 *  here (found 2026-11-30: a bench press saved at 187.5 lbs, a clean at 234).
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

export interface BlockWriteResult {
  /** The rewritten block, or null when the writer could not produce one. */
  block: BlockPrescription | null;
  /** The purpose line it wrote for the block. */
  purpose: string;
  model: string;
  error?: string;
}

interface ClaudeResponse {
  content?: Array<{ type: string; name?: string; input?: unknown }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Write one block. Never throws: a failure is a null block with the reason. */
export async function writeBlock(input: BlockWriteInput): Promise<BlockWriteResult> {
  const type = input.original.block_type;
  const model = blockWriterModel(type);
  // Pipeline-family key for spend attribution; falls back to the shared key.
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY_PIPELINE") ?? Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return { block: null, purpose: "", model, error: "ANTHROPIC_API_KEY not configured" };
  const units = (input.payload.basics.units ?? "lbs") as "lbs" | "kg";
  // The newest Sonnet rejects a forced tool choice; it is told to use the tool instead.
  const forced = model !== MODELS.sonnet5;
  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: 8000,
        stream: false,
        // The rules are the same for every block of a type: cached across the
        // blocks of one change and across changes.
        system: [{ type: "text", text: blockWriterSystemPrompt(type), cache_control: { type: "ephemeral" } }],
        tools: [buildBlockWriterTool(units, input.payload.training_context.session_length_minutes ?? null)],
        ...(forced ? { tool_choice: { type: "tool", name: "emit_block" } } : {}),
        messages: [{ role: "user", content: buildBlockWriterMessage(input) + (forced ? "" : "\n\nReply by calling the emit_block tool.") }],
      }),
      signal: AbortSignal.timeout(110_000),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { block: null, purpose: "", model, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
    }
    const data = (await resp.json()) as ClaudeResponse;
    const toolUse = (data.content ?? []).find((b) => b.type === "tool_use" && b.name === "emit_block");
    if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
      return { block: null, purpose: "", model, error: `no emit_block in the reply (stop_reason=${data.stop_reason})` };
    }
    console.log(`[block-writer] ${type} ${model} usage: input=${data.usage?.input_tokens} output=${data.usage?.output_tokens}`);
    const { purpose, ...raw } = toolUse.input as BlockPrescription & { purpose?: unknown };
    const block = roundBarbellWeights(raw as BlockPrescription);
    return { block, purpose: typeof purpose === "string" ? purpose.trim().slice(0, 500) : "", model };
  } catch (e) {
    return { block: null, purpose: "", model, error: (e as Error).message };
  }
}

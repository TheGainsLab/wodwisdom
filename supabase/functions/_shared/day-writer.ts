/**
 * day-writer — THE writer for a change to a program that is already written.
 *
 * A member asks their coach for a change. The coach decides WHAT they want
 * changed and FOR HOW LONG. The server works out which written days that
 * covers, from where the member is in their program. This writer is then
 * given each of those days WHOLE, as written now, with the member's file and
 * their request. It changes what the request touches, leaves the rest, and
 * reports what it changed (founder, 2026-12-01).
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
 * 2026-12-01): a day is one call, and metcons are where quality matters most.
 *
 * It is shown what is written now and nothing about how it came to be: no
 * month plan, no original design (founder: "the change writer shouldn't even
 * know about the preceding steps").
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { BLOCK_RULES_FOR_A_CHANGE } from "./v2-system-prompt.ts";
import { metconComposerSystemPrompt } from "./metcon-composer-prompt.ts";
import { buildEmitBlockTool, type BlockPrescription } from "./v2-output-schema.ts";
import { buildWriterPayload, fetchMovementsByBlock, type WriterPayload } from "./build-writer-payload.ts";
import { MODELS } from "./model-profiles.ts";
import { COUNTS_TOWARD_INSTRUCTION } from "./counts-toward.ts";
import { weightToStore } from "./save-program-v3.ts";
import { memberFileBlock, WRITER_RULE_BARBELL_MAX, WRITER_RULE_MOVEMENT_LIST, WRITER_RULE_ON_BARBELL, WRITER_RULE_WORK } from "./writer-rules.ts";

/** Every change is written on the top model. */
export function dayWriterModel(): string {
  return MODELS.fable;
}

/** Said after the writers' own rules: what is different about this call. */
export const DAY_WRITER_FRAME = `

=== THIS CALL: ONE DAY OF A PROGRAM THAT IS ALREADY WRITTEN ===
Everything above is how this athlete's program is written, and all of it still applies. In THIS call you are not writing a week and you are not composing a month. A member has asked their coach for a change. You are given ONE day as it is written now (every block, each with the line the member reads under it), THE MEMBER'S REQUEST and THE MEMBER'S FILE. What is written now is the only version there is: you are not shown how the month was planned or how any block was first designed, and you never restore an earlier version of a block.

- Read the whole day and decide which blocks the request touches. A request can touch any block of the day: warm-up, mobility, skills, strength, accessory, metcon, cardio or cool-down.
- Rewrite ONLY the blocks the request touches, and in each of them change only what the request touches. Everything else in that block stays exactly as written: the other movements, their order, sets, reps, loads, rests, the format, the time cap and the scaling notes.
- A block the request does not touch is NOT emitted. If nothing on this day is touched by the request, emit no block and say why, in one plain sentence, in nothing_applies.
- When the request is to add something, add it inside the block where it belongs and keep everything that block already has. Never replace a block's work to make room. You cannot add a block to the day or remove one.
- Whatever you put in follows every rule above, exactly as if you were writing that block for the first time: the movement list for that kind of block, loads worked out from the athlete's own numbers, implement sizes that exist, the typed format, and the tags every movement carries.
- Keep each block's purpose, unless THE MEMBER'S REQUEST says otherwise. Do not make one block repeat what another block of the day already does.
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
  "- Change only what the request touches. Everything else on the day stays exactly as written: movements, order, sets, reps, loads, rests, format, time cap.",
  "- If nothing on this day is touched by the request, change nothing.",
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
  /** The coach's decision: what the member wants changed, in plain words. */
  request: string;
  /** How long the coach took the change to last, in the member's terms. */
  period: string;
  weekNum: number | null;
  dayNum: number | null;
  /** Every block of the day, in order. */
  blocks: DayBlock[];
  /** Problems found in a first attempt, sent back once. */
  retryProblems?: string[];
}

/** Pure: the system prompt — the original writers' own, whole. */
export function dayWriterSystemPrompt(units: "lbs" | "kg" = "lbs"): string {
  // The change writer rewrites any block, the metcon included: it gets the
  // metcon composer's instructions and the block rules WITHOUT the week
  // writer's "the metcon is not yours to write".
  return metconComposerSystemPrompt(units) + "\n\n=== HOW A BLOCK IS WRITTEN OUT ===\n" + BLOCK_RULES_FOR_A_CHANGE + DAY_WRITER_FRAME;
}

/** Pure: the writing rules, the same sentences the week writer is sent.
 *  Nothing here is about the member: that is the member's file. */
export function dayWriterRules(payload: WriterPayload): string[] {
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

/** Pure: the message for one day. */
export function buildDayWriterMessage(input: DayChangeInput): string {
  const { payload } = input;
  const where = input.weekNum != null && input.dayNum != null ? `Week ${input.weekNum}, Day ${input.dayNum}` : "this day";
  const said = input.memberWords.map((w) => w.trim()).filter(Boolean);
  const day = input.blocks.map((b) =>
    `--- BLOCK ${b.id} · ${b.original.block_type} ---\n${JSON.stringify(b.original, null, 2)}\nTHE LINE THE MEMBER READS UNDER IT: ${b.purposeNow.trim() || "(none)"}`
  ).join("\n\n");
  return [
    ...(input.retryProblems?.length
      ? [`YOUR FIRST ATTEMPT AT THIS DAY HAD THESE PROBLEMS (fix every one):\n${input.retryProblems.map((p) => `  - ${p}`).join("\n")}`, "---"]
      : []),
    `LOCATION: ${where}.`,
    `THE DAY AS IT IS WRITTEN NOW (every block, in order):\n\n${day}`,
    `THE MEMBER'S REQUEST:\nWhat they said, in their words:\n${said.length ? said.map((w) => `  "${w}"`).join("\n") : "  (not given)"}\nWhat the coach decided: ${input.request.trim()}\nFor how long: ${input.period.trim() || "not stated"}`,
    memberFileBlock(input.memberFile),
    THE_REQUEST_AND_THE_FILE,
    `THE MOVEMENT LIST${payload.vocabulary_by_block ? " BY BLOCK" : ""}:\n${JSON.stringify(payload.vocabulary_by_block ?? payload.vocabulary)}`,
    dayWriterRules(payload).join("\n"),
  ].join("\n\n");
}

export const DAY_WRITER_TOOL = "emit_day_changes";

/** The tool: the blocks the request touched, each whole, and nothing else. */
export function buildDayWriterTool(units: "lbs" | "kg", sessionLengthMinutes: number | null, blockIds: string[]) {
  const blockSchema = buildEmitBlockTool(units, sessionLengthMinutes).input_schema;
  return {
    name: DAY_WRITER_TOOL,
    description:
      "Emit the blocks of this day that the member's request touches, each rewritten whole. A block the request does not touch is not emitted. When nothing on the day is touched, emit an empty list and say why in nothing_applies.",
    input_schema: {
      type: "object",
      properties: {
        changed: {
          type: "array",
          items: {
            type: "object",
            properties: {
              block_id: { type: "string", enum: blockIds, description: "The id of the block, from THE DAY AS IT IS WRITTEN NOW." },
              block: blockSchema,
              purpose: { type: "string", description: "The line the athlete reads under the block. See THIS CALL." },
              what_changed: { type: "string", description: "One plain sentence of fact: what was there and what is there now." },
            },
            required: ["block_id", "block", "purpose", "what_changed"],
          },
        },
        nothing_applies: { type: "string", description: "Only when changed is empty: one plain sentence saying why nothing on this day is touched by the request." },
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
}

export interface DayChangeResult {
  changed: DayChange[];
  /** Why nothing on the day was touched, when nothing was. */
  nothing: string;
  model: string;
  /** Set when the writer could not be read: nothing on this day changes. */
  error?: string;
}

/** Pure: read the tool's input into changes. A block id that is not on the
 *  day is dropped; a block keeps the type it had. */
export function readDayChanges(toolInput: unknown, blocks: DayBlock[]): { changed: DayChange[]; nothing: string } {
  const input = (toolInput ?? {}) as { changed?: unknown; nothing_applies?: unknown };
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const seen = new Set<string>();
  const changed: DayChange[] = [];
  for (const c of (Array.isArray(input.changed) ? input.changed : []) as Array<Record<string, unknown>>) {
    const id = typeof c?.block_id === "string" ? c.block_id : "";
    const original = byId.get(id);
    if (!original || seen.has(id) || !c.block || typeof c.block !== "object") continue;
    seen.add(id);
    changed.push({
      block_id: id,
      block: roundBarbellWeights({ ...(c.block as BlockPrescription), block_type: original.original.block_type } as BlockPrescription),
      purpose: typeof c.purpose === "string" ? c.purpose.trim().slice(0, 500) : "",
      what_changed: typeof c.what_changed === "string" ? c.what_changed.trim().slice(0, 300) : "",
    });
  }
  return { changed, nothing: typeof input.nothing_applies === "string" ? input.nothing_applies.trim().slice(0, 300) : "" };
}

interface ClaudeResponse {
  content?: Array<{ type: string; name?: string; input?: unknown }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Write the change for one day. Never throws: a failure changes nothing on
 *  the day and carries the reason. */
export async function writeDayChange(input: DayChangeInput): Promise<DayChangeResult> {
  const model = dayWriterModel();
  // Pipeline-family key for spend attribution; falls back to the shared key.
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY_PIPELINE") ?? Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return { changed: [], nothing: "", model, error: "ANTHROPIC_API_KEY not configured" };
  const units = (input.payload.basics.units ?? "lbs") as "lbs" | "kg";
  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: 16000,
        stream: false,
        // The rules are the same for every day: cached across the days of one
        // change and across changes.
        system: [{ type: "text", text: dayWriterSystemPrompt(input.payload.basics.units === "kg" ? "kg" : "lbs"), cache_control: { type: "ephemeral" } }],
        tools: [buildDayWriterTool(units, input.payload.training_context.session_length_minutes ?? null, input.blocks.map((b) => b.id))],
        tool_choice: { type: "tool", name: DAY_WRITER_TOOL },
        messages: [{ role: "user", content: buildDayWriterMessage(input) }],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { changed: [], nothing: "", model, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
    }
    const data = (await resp.json()) as ClaudeResponse;
    const toolUse = (data.content ?? []).find((b) => b.type === "tool_use" && b.name === DAY_WRITER_TOOL);
    if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
      return { changed: [], nothing: "", model, error: `no ${DAY_WRITER_TOOL} in the reply (stop_reason=${data.stop_reason})` };
    }
    console.log(`[day-writer] W${input.weekNum}D${input.dayNum} ${model} usage: input=${data.usage?.input_tokens} output=${data.usage?.output_tokens}`);
    return { ...readDayChanges(toolUse.input, input.blocks), model };
  } catch (e) {
    return { changed: [], nothing: "", model, error: (e as Error).message };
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

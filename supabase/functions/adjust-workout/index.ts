/**
 * adjust-workout: AI-assisted workout editing. Serves TWO contracts so the
 * live frontend (old, day-scoped prose) and the new frontend (v3 block-scoped
 * structured propose) can share one deployed function:
 *
 *   • { workout_id, request }  → v1 day adjust → { blocks:[{label,content}], rationale }
 *       (legacy ProgramEditPage AI Edit — still deployed in production)
 *   • { block_id, request }    → v3 block propose → { proposal, original, ai_edit_log_id }
 *       (new per-block AI Edit on ProgramDetailPage; PROPOSE only, one-shot per block)
 *
 * Dispatch is by which key is present. Remove the v1 path once the new
 * frontend is fully shipped and no client sends workout_id.
 */

import { createClient, type SupabaseClient, type User } from "https://esm.sh/@supabase/supabase-js@2";
import { MODELS } from "../_shared/model-profiles.ts";
import { callClaude } from "../_shared/call-claude.ts";
import { searchChunks, deduplicateChunks, formatChunksAsContext } from "../_shared/rag.ts";
import { buildEmitBlockTool, type BlockPrescription, type MovementPrescription } from "../_shared/v2-output-schema.ts";
import {
  computeMergedAvoidance,
  fetchVocabulary,
  type AvoidanceConfirmed,
  type InjuryConstraints,
} from "../_shared/build-writer-payload.ts";
import { buildRecentLoadLine, fetchOutsideTraining } from "../_shared/athlete-activities.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { ARCHIVED_PROGRAM_ERROR, isArchived } from "../_shared/program-archive.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = MODELS.sonnet;

interface ProfileData {
  lifts?: Record<string, number> | null;
  skills?: Record<string, string> | null;
  conditioning?: Record<string, string | number> | null;
  equipment?: Record<string, boolean> | null;
  bodyweight?: number | null;
  units?: string | null;
  injuries_constraints?: string | null;
  injuries_structured?: InjuryConstraints | null;
  injuries_constraints_hash?: string | null;
  injuries_avoidance_confirmed?: AvoidanceConfirmed | null;
}

/** The four columns the avoidance merge reads, appended to both paths' profile selects. */
const AVOIDANCE_COLS = "injuries_constraints, injuries_structured, injuries_constraints_hash, injuries_avoidance_confirmed";

function formatProfile(profile: ProfileData): string {
  const parts: string[] = [];
  const u = profile.units === "kg" ? "kg" : "lbs";
  if (profile.bodyweight && profile.bodyweight > 0) parts.push(`Bodyweight: ${profile.bodyweight} ${u}`);
  if (profile.lifts && Object.keys(profile.lifts).length > 0) {
    const liftStr = Object.entries(profile.lifts)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v} ${u}`)
      .join(", ");
    if (liftStr) parts.push("1RM Lifts — " + liftStr);
  }
  if (profile.skills && Object.keys(profile.skills).length > 0) {
    const skillStr = Object.entries(profile.skills)
      .filter(([, v]) => v && v !== "none")
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
      .join(", ");
    if (skillStr) parts.push("Skills — " + skillStr);
  }
  if (profile.equipment && Object.keys(profile.equipment).length > 0) {
    const unavailable = Object.entries(profile.equipment)
      .filter(([, v]) => v === false)
      .map(([k]) => k.replace(/_/g, " "));
    if (unavailable.length > 0) parts.push("Equipment NOT available — " + unavailable.join(", "));
  }
  // Injury + equipment avoidances, via the same merge program generation uses.
  const { injuries_structured } = computeMergedAvoidance(profile);
  if (injuries_structured.do_not_program.length > 0) {
    parts.push("Do NOT program (needs equipment they do not have) — " + injuries_structured.do_not_program.join(", "));
  }
  const injuryNotes = (profile.injuries_constraints ?? "").trim();
  if (injuryNotes) parts.push("Injury notes (athlete's own words) — " + injuryNotes);
  return parts.join("\n") || "No profile data.";
}

const json = (body: unknown, cors: Record<string, string>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

/* ── v1 day adjust (legacy prose contract) ───────────────────────────── */

const DAY_SYSTEM_PROMPT = `You are an expert CrossFit programming coach. An athlete has a workout they want to adjust. They will describe what they want changed in plain language.

Your job is to modify the workout to satisfy their request while preserving the session's overall intent, time domain, and stimulus.

You have access to:
- The athlete's profile (1RM lifts, skill levels, equipment)
- The workouts on adjacent days (to avoid movement pattern conflicts)
- CrossFit methodology reference material

Rules:
- NEVER program a movement from the athlete's "Do NOT program" list, and never one that conflicts with their injury notes. If the request asks for one, substitute a safe alternative that preserves the stimulus and say so in the rationale. Safety outranks the literal request.
- Modify only the blocks that need to change. Leave unchanged blocks exactly as they are.
- When substituting movements, pick alternatives that preserve the intended stimulus.
- Prescribe weights using the athlete's 1RMs where applicable. Use M/F Rx format (e.g. 185/125).
- If the request doesn't make sense or would compromise the session, explain why in the rationale and suggest an alternative.
- Keep the same block structure (Warm-up, Skills, Strength, Metcon, Cool down). Do not add or remove block headers.
- If changing the strength block, adjust the warm-up to match (e.g. if swapping to cleans, warm-up should include clean prep).

Return JSON only. No preamble, no markdown fences, no explanation outside the JSON.

Format:
{
  "blocks": [
    { "label": "Warm-up", "content": "..." },
    { "label": "Skills", "content": "..." },
    { "label": "Strength", "content": "..." },
    { "label": "Metcon", "content": "..." },
    { "label": "Cool down", "content": "..." }
  ],
  "rationale": "1-2 sentences explaining what was changed and why"
}

Include ALL blocks from the original workout in your response, even ones you did not change.`;

async function handleDayAdjust(
  supa: SupabaseClient,
  user: User,
  workout_id: string,
  userRequest: string,
  cors: Record<string, string>,
): Promise<Response> {
  const { data: workout, error: wErr } = await supa
    .from("program_workouts")
    .select("id, program_id, workout_text, sort_order")
    .eq("id", workout_id)
    .single();
  if (wErr || !workout) return json({ error: "Workout not found" }, cors, 404);

  const { data: program, error: pErr } = await supa
    .from("programs")
    .select("id, user_id, archived_at")
    .eq("id", workout.program_id)
    .single();
  if (pErr || !program || program.user_id !== user.id) return json({ error: "Not authorized" }, cors, 403);
  // Archived programs are view only (2026-11-21).
  if (isArchived(program)) return json({ error: ARCHIVED_PROGRAM_ERROR, code: "PROGRAM_ARCHIVED" }, cors, 409);

  const { data: adjacentWorkouts } = await supa
    .from("program_workouts")
    .select("workout_text, sort_order")
    .eq("program_id", workout.program_id)
    .in("sort_order", [workout.sort_order - 1, workout.sort_order + 1])
    .order("sort_order");
  const prevDay = adjacentWorkouts?.find((w) => w.sort_order === workout.sort_order - 1);
  const nextDay = adjacentWorkouts?.find((w) => w.sort_order === workout.sort_order + 1);

  const { data: profile } = await supa
    .from("athlete_profiles")
    .select(`lifts, skills, conditioning, equipment, bodyweight, units, ${AVOIDANCE_COLS}`)
    .eq("user_id", user.id)
    .single();
  const profileStr = profile ? formatProfile(profile as ProfileData) : "No profile data.";

  let ragContext = "";
  if (OPENAI_API_KEY) {
    const results = await Promise.all([
      searchChunks(supa, `CrossFit programming ${userRequest}`, "journal", OPENAI_API_KEY, 3, 0.25),
      searchChunks(supa, `${userRequest} ${(workout.workout_text ?? "").slice(0, 200)}`, "strength-science", OPENAI_API_KEY, 2, 0.25),
    ]);
    const unique = deduplicateChunks(results.flat());
    if (unique.length > 0) ragContext = "\n\nREFERENCE MATERIAL:\n" + formatChunksAsContext(unique, 6);
  }

  const adjacentContext = [
    prevDay ? `Previous day (Day ${workout.sort_order}):\n${prevDay.workout_text}` : null,
    nextDay ? `Next day (Day ${workout.sort_order + 2}):\n${nextDay.workout_text}` : null,
  ].filter(Boolean).join("\n\n");

  const userPrompt = `ATHLETE PROFILE:
${profileStr}

CURRENT WORKOUT (Day ${workout.sort_order + 1}):
${workout.workout_text}

${adjacentContext ? `ADJACENT DAYS (avoid movement pattern conflicts):\n${adjacentContext}\n` : ""}
ATHLETE'S REQUEST:
${userRequest}
${ragContext}

Modify the workout to satisfy the athlete's request. Return JSON only.`;

  if (!ANTHROPIC_API_KEY) return json({ error: "AI not configured" }, cors, 500);

  const raw = await callClaude({ apiKey: ANTHROPIC_API_KEY, system: DAY_SYSTEM_PROMPT, userContent: userPrompt, maxTokens: 2048 });
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
  if (!parsed.blocks || !Array.isArray(parsed.blocks)) throw new Error("Invalid response format from AI");
  return json({ blocks: parsed.blocks, rationale: parsed.rationale || "" }, cors);
}

/* ── v3 block propose (structured, one-shot per block) ────────────────── */

const BLOCK_SYSTEM_PROMPT = `You are an expert CrossFit coach revising ONE block of an athlete's training program at their request. The athlete describes, in plain language, what they want changed about this block.

You will receive:
  - The block as it currently stands (its prescription)
  - The other blocks in the same day (context only — do NOT change them)
  - The athlete's request
  - Slim athlete context (units, key 1RMs, equipment NOT available, and — when the
    athlete has constraints on file — a do_not_program movement list and injury_notes)
  - The movement vocabulary you must draw from

You will emit: ONE revised block via the \`emit_block\` tool, matching the BlockPrescription schema.

RULES (honor every one):
- Satisfy the athlete's request. If it would compromise safety (loads above 1RM without a max-effort scheme, mixing two monostructural cardio modalities in a metcon, programming an unavailable-equipment or do-not-program movement), adapt to honor safety over the literal ask.
- The \`do_not_program\` list in the athlete context is ABSOLUTE — never emit any movement on it, even if the athlete asks for it by name; substitute the closest safe alternative that preserves the stimulus. \`injury_notes\` are the athlete's own words — honor them even for movements the list doesn't name.
- Preserve the block's intent and time domain UNLESS the athlete explicitly asks to change it. A weight tweak keeps the scheme; "make it longer" changes the work volume, not the movement character.
- Keep the same block_type unless the request clearly requires otherwise.
- All weights in the athlete's units. Plate math: lbs → nearest 5, kg → nearest 2.5. Prescribed barbell weight ≤ the relevant 1RM unless the scheme is an explicit max attempt.
- At most ONE monostructural cardio modality (Row / Bike / Ski-erg / Run / Swim) per metcon. Barbell movements within a metcon share ONE load.
- NO positional/core drills in metcons (planks, hollow rocks/holds, dead bugs, wall sits, dead hangs, static holds) — they're accessory/skills tools. Rep-counted core work (T2B, GHD Sit-Ups, Sit-Ups, V-Ups) is fine. Exception: if the athlete explicitly asks for one, honor their request.
- Alternating/unilateral movements: sets × reps must split evenly per side — even reps per set, or odd reps with an even set count; NEVER odd sets × odd reps (5×3 alternating cannot split).
- Movements use display-name strings from the vocabulary list in the user message.
- Pick exactly ONE work specifier per movement: rep-counted → emit rep_scheme as the per-iteration breakdown ([21,15,9] chipper, [15,15,15] for 3 RFT, [100] single-pass, [10] one AMRAP round); do NOT also set reps. distance-counted → distance + distance_unit with the PER-ROUND distance (unit is ONLY "ft" or "m" — never yards; convert 60 yd → 180 ft, in the prose too), and sets = the rounds count in a multi-round block ("3 RFT: Row 250m" → distance 250, sets 3). calorie-counted (Cal Row / Cal Bike / Cal Ski-erg) → the \`calories\` field with the PER-ROUND calories, same convention ("4 rounds: 15 cal Bike" → calories 15, sets 4); NEVER the summed total across rounds, and NEVER encode calories as reps/rep_scheme. When per-round calories/distance VARY with the scheme, use cal_scheme / distance_scheme ("21-15-9 cal bike" → cal_scheme [21,15,9], calories and sets null — code derives the total).
- Do NOT change how a movement measures work from how it currently stands: if the movement uses distance, keep distance; if calories, keep calories; if reps, keep reps. Never silently convert a "Row 500m" into reps or calories — preserve the measure UNLESS the athlete explicitly asks to change it.
- A rotating-station EMOM's minute count must be a multiple of its station count (3 stations → EMOM 12 or 15, never 14) — every station gets the same number of rounds.
- scheme_format is REQUIRED and TYPED — you do not write a header sentence; code renders the athlete-facing header from scheme_format + the movement rows. Pick the format and fill only its fields: amrap→minutes; emom→minutes (+ stations as movement-index slots, minutes a multiple of the slot count, EVERY movement row assigned to a station — a slot may hold two movements back to back; rest_remainder); rft→rounds; for_time→rounds_pattern for 21-15-9 ladders (must equal the varying movement schemes exactly); intervals→rounds+work_seconds+rest_seconds (+amrap_each_interval); steady→pace_note; work_sets/straight_sets/complex→rest_seconds (+rest_seconds_max); work_up→nothing (the top-set row carries the target); rounds_ntf→rounds. Never emit block_scheme text. Distance prose (scaling_note specs) uses ft or m, never yards.
- Every movement must populate at least one of {sets, reps, rep_scheme, calories, weight, time_seconds, distance} > 0 — OR carry max_effort: true. max_effort means "as many reps/cals as possible in the remaining window" (a finisher inside a bounded clock): set NO volume fields with it, never invent a number. Metcon blocks with a bounded clock only, LAST movement only, at most one per block, never in AMRAPs (AMRAP movements keep fixed per-round reps via rep_scheme).

Emit ONLY the revised block via the emit_block tool. No prose outside the tool call.`;

interface ClaudeToolResponse {
  content?: Array<{ type: string; name?: string; input?: unknown }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

// deno-lint-ignore no-explicit-any
function rowToMovement(m: any): MovementPrescription {
  const mv: MovementPrescription = { movement: m.movement };
  if (m.sets != null) mv.sets = m.sets;
  if (m.reps != null) mv.reps = m.reps;
  if (Array.isArray(m.rep_scheme)) mv.rep_scheme = m.rep_scheme;
  if (m.weight != null) mv.weight = m.weight;
  if (m.weight_unit != null) mv.weight_unit = m.weight_unit;
  if (m.rpe != null) mv.rpe = m.rpe;
  if (m.time_seconds != null) mv.time_seconds = m.time_seconds;
  if (m.distance != null) mv.distance = m.distance;
  if (m.distance_unit != null) mv.distance_unit = m.distance_unit;
  if (m.scaling_note != null) mv.scaling_note = m.scaling_note;
  if (m.target_pct_1rm != null) mv.target_pct_1rm = m.target_pct_1rm;
  if (m.cardio_modality != null) mv.cardio_modality = m.cardio_modality;
  if (m.calories != null) mv.calories = m.calories;
  if (Array.isArray(m.cal_scheme)) mv.cal_scheme = m.cal_scheme;
  if (Array.isArray(m.distance_scheme)) mv.distance_scheme = m.distance_scheme;
  if (m.max_effort === true) mv.max_effort = true;
  return mv;
}

function buildBlockUserMessage(
  original: BlockPrescription,
  siblings: Array<{ block_type: string; block_label: string | null; block_scheme: string | null }>,
  userRequest: string,
  slimAthlete: Record<string, unknown>,
): string {
  const siblingStr = siblings.length
    ? siblings.map((s) => `  - ${s.block_type}${s.block_label ? ` "${s.block_label}"` : ""}${s.block_scheme ? ` — ${s.block_scheme}` : ""}`).join("\n")
    : "  (none)";
  return [
    `CURRENT BLOCK (revise this one):\n${JSON.stringify(original, null, 2)}`,
    "",
    `OTHER BLOCKS IN THIS DAY (context only — do NOT modify):\n${siblingStr}`,
    "",
    `ATHLETE'S REQUEST:\n${userRequest}`,
    "",
    `ATHLETE CONTEXT (units, loads, equipment, vocabulary):\n${JSON.stringify(slimAthlete, null, 2)}`,
    "",
    "Emit the revised block via the emit_block tool. Keep the same block_type unless the request requires otherwise.",
  ].join("\n");
}

async function handleBlockPropose(
  supa: SupabaseClient,
  user: User,
  block_id: string,
  userRequest: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (!ANTHROPIC_API_KEY) return json({ error: "AI not configured" }, cors, 500);

  const { data: block, error: bErr } = await supa
    .from("program_blocks_v2")
    .select("id, program_workout_id, block_type, block_label, block_scheme, scheme_format, time_cap_seconds, block_notes, cardio_modality")
    .eq("id", block_id)
    .single();
  if (bErr || !block) return json({ error: "Block not found" }, cors, 404);

  const { data: workout } = await supa.from("program_workouts").select("id, program_id").eq("id", block.program_workout_id).single();
  if (!workout) return json({ error: "Workout not found" }, cors, 404);
  const { data: program } = await supa.from("programs").select("id, user_id, archived_at").eq("id", workout.program_id).single();
  if (!program || program.user_id !== user.id) return json({ error: "Not authorized" }, cors, 403);
  // Archived programs are view only (2026-11-21).
  if (isArchived(program)) return json({ error: ARCHIVED_PROGRAM_ERROR, code: "PROGRAM_ARCHIVED" }, cors, 409);

  const { count: priorUses } = await supa
    .from("ai_edit_log")
    .select("id", { count: "exact", head: true })
    .eq("block_id", block_id);
  if ((priorUses ?? 0) > 0) return json({ error: "AI Edit already used on this block", code: "BLOCK_LOCKED" }, cors, 409);

  const { data: movementRows } = await supa
    .from("program_movements_v2")
    .select("movement, sets, reps, rep_scheme, weight, weight_unit, rpe, time_seconds, distance, distance_scheme, distance_unit, scaling_note, target_pct_1rm, cardio_modality, calories, cal_scheme, max_effort, sort_order")
    .eq("block_id", block_id)
    .order("sort_order");

  const original: BlockPrescription = {
    block_type: block.block_type,
    ...(block.block_label != null ? { block_label: block.block_label } : {}),
    ...(block.block_scheme != null ? { block_scheme: block.block_scheme } : {}),
    ...(block.scheme_format != null ? { scheme_format: block.scheme_format } : {}),
    ...(block.time_cap_seconds != null ? { time_cap_seconds: block.time_cap_seconds } : {}),
    ...(block.block_notes != null ? { block_notes: block.block_notes } : {}),
    ...(block.cardio_modality != null ? { cardio_modality: block.cardio_modality } : {}),
    movements: (movementRows ?? []).map(rowToMovement),
  };

  const { data: siblingRows } = await supa
    .from("program_blocks_v2")
    .select("block_type, block_label, block_scheme, sort_order")
    .eq("program_workout_id", block.program_workout_id)
    .neq("id", block_id)
    .order("sort_order");

  const [{ data: profile }, vocabulary, recentLoad] = await Promise.all([
    supa.from("athlete_profiles").select(`lifts, skills, conditioning, equipment, bodyweight, units, ${AVOIDANCE_COLS}`).eq("user_id", user.id).single(),
    fetchVocabulary(supa),
    // Outside training last 7 days — grounds "make this easier, I rode hard
    // yesterday" edits in the athlete's actual logged load. Best-effort.
    fetchOutsideTraining(supa, user.id).then(buildRecentLoadLine).catch(() => null),
  ]);
  const prof = (profile ?? {}) as ProfileData;
  const units = (prof.units === "kg" ? "kg" : "lbs") as "lbs" | "kg";
  const equipmentUnavailable = prof.equipment
    ? Object.entries(prof.equipment).filter(([, v]) => v === false).map(([k]) => k.replace(/_/g, " "))
    : [];
  // Same avoidance merge as program generation — confirmed-list hash gate,
  // parsed-list fallback, equipment expansion. Keys are omitted entirely for
  // constraint-free athletes so their prompts are unchanged.
  const avoidance = computeMergedAvoidance(prof);
  const injuryNotes = (prof.injuries_constraints ?? "").trim();
  const slimAthlete = {
    units,
    lifts: prof.lifts ?? {},
    equipment_not_available: equipmentUnavailable,
    ...(avoidance.injuries_structured.do_not_program.length > 0
      ? { do_not_program: avoidance.injuries_structured.do_not_program }
      : {}),
    ...(injuryNotes ? { injury_notes: injuryNotes } : {}),
    ...(recentLoad ? { recent_outside_training: recentLoad } : {}),
    vocabulary,
  };

  const userMessage = buildBlockUserMessage(original, siblingRows ?? [], userRequest.trim(), slimAthlete);

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4000,
      stream: false,
      system: BLOCK_SYSTEM_PROMPT,
      tools: [buildEmitBlockTool(units, null)],
      tool_choice: { type: "tool", name: "emit_block" },
      messages: [{ role: "user", content: userMessage }],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    console.warn(`[adjust-workout] Anthropic HTTP ${resp.status}: ${body.slice(0, 300)}`);
    return json({ error: "AI request failed" }, cors, 502);
  }

  const data = (await resp.json()) as ClaudeToolResponse;
  const toolUse = (data.content ?? []).find((b) => b.type === "tool_use" && b.name === "emit_block");
  if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
    console.warn(`[adjust-workout] no emit_block tool_use; stop_reason=${data.stop_reason}`);
    return json({ error: "AI did not return a valid block" }, cors, 502);
  }
  const proposal = toolUse.input as BlockPrescription;

  const { data: logRow, error: logErr } = await supa
    .from("ai_edit_log")
    .insert({ user_id: user.id, block_id, request: userRequest.trim(), original, proposal, outcome: null })
    .select("id")
    .single();
  if (logErr || !logRow) {
    console.error("[adjust-workout] ai_edit_log insert failed:", logErr?.message);
    return json({ error: "Failed to record edit" }, cors, 500);
  }

  return json({ proposal, original, ai_edit_log_id: (logRow as { id: string }).id }, cors);
}

/* ── dispatch ─────────────────────────────────────────────────────────── */

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing authorization header" }, cors, 401);

    const supa = createClient(SUPABASE_URL, SUPABASE_KEY);
    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authErr } = await supa.auth.getUser(token);
    if (authErr || !user) return json({ error: "Invalid token" }, cors, 401);

    const body = await req.json();
    const userRequest = body?.request;
    if (!userRequest || typeof userRequest !== "string") return json({ error: "request is required" }, cors, 400);

    // New v3 block-scoped propose.
    if (body?.block_id) return await handleBlockPropose(supa, user, body.block_id, userRequest, cors);
    // Legacy day-scoped prose adjust (still used by the deployed production frontend).
    if (body?.workout_id) return await handleDayAdjust(supa, user, body.workout_id, userRequest, cors);

    return json({ error: "block_id or workout_id is required" }, cors, 400);
  } catch (err) {
    console.error("adjust-workout error:", err);
    return json({ error: (err as Error).message }, cors, 500);
  }
});

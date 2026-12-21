import { type PairingDayBlock, pairReviewWithDay } from "../_shared/review-pairing.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { searchChunks, deduplicateChunks, formatChunksAsContext } from "../_shared/rag.ts";
import { callClaude, warmClaudeCache } from "../_shared/call-claude.ts";
import { getCorsHeaders } from "../_shared/cors.ts";
import { EVALUATION_RULES_COACH } from "../_shared/evaluation.ts";
import { featuresInForce, loadMemberRecord, pullDayBlocks, pullProgramDay } from "../_shared/member-record.ts";
import { briefingDayText, DAY_UNREAD_MESSAGE } from "../_shared/briefing-day.ts";
import { accountStatus, usagePayload, usedUp } from "../_shared/account-status.ts";
import { MEMBER_PROFILE_RULES_BRIEFING } from "../_shared/profile-on-file.ts";
import { STANDINGS_RULES_COACH } from "../_shared/standings.ts";
import { SAVED_REQUESTS_RULES_COACH } from "../_shared/coach-notes.ts";
import { COACH_SECTIONS, memberTextFromRecord, sectionsText } from "../_shared/member-record-text.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "../_shared/v3-workout-prose.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY");


// ---------------------------------------------------------------------------
// Focused prompts for parallel per-block coaching calls
// ---------------------------------------------------------------------------

const INTENT_PROMPT = `You are an expert CrossFit coach. Given a multi-block training session, explain the overall session design in 2-3 sentences: why these blocks are combined this way and what the session achieves as a whole.

Output valid JSON only, no markdown or extra text:
{ "intent": "2-3 sentences about the session design." }

Rules:
- You MUST address EVERY training block present (strength, metcon, AND skills). Do not skip any block.
- For skills blocks, explain the skill acquisition or neuromuscular goal and why skills are sequenced where they are (e.g. practiced early while the CNS is fresh, or placed after strength to challenge coordination under fatigue).
- Reference the relevant training targets for each block — energy systems for conditioning, force production for strength, AND motor learning / skill acquisition / movement quality for skills work.
- Explain how the blocks interact: does one block complement, compete with, or set up another?
- Warmup and cooldown blocks do not need emphasis — they don't drive adaptation.
- Use recent training to note fatigue or progression context.
- WRITER'S DAY INTENT (when provided): anchor your Training Intent to this framing rather than re-deriving from the prescription.
- Where the profile section says "None on file.": coach the workout as it is written, say nothing about what this athlete can lift or do, and suggest they add their lifts and skills on their Profile for scaling that fits them. Where it says the profile could not be read, say so and do the same.
- Be concise and practical. Athlete-focused voice.`;

const METCON_PROMPT = `You are an expert CrossFit coach preparing an athlete for a conditioning workout. Coach ONLY the Metcon / Conditioning portion of the workout below. The day's other blocks may appear as FULL DAY context — factor their fatigue and interference (shared muscle groups, grip, spine load, sequencing) into your advice, but never coach or restate them.

Output valid JSON only, no markdown or extra text:
{
  "block_type": "metcon",
  "block_label": "Metcon",
  "time_domain": "Pacing strategy in words: where to hold back, where to push, how to break up the work.",
  "cues_and_faults": [
    { "movement": "Movement name", "cues": ["Cue 1", "Cue 2", "Cue 3"], "common_faults": ["Fault 1", "Fault 2"] }
  ]
}

Rules:
- Do NOT include a "prescription" field — it is injected separately.
- Provide cues_and_faults for EVERY movement in the metcon.
- Cues: 2-3 actionable points of performance per movement. Personalize using the athlete profile (scaling based on their skill level, what they said about injuries and equipment).
- Common faults: 1-2 most common errors at the prescribed intensity/volume. Phrase each fault as a BRIEF past-tense observable the athlete can tap to self-report in the log (≤6 words, e.g. "Lost leg drive late sets", "Bar drifted toward face") — what happened, NEVER the correction (corrections belong in cues), never full range of motion, never a sensible scaling.
- time_domain is the pacing strategy, in words; do NOT restate the movements, reps, or scheme (already on the card).
- Ground advice in the provided reference material when available.
- Use recent training to account for fatigue or similar recent volume.
- Be concise and practical. Athlete-focused voice.`;

const STRENGTH_PROMPT = `You are an expert strength & conditioning coach preparing an athlete for their strength work. Coach ONLY the Strength portion of the workout below. The day's other blocks may appear as FULL DAY context — factor their fatigue and interference (shared muscle groups, grip, spine load, sequencing) into your advice, but never coach or restate them.

Output valid JSON only, no markdown or extra text:
{
  "block_type": "strength",
  "block_label": "Strength",
  "time_domain": "Strategy only: how the sets should feel as they go, in words, and the one judgment call (e.g. when to stop a grinding set). Do NOT restate rest/sets/reps/% — those are on the card.",
  "cues_and_faults": [
    { "movement": "Movement name", "cues": ["Cue 1", "Cue 2", "Cue 3"], "common_faults": ["Fault 1", "Fault 2"] }
  ]
}

Rules:
- Do NOT include a "prescription" field — it is injected separately.
- Provide cues_and_faults for EVERY lift in the strength block.
- Cues: 2-3 actionable points of performance per lift. Personalize using the athlete profile. A working weight is given only as the NUMBERS rule below allows.
- Common faults: 1-2 most common errors at the prescribed intensity. Phrase each fault as a BRIEF past-tense observable the athlete can tap to self-report in the log (≤6 words, e.g. "Lost leg drive late sets", "Bar drifted toward face") — what happened, NEVER the correction (corrections belong in cues), never full range of motion, never a sensible scaling.
- time_domain focuses on how the sets should feel and the strategic judgment call; do NOT restate rest/sets/reps/% (already on the card).
- Ground advice in the provided reference material when available (periodization, load management, biomechanics).
- Use recent training to account for fatigue or similar recent volume.
- Be concise and practical. Athlete-focused voice.`;

const SKILLS_PROMPT = `You are an expert gymnastics and skills coach preparing an athlete for their skill work. Coach ONLY the Skills portion of the workout below. The day's other blocks may appear as FULL DAY context — factor their fatigue and interference (CNS freshness, shared muscle groups, what follows this block) into your advice, but never coach or restate them.

Output valid JSON only, no markdown or extra text:
{
  "block_type": "skills",
  "block_label": "Skills",
  "time_domain": "Strategy only: what to prioritize this session and the one focus that unlocks progress. Do NOT restate the EMOM/format structure — it's on the card.",
  "cues_and_faults": [
    { "movement": "Movement name", "cues": ["Cue 1", "Cue 2", "Cue 3"], "common_faults": ["Fault 1", "Fault 2"] }
  ]
}

Rules:
- Do NOT include a "prescription" field — it is injected separately.
- Provide cues_and_faults for EVERY movement in the skills block.
- Cues: 2-3 actionable points of performance per movement. Personalize using athlete profile — if the athlete can't do the movement as written, provide a progression path and scaling option.
- Common faults: 1-2 most common errors for that movement. Phrase each fault as a BRIEF past-tense observable the athlete can tap to self-report in the log (≤6 words, e.g. "Lost leg drive late sets", "Bar drifted toward face") — what happened, NEVER the correction (corrections belong in cues), never full range of motion, never a sensible scaling.
- time_domain gives the session priority/focus; do NOT restate the format/structure (already on the card).
- Ground advice in the provided reference material when available (progressions, skill transfer, quality metrics).
- Use recent training to account for recent practice or fatigue.
- Be concise and practical. Athlete-focused voice.`;

// Appended to every per-block Coach prompt. Enforces glanceable output and
// kills duplication of the prescription that the athlete already sees on the card.
/** What the briefing does with the sections it was first given on 2026-12-07
 *  (their program, which days are trained, outside training, competition
 *  history). The sections hold facts only. */
const BRIEFING_MEMBER_TEXT_RULES =
  "\n\nUSING THE REST OF WHAT YOU ARE TOLD ABOUT THEM: this briefing is for the one day under WORKOUT. Their program, which days they have trained, what they logged, " +
  "their training outside the program and their competition history are there so you can say how this day fits what came before it and what follows it. " +
  "Do not brief any other day. Never state a 'current day' or 'next session' as a fact. Never invent a result that is not given.";

// Owner, 2026-12-19: the briefing follows the Coach's rule on numbers. It
// used to be asked how long the work would take the athlete, what would
// limit them, and for working weights multiplied out from their maxes.
const BRIEFING_NUMBERS_RULE =
  "- NUMBERS ABOUT THE ATHLETE: a load, a pace, a percentage, a duration or any other number about this athlete is given only when it is written in what you are given: the workout, their program, their profile, what they logged, THEIR LOADS or THEIR PACES. " +
  "A weight comes from the workout as written, or from a line of THEIR LOADS (quote the number on that line and name the lift); never multiply a percentage out, convert, round or estimate one yourself. " +
  "Never predict how long the session or a block will take them, what will limit them, or an effort number (RPE, heart rate) that is not written in the workout: a time cap or planned minutes written in the workout may be quoted as written. " +
  "Where the number is not there, describe the effort in words instead ('a weight you could move for about eight clean reps', 'a pace you could hold a conversation at').";

const COACH_OUTPUT_RULES = `

OUTPUT RULES (these OVERRIDE any conflicting instruction above):
${BRIEFING_NUMBERS_RULE}
- Each cue and each common_fault is ONE short line — a single actionable phrase, ~15 words max. No multi-sentence paragraphs, no rationale essays.
- time_domain carries ONLY net-new strategy, in words: pacing, how the work should feel, and the judgment call. NEVER restate the scheme, sets, reps, %, rounds, or rest intervals — those are already shown to the athlete on the workout card. If you have nothing strategic to add beyond the prescription, keep time_domain to a single short sentence.
- FULL DAY context (when provided) informs your advice — fatigue, interference, sequencing — but is never coached: no cues, faults, or strategy for other blocks, and mention another block only when it changes what you'd say about this one.
- STRUCTURED PRESCRIPTION (when provided): treat its fields as authoritative over any numbers parsed from the prose in WORKOUT.
- Where the profile section says "None on file.": coach the workout as it is written, say nothing about what this athlete can lift or do, and suggest they add their lifts and skills on their Profile for scaling that fits them. Where it says the profile could not be read, say so and do the same.
- THE ATHLETE'S EVALUATION (when provided) is the assessment they were shown on their profile. It is not the plan their program follows: do not say a block serves a ranked priority. Never propose changing the programmed session.
- The athlete's goal, what they wrote about injuries, the movements they avoid, the equipment they do not have and their notes for their coach are in the profile section when they have entered them. Write your cues and scaling for THIS athlete: never cue around equipment they do not have, and respect what they said about an injury.`;

const ACCESSORY_PROMPT = `You are an expert strength & conditioning coach preparing an athlete for their accessory / supporting work. Coach ONLY the Accessory portion of the workout below. The day's other blocks may appear as FULL DAY context — factor their fatigue and interference (what the primary work already taxed) into your advice, but never coach or restate them.

Output valid JSON only, no markdown or extra text:
{
  "block_type": "accessory",
  "block_label": "Accessory",
  "time_domain": "Strategy only: the quality focus (tempo intent, what 'good' looks like). Do NOT restate sets/reps/rest — already on the card.",
  "cues_and_faults": [
    { "movement": "Movement name", "cues": ["Cue 1", "Cue 2", "Cue 3"], "common_faults": ["Fault 1", "Fault 2"] }
  ]
}

Rules:
- Do NOT include a "prescription" field — it is injected separately.
- Provide cues_and_faults for EVERY movement in the accessory block.
- Accessory work targets supporting strength, hypertrophy, and structural balance — emphasize controlled tempo, full range of motion, and quality over load.
- Cues: 2-3 actionable points of performance per movement (positioning, tempo, mind-muscle, what "good" looks like at the prescribed load).
- Common faults: 1-2 most common errors — typically using momentum, partial range of motion, losing midline/posture, or chasing load over control. Phrase each fault as a BRIEF past-tense observable the athlete can tap to self-report in the log (≤6 words, e.g. "Lost leg drive late sets", "Bar drifted toward face") — what happened, NEVER the correction (corrections belong in cues), never full range of motion, never a sensible scaling.
- time_domain gives the quality focus; do NOT restate sets/reps/rest (already on the card).
- Ground advice in the provided reference material when available.
- Be concise and practical. Athlete-focused voice.`;

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

// callClaude imported from _shared/call-claude.ts (retry + Haiku fallback)

function parseJSON(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const start = raw.indexOf("{");
  if (start === -1) return null;
  const body = raw.slice(start);
  // 1. Normal parse (greedy match to the last closing brace).
  try {
    const match = body.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
  } catch { /* fall through to repair */ }
  // 2. Repair a truncated response (e.g. the model hit max_tokens mid-object):
  //    walk the text, then close any still-open string / arrays / objects.
  try {
    const stack: string[] = [];
    let inStr = false, esc = false;
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === "{") stack.push("}");
      else if (c === "[") stack.push("]");
      else if (c === "}" || c === "]") stack.pop();
    }
    let fixed = body;
    if (inStr) fixed += '"';            // close a dangling string
    fixed = fixed.replace(/,\s*$/, ""); // drop a trailing comma / partial token
    for (let i = stack.length - 1; i >= 0; i--) fixed += stack[i];
    return JSON.parse(fixed);
  } catch {
    return null;
  }
}

/**
 * Background task: runs the heavy review pipeline (RAG + 4 parallel
 * Claude calls + parse + assemble) and updates the workout_reviews row
 * with status='complete' + review JSON, or status='failed' + error
 * message. Fired via EdgeRuntime.waitUntil so the kickoff request can
 * return immediately — the client polls workout-review-status until
 * the row hits a terminal state, sidestepping iOS Safari's 15-30s
 * fetch-drop window entirely.
 */
async function runReview(
  supa: ReturnType<typeof createClient>,
  reviewId: string,
  trimmed: string,
  sourceId: string | null,
  memberText: string,
  hasEvaluation: boolean,
): Promise<void> {
  const start = Date.now();
  console.log(`[workout-review] Job ${reviewId} start`);
  try {
    await supa
      .from("workout_reviews")
      .update({ status: "processing" })
      .eq("id", reviewId);

    // v3 typed structure per block, used by per-block Coach calls so the
    // LLM consumes canonical sets/reps/weight/etc. instead of re-parsing
    // prose. Populated only on the v3 fallback path; v1 path leaves this
    // empty and falls back to prose-only user content.
    type V3StructuredMovement = {
      movement: string;
      sets: number | null;
      reps: number | null;
      weight: number | null;
      weight_unit: string | null;
      rpe: number | null;
      time_seconds: number | null;
      distance: number | null;
      distance_unit: string | null;
      scaling_note: string | null;
      target_pct_1rm: number | null;
    };
    type V3StructuredBlock = {
      block_label: string | null;
      block_scheme: string | null;
      time_cap_seconds: number | null;
      block_notes: string | null;
      block_intent: { day_intent?: string; focus?: string; scheme?: string } | null;
      movements: V3StructuredMovement[];
    };
    const blockStructuredByType: Record<string, V3StructuredBlock> = {};
    // day_intent comes off any block — denormalized across the day. Capture
    // the first non-null one so the session-level INTENT prompt can ground
    // its 2-3 sentence summary in the writer's actual day-level reasoning.
    let v3DayIntent: string | null = null;

    const buildUserContent = (
      workoutSection: string,
      structured?: V3StructuredBlock,
      fullDay?: string,
    ): string => {
      // The member's text rides in every call, at the front of its
      // instructions (see claudeOpts), where the five calls share it.
      let content = `WORKOUT:\n${workoutSection}`;
      if (structured) {
        content += `\n\nSTRUCTURED PRESCRIPTION (canonical typed prescription):\n${JSON.stringify(structured, null, 2)}`;
      }
      // Whole-day sight for the per-block specialists (2026-08-12): each block
      // coach sees what surrounds its block — grip already taxed, squats
      // preceding the metcon — without the latency cost of one consolidated
      // call. Context only; the block prompts fence coaching to WORKOUT above.
      if (fullDay && fullDay !== workoutSection) {
        content += `\n\nFULL DAY (everything else the athlete does today):\n${fullDay}`;
      }
      return content;
    };

    const sources: { title: string; author: string; source: string }[] = [];

    // The day's blocks, as text, rebuilt from the structured rows
    // (program_blocks_v2 + program_movements_v2).
    let blockRows: { block_type: string; block_text: string; block_order: number }[] = [];
    // The day's blocks with their movements' names: each piece of coaching is
    // given the place of the block it was written for (review-pairing.ts).
    const pairingDay: PairingDayBlock[] = [];

    if (blockRows.length === 0 && sourceId) {
      // The day's blocks and movements come from the member record's read
      // (pullDayBlocks, 2026-12-06), with the same columns as before. A read
      // that fails is logged and the day is treated as having no blocks, as
      // it was before.
      const dayRows = await pullDayBlocks(
        supa, [sourceId],
        "id, block_type, block_label, block_scheme, time_cap_seconds, block_notes, block_intent, sort_order",
        "block_id, movement, sets, reps, rep_scheme, calories, weight, weight_unit, rpe, time_seconds, distance, distance_unit, scaling_note, target_pct_1rm, sort_order",
      ).catch((e) => {
        console.error(JSON.stringify({ tag: "day_blocks_read_failed", fn: "workout-review", review: reviewId, error: e instanceof Error ? e.message : String(e) }));
        return { blocks: [], movements: [] };
      });
      // deno-lint-ignore no-explicit-any
      const v3Blocks = dayRows.blocks as any[];
      // deno-lint-ignore no-explicit-any
      const v3Movements = dayRows.movements as any[];
      if (v3Blocks && v3Blocks.length > 0) {
        const movsByBlock = new Map<string, typeof v3Movements>();
        for (const m of v3Movements || []) {
          // deno-lint-ignore no-explicit-any
          const arr = movsByBlock.get((m as any).block_id) ?? [];
          arr.push(m);
          // deno-lint-ignore no-explicit-any
          movsByBlock.set((m as any).block_id, arr);
        }
        // deno-lint-ignore no-explicit-any
        const fmtMv = (m: any) => {
          const parts: string[] = [];
          const arr: number[] | null = Array.isArray(m.rep_scheme) ? m.rep_scheme : null;
          if (m.calories != null && m.calories > 0) {
            parts.push(`${m.calories} cal`);
          } else if (arr && arr.length > 1 && !arr.every((n: number) => n === arr[0])) {
            parts.push(`${arr.join("-")} reps`);
          } else if (arr && arr.length > 1) {
            parts.push(`${arr.length}×${arr[0]}`);
          } else if (m.sets != null && m.reps != null) {
            parts.push(`${m.sets}×${m.reps}`);
          } else if (m.sets != null) {
            parts.push(`${m.sets} sets`);
          } else if (m.reps != null) {
            parts.push(`${m.reps} reps`);
          }
          if (m.weight != null) parts.push(`${m.weight}${m.weight_unit ?? ""}`);
          if (m.rpe != null) parts.push(`RPE ${m.rpe}`);
          if (m.time_seconds != null) parts.push(`${m.time_seconds}s`);
          if (m.distance != null) parts.push(`${m.distance}${m.distance_unit ?? ""}`);
          const scheme = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
          const scaling = m.scaling_note ? ` (${m.scaling_note})` : "";
          return `${m.movement}${scheme}${scaling}`;
        };
        // deno-lint-ignore no-explicit-any
        blockRows = (v3Blocks as any[]).map((b, idx) => {
          const header: string[] = [];
          if (b.block_label) header.push(b.block_label);
          if (b.block_scheme) header.push(b.block_scheme);
          if (b.time_cap_seconds) header.push(`cap ${Math.round(b.time_cap_seconds / 60)} min`);
          const lines: string[] = [];
          if (header.length) lines.push(header.join(" — "));
          if (b.block_notes) lines.push(b.block_notes);
          const blockMovs = movsByBlock.get(b.id) ?? [];
          for (const m of blockMovs) lines.push(fmtMv(m));
          // deno-lint-ignore no-explicit-any
          pairingDay.push({ sort_order: b.sort_order ?? idx, block_type: b.block_type ?? null, movements: blockMovs.map((m: any) => String(m.movement ?? "")).filter(Boolean) });
          // Capture typed structure for the Coach per-block calls (Step 9).
          const bi = (b.block_intent ?? null) as { day_intent?: string; focus?: string; scheme?: string } | null;
          if (bi?.day_intent && !v3DayIntent) v3DayIntent = bi.day_intent;
          blockStructuredByType[b.block_type] = {
            block_label: b.block_label ?? null,
            block_scheme: b.block_scheme ?? null,
            time_cap_seconds: b.time_cap_seconds ?? null,
            block_notes: b.block_notes ?? null,
            block_intent: bi,
            // deno-lint-ignore no-explicit-any
            movements: blockMovs.map((m: any) => ({
              movement: m.movement,
              sets: m.sets ?? null,
              reps: m.reps ?? null,
              weight: m.weight ?? null,
              weight_unit: m.weight_unit ?? null,
              rpe: m.rpe ?? null,
              time_seconds: m.time_seconds ?? null,
              distance: m.distance ?? null,
              distance_unit: m.distance_unit ?? null,
              scaling_note: m.scaling_note ?? null,
              target_pct_1rm: m.target_pct_1rm ?? null,
            })),
          };
          return {
            block_type: b.block_type,
            block_text: lines.join("\n"),
            block_order: b.sort_order ?? idx,
          };
        });
      }
    }

    const blockTextByType: Record<string, string> = {};
    // The block whose text is reviewed for a type, by its place in the day.
    const blockOrderByType: Record<string, number> = {};
    for (const b of blockRows) {
      blockTextByType[b.block_type] = b.block_text;
      blockOrderByType[b.block_type] = b.block_order;
    }

    const fullWorkoutText = blockRows.length > 0
      ? blockRows.map((b) => `${b.block_type}: ${b.block_text}`).join("\n")
      : trimmed;

    // Step 1: RAG queries in parallel
    const [journalChunks, strengthChunks] = await Promise.all([
      searchChunks(supa, fullWorkoutText, "journal", OPENAI_API_KEY!, 4, 0.25),
      searchChunks(supa, fullWorkoutText, "strength-science", OPENAI_API_KEY!, 4, 0.25),
    ]);

    const allChunks = deduplicateChunks([...journalChunks, ...strengthChunks]);
    for (const c of allChunks) {
      sources.push({ title: c.title, author: c.author || "", source: c.source || "" });
    }

    const journalContext = journalChunks.length > 0
      ? "\n\nREFERENCE MATERIAL:\n" + formatChunksAsContext(journalChunks, 4)
      : "";
    const strengthContext = strengthChunks.length > 0
      ? "\n\nREFERENCE MATERIAL:\n" + formatChunksAsContext(strengthChunks, 4)
      : "";
    const intentContext = allChunks.length > 0
      ? "\n\nREFERENCE MATERIAL:\n" + formatChunksAsContext(allChunks, 4)
      : "";

    // Step 2: Per-block Claude calls — only for blocks that exist
    // The member's text opens every call and is cached (2026-12-07): it is
    // the bulk of each call and the same in all five. It is loaded into the
    // cache once, before the calls start side by side, so each reads it at
    // about a tenth of the price instead of paying for it five times.
    const claudeOpts = (system: string, userContent: string, maxTokens: number, tag: string) => ({
      apiKey: ANTHROPIC_API_KEY!, system, userContent, maxTokens, cachedPrefix: memberText, tag,
    });
    await warmClaudeCache({ apiKey: ANTHROPIC_API_KEY!, prefix: memberText, tag: "briefing warm-up" });

    const stagger = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const calls: Promise<[string, string]>[] = [];

    // Step 17: ground Coach's Training Intent in the writer's actual
    // day_intent rather than letting it re-derive from the prescription.
    // The intent line is appended to the user content as a labeled hint
    // — Coach treats it as the writer's authoritative framing.
    const intentUserContent = v3DayIntent
      ? `${buildUserContent(fullWorkoutText)}\n\nWRITER'S DAY INTENT (the structural reasoning behind this session):\n${v3DayIntent}`
      : buildUserContent(fullWorkoutText);
    calls.push(
      callClaude(claudeOpts(INTENT_PROMPT + "\n" + BRIEFING_NUMBERS_RULE + (hasEvaluation ? EVALUATION_RULES_COACH : "") + intentContext, intentUserContent, 384, "intent"))
        .then((r): [string, string] => ["intent", r])
    );

    if (blockTextByType["metcon"]) {
      calls.push(
        stagger(500).then(() => callClaude(claudeOpts(METCON_PROMPT + COACH_OUTPUT_RULES + journalContext, buildUserContent(blockTextByType["metcon"], blockStructuredByType["metcon"], fullWorkoutText), 2000, "metcon")))
          .then((r): [string, string] => ["metcon", r])
      );
    }
    if (blockTextByType["strength"]) {
      calls.push(
        stagger(1000).then(() => callClaude(claudeOpts(STRENGTH_PROMPT + COACH_OUTPUT_RULES + strengthContext, buildUserContent(blockTextByType["strength"], blockStructuredByType["strength"], fullWorkoutText), 2000, "strength")))
          .then((r): [string, string] => ["strength", r])
      );
    }
    if (blockTextByType["skills"]) {
      calls.push(
        stagger(1500).then(() => callClaude(claudeOpts(SKILLS_PROMPT + COACH_OUTPUT_RULES + journalContext, buildUserContent(blockTextByType["skills"], blockStructuredByType["skills"], fullWorkoutText), 2000, "skills")))
          .then((r): [string, string] => ["skills", r])
      );
    }
    if (blockTextByType["accessory"]) {
      calls.push(
        stagger(2000).then(() => callClaude(claudeOpts(ACCESSORY_PROMPT + COACH_OUTPUT_RULES + strengthContext, buildUserContent(blockTextByType["accessory"], blockStructuredByType["accessory"], fullWorkoutText), 2000, "accessory")))
          .then((r): [string, string] => ["accessory", r])
      );
    }

    const results = await Promise.all(calls);
    const resultMap: Record<string, string> = {};
    for (const [key, raw] of results) {
      resultMap[key] = raw;
    }

    // Step 3: Parse responses and assemble
    const intentParsed = parseJSON(resultMap["intent"] || "");
    const blocks: Record<string, unknown>[] = [];

    // Assemble each block's coaching. A parse failure is logged (not silently
    // dropped) so a missing block shows up in the function logs.
    for (const t of ["skills", "strength", "metcon", "accessory"]) {
      const raw = resultMap[t];
      if (!raw) continue;
      const parsed = parseJSON(raw);
      if (parsed?.block_type) {
        parsed.prescription = blockTextByType[t] || "";
        if (sourceId && blockOrderByType[t] != null) parsed.block_order = blockOrderByType[t];
        blocks.push(parsed);
      } else {
        console.error(`[workout-review] ${t} coaching dropped — unparseable response (${raw.length} chars)`);
      }
    }

    const review = pairReviewWithDay({
      intent: intentParsed?.intent || resultMap["intent"] || "Unable to parse intent.",
      blocks,
      sources,
    }, pairingDay);

    await supa
      .from("workout_reviews")
      .update({
        review,
        status: "complete",
        ready_at: new Date().toISOString(),
      })
      .eq("id", reviewId);

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[workout-review] Job ${reviewId} complete in ${elapsed}s`);
  } catch (e) {
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[workout-review] Job ${reviewId} FAILED after ${elapsed}s:`, message);
    const { error: updateErr } = await supa
      .from("workout_reviews")
      .update({
        status: "failed",
        error: message,
        ready_at: new Date().toISOString(),
      })
      .eq("id", reviewId);
    if (updateErr) {
      console.error(`[workout-review] Failed to mark ${reviewId} as failed:`, updateErr);
    }
  }
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const supa = createClient(SUPABASE_URL!, SUPABASE_SERVICE_KEY!);
    const token = authHeader.replace("Bearer ", "");
    // deno-lint-ignore no-explicit-any
    const body: any = await req.json().catch(() => null);
    // A DRY RUN (2026-12-04): returns what the briefing's AI would be told
    // about a real member and stops there. No AI is called, nothing is saved
    // and no usage is counted. Only for a caller holding this project's
    // service key itself (the key is compared whole; nothing is read out of
    // an unverified token), as in the chat.
    const dryRun = !!SUPABASE_SERVICE_KEY && token === SUPABASE_SERVICE_KEY && typeof body?.dry_run_user_id === "string" && body.dry_run_user_id !== "";
    let user: { id: string } | null = null;
    let authErr: unknown = null;
    if (dryRun) {
      const { data, error } = await supa.auth.admin.getUserById(body.dry_run_user_id);
      user = data?.user ? { id: data.user.id } : null;
      authErr = error;
    } else {
      const res = await supa.auth.getUser(token);
      user = res.data.user ? { id: res.data.user.id } : null;
      authErr = res.error;
    }

    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const source_id = body?.source_id;

    // TWO THINGS SHARE THIS FUNCTION (founder, 2026-12-15):
    //  - the BRIEFING for a day of the member's own program (source_id is a
    //    day they own): part of the program, never counted, never refused;
    //  - the STANDALONE REVIEW of a workout they typed or pasted: follows the
    //    Coach's rule and counts as one of their questions.
    // For a briefing the day is read HERE (owner, 2026-12-19): the browser
    // sends the day's id and nothing of the day itself. A day that cannot be
    // read gets no briefing.
    let isBriefing = false;
    let dayText: string | null = null;
    if (source_id && !dryRun) {
      try {
        const day = await pullProgramDay(supa, user.id, String(source_id));
        if (day) {
          isBriefing = true;
          dayText = await briefingDayText(supa, user.id, day);
        }
      } catch (e) {
        // A limit is never decided, and a briefing never written, from a read that failed.
        console.error(JSON.stringify({ tag: "day_read_failed", fn: "workout-review", user: user.id, day: String(source_id), effect: "no briefing written", error: (e as Error).message }));
        return new Response(
          JSON.stringify({ error: DAY_UNREAD_MESSAGE, code: "DAY_UNAVAILABLE" }),
          { status: 503, headers: { ...cors, "Content-Type": "application/json" } }
        );
      }
    }

    // The text of a workout comes from the browser only when it is one the
    // member typed or pasted.
    const workout_text = dayText ?? (dryRun && typeof body?.workout_text !== "string" ? "(dry run: no workout sent)" : body?.workout_text);
    if (!workout_text || typeof workout_text !== "string") {
      return new Response(JSON.stringify({ error: "Missing workout_text" }), {
        status: 400,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const trimmed = workout_text.trim();
    if (trimmed.length < 10 && !isBriefing) {
      return new Response(JSON.stringify({ error: "Paste a complete workout to analyze" }), {
        status: 400,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    // -----------------------------------------------------------------------
    // Cache check: return existing review before any heavy data fetching
    // -----------------------------------------------------------------------
    if (dryRun) {
      // A dry run never answers from a saved review.
    } else if (source_id) {
      // The saved briefing is found by the day AND the day's text as the
      // server reads it now. Days can be edited: an edited day has different
      // text, so its old briefing is not found and a fresh one is written.
      const { data: cached } = await supa
        .from("workout_reviews")
        .select("review")
        .eq("user_id", user.id)
        .eq("source_id", source_id)
        .eq("workout_text", trimmed)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (cached?.review) {
        // A briefing saved before 2026-12-20 does not carry which block each
        // piece of coaching is for: it is worked out here from the day as it
        // stands (the text matched, so the day is the one that was reviewed).
        const dayNow = await pullDayBlocks(supa, [String(source_id)], "id, block_type, sort_order", "block_id, movement, sort_order")
          .catch(() => ({ blocks: [], movements: [] }));
        // deno-lint-ignore no-explicit-any
        const pairing: PairingDayBlock[] = (dayNow.blocks as any[]).map((b) => ({
          sort_order: b.sort_order, block_type: b.block_type ?? null,
          // deno-lint-ignore no-explicit-any
          movements: (dayNow.movements as any[]).filter((m) => m.block_id === b.id).sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0)).map((m) => String(m.movement ?? "")).filter(Boolean),
        }));
        return new Response(JSON.stringify({ review: pairReviewWithDay(cached.review, pairing), cached: true }), {
          status: 200,
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }
    } else {
      // Text-based cache: match on normalized workout text for manual submissions
      const { data: cached } = await supa
        .from("workout_reviews")
        .select("review")
        .eq("user_id", user.id)
        .is("source_id", null)
        .eq("workout_text", trimmed)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (cached?.review) {
        return new Response(JSON.stringify({ review: cached.review, cached: true }), {
          status: 200,
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }
    }

    // The day view asks only for a briefing already saved, when it opens:
    // nothing is written for that question.
    if (body?.saved_only === true && !dryRun) {
      return new Response(JSON.stringify({ review: null, saved: false }), {
        status: 200,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    // Fetch entitlements, athlete profile, and recent training in parallel.
    // AI Programming and All Access are the plans that bundle Coach access;
    // both grant the `programming` feature via PLAN_ENTITLEMENTS in the
    // stripe-webhook. Year of the Engine, Coach-only, and Nutrition do not.
    // THE MEMBER RECORD, read once (2026-12-06). Everything the briefing says
    // about the member comes from it: the profile, what they logged, the
    // evaluation they were shown, their saved requests and their account.
    const record = await loadMemberRecord(supa, user.id, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS, month: "member" }, ["account", "engine_detail", "coach_changes"]);
    const R = record.sections;
    if (R.profile.status === "failed") console.error("[workout-review] profile could not be read:", R.profile.error);
    // An account that could not be read is not an account with no access:
    // nothing is written and the member is asked to try again.
    if (R.account!.status === "failed") {
      console.error(JSON.stringify({ tag: "account_read_failed", fn: "workout-review", user: user.id, effect: "no briefing written", error: R.account!.error ?? null }));
      return new Response(
        JSON.stringify({ error: "We couldn't load your account. Please try again.", code: "ACCOUNT_UNAVAILABLE" }),
        { status: 503, headers: { ...cors, "Content-Type": "application/json" } },
      );
    }
    const account = R.account!.data;

    // THE MEMBER'S TEXT (2026-12-07): the same sections the chat reads,
    // written by the one function every AI reads a member through
    // (member-record-text.ts), then the briefing's own lines on what to do
    // with them.
    const file = memberTextFromRecord(record, { reader: "coach" });
    const has = (k: string) => file.sections.some((sec) => sec.key === k);
    // The profile section is always in the file: what is saved, "None on
    // file.", or that it could not be read (member-record-text.ts). No
    // stand-in is written here.
    const memberText =
      sectionsText(file, COACH_SECTIONS) +
      (has("profile") ? "\n" + MEMBER_PROFILE_RULES_BRIEFING : "") +
      (has("standings") ? STANDINGS_RULES_COACH : "") +
      (has("saved_requests") ? SAVED_REQUESTS_RULES_COACH : "") +
      BRIEFING_MEMBER_TEXT_RULES;

    if (dryRun) {
      return new Response(JSON.stringify({
        dry_run: true,
        // Says which build is deployed: the member's text is cached across the calls.
        member_text_cached: true,
        // The member's side of what every block's AI call is given, in the
        // order it is sent. The workout itself and the library passages
        // follow it in a real run.
        member_text: memberText,
        sections: file.sections.filter((sec) => (COACH_SECTIONS as readonly string[]).includes(sec.key)).map((sec) => ({ key: sec.key, title: sec.title, characters: sec.text.length })),
        ai_called: false,
        saved: "nothing",
      }), { status: 200, headers: { ...cors, "Content-Type": "application/json" } });
    }

    // The plan and the count come from the account status, the one place.
    const person = account.person as { role?: string | null; timezone?: string | null } | null;
    const status = accountStatus({
      role: person?.role ?? null,
      timezone: person?.timezone ?? null,
      features: featuresInForce(account),
      questionsToday: account.questionsToday,
      questionsTotal: account.questionsTotal,
      standaloneReviewsTotal: account.standaloneReviewsTotal,
    });
    if (!isBriefing && usedUp(status.coach)) {
      return new Response(
        JSON.stringify(status.coach.tier === "free"
          ? { error: "Free limit reached", code: "FREE_LIMIT", usage: usagePayload(status.coach) }
          : { error: "Daily limit reached", code: "DAILY_LIMIT", usage: usagePayload(status.coach) }),
        { status: status.coach.tier === "free" ? 402 : 429, headers: { ...cors, "Content-Type": "application/json" } }
      );
    }

    // -----------------------------------------------------------------------
    // Async-job kickoff. The heavy work (RAG + 4 parallel Claude calls)
    // routinely runs 15-30s — long enough that iOS Safari abandons the
    // fetch and the client hangs on the loading screen with no signal.
    // We insert a pending row, fire the work as a background task via
    // EdgeRuntime.waitUntil, and return immediately. The client polls
    // workout-review-status until the row reaches 'complete' or 'failed'.
    // -----------------------------------------------------------------------
    const insertPayload: Record<string, unknown> = {
      user_id: user.id,
      workout_text: trimmed,
      review: null,
      status: "pending",
    };
    if (source_id) insertPayload.source_id = source_id;

    const { data: pending, error: insertErr } = await supa
      .from("workout_reviews")
      .insert(insertPayload)
      .select("id, created_at")
      .single();

    if (insertErr || !pending) {
      console.error("[workout-review] Failed to create pending row:", insertErr);
      return new Response(
        JSON.stringify({ error: "Failed to start workout review" }),
        { status: 500, headers: { ...cors, "Content-Type": "application/json" } },
      );
    }

    // A standalone review is a question: it joins today's count, the same
    // count the chat reads (their own date; the database keeps it).
    if (!isBriefing) {
      const { error: countErr } = await supa.rpc("increment_usage", { p_user_id: user.id, p_input_tokens: 0, p_output_tokens: 0 });
      if (countErr) console.error(JSON.stringify({ tag: "review_not_counted", fn: "workout-review", user: user.id, error: countErr.message }));
    }

    EdgeRuntime.waitUntil(
      runReview(supa, pending.id, trimmed, source_id ?? null, memberText, has("evaluation")),
    );

    return new Response(
      JSON.stringify({
        review_id: pending.id,
        status: "pending",
        created_at: pending.created_at,
      }),
      { status: 202, headers: { ...cors, "Content-Type": "application/json" } },
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});